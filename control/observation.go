package control

import (
	"errors"
	"maps"
	"reflect"
	"strings"
	"time"

	glivela "github.com/petauron/glivela"
	"github.com/petauron/glivela/landing"
)

// nodeClockSkewTolerance bounds acceptable forward clock skew on node-reported
// observation timestamps. It absorbs ordinary public NTP jitter between nearby
// hosts while staying well below the 30s SS2022 replay window and 60s runtime
// freshness limit.
const nodeClockSkewTolerance = 5 * time.Second

func nodeSampleInFuture(sampledAt, now time.Time) bool {
	return sampledAt.After(now.Add(nodeClockSkewTolerance))
}

func advanceEntryHealthBarrier(barrier *time.Time, candidates ...time.Time) {
	for _, ts := range candidates {
		if ts.After(*barrier) {
			*barrier = ts
		}
	}
}

// Observation is Glivela's direct node report. The base runtime receipt alone
// never proves that one of an entry's landing gates is currently usable.
type Observation struct {
	ManagementIdentity *landing.PeerIdentity `json:"managementIdentity,omitempty"`
	glivela.AppliedReceipt
	MaxLandingRenderVersion uint8                   `json:"maxLandingRenderVersion,omitempty"`
	MaxEntryRenderVersion   uint8                   `json:"maxEntryRenderVersion,omitempty"`
	LandingGroupCapable     bool                    `json:"landingGroupCapable,omitempty"`
	EntryHealth             *EntryHealthReport      `json:"entryHealth,omitempty"`
	Traffic                 *EntryTraffic           `json:"traffic,omitempty"`
	Observatory             *EntryObservatoryReport `json:"observatory,omitempty"`
}

type EntryHealthReport struct {
	SampledAt time.Time                       `json:"sampledAt"`
	Source    *landing.PeerIdentity           `json:"source,omitempty"`
	Peers     map[string]EntryPeerObservation `json:"peers"`
}

type EntryPeerObservation struct {
	Identity landing.PeerIdentity  `json:"identity"`
	Status   landing.MonitorStatus `json:"status"`
}

func (o Observation) clone() Observation {
	if o.ManagementIdentity != nil {
		identity := *o.ManagementIdentity
		o.ManagementIdentity = &identity
	}
	o.Traffic = o.Traffic.clone()
	o.Observatory = o.Observatory.clone()
	if o.EntryHealth != nil {
		h := *o.EntryHealth
		h.Peers = maps.Clone(h.Peers)
		if h.Source != nil {
			source := *h.Source
			h.Source = &source
		}
		o.EntryHealth = &h
	}
	return o
}

// Validate shape independently of wall-clock freshness, so old evidence can
// remain as history without being eligible to clear a current warning.
func validateEntryHealth(desired Desired, health *EntryHealthReport) error {
	if health == nil {
		return nil
	}
	invalid := errors.New("control: entry observation differs from assigned policy")
	if health.SampledAt.IsZero() || desired.Entry == nil || desired.EntryNetwork == nil || !reflect.DeepEqual(health.Source, desired.EntryNetwork.Source) || len(health.Peers) != len(desired.EntryNetwork.Peers) {
		return invalid
	}
	for _, peer := range desired.EntryNetwork.Peers {
		observation, found := health.Peers[peer.PeerKey()]
		status := observation.Status
		if !found || observation.Identity != peer.Identity || status.Revision != desired.Revision || status.CheckedAt.After(health.SampledAt) || status.DurationMS < 0 || status.DurationMS > 30000 || len(status.Reason) > 128 || strings.ContainsAny(status.Reason, "\x00\r\n") {
			return invalid
		}
		switch status.State {
		case "blocked":
			if !status.AllowedUntil.IsZero() {
				return invalid
			}
		case "healthy":
			link := "direct"
			for _, route := range desired.Entry.Peers {
				if route.PeerKey() == peer.PeerKey() && route.Transport.PublicAddress != "" {
					link = "authenticated"
				}
			}
			if status.Stage != "startup" || status.Reason != "startup_ready" ||
				status.LinkState != link || !status.TCP || status.UDP || status.ExitIP != peer.ExpectedExit ||
				status.StartedAt.IsZero() || status.CheckedAt.Before(status.StartedAt) || !status.AllowedUntil.IsZero() {
				return invalid
			}
		default:
			return invalid
		}
	}
	return nil
}

// Stored observations remain history without promoting their stage.
// Live eligibility separately requires exact startup acceptance.
func validateStoredEntryHealth(desired Desired, health *EntryHealthReport) error {
	if health == nil {
		return nil
	}
	if health.SampledAt.IsZero() || desired.EntryNetwork == nil || !reflect.DeepEqual(health.Source, desired.EntryNetwork.Source) || len(health.Peers) != len(desired.EntryNetwork.Peers) {
		return errors.New("control: invalid stored entry health")
	}
	for _, p := range desired.EntryNetwork.Peers {
		h, ok := health.Peers[p.PeerKey()]
		if !ok || h.Identity != p.Identity || h.Status.Revision != desired.Revision ||
			h.Status.CheckedAt.After(health.SampledAt) || h.Status.DurationMS < 0 || h.Status.DurationMS > 30000 ||
			(h.Status.State != "healthy" && h.Status.State != "blocked" && h.Status.State != "degraded") ||
			(h.Status.State != "blocked" && (h.Status.ExitIP != p.ExpectedExit || !h.Status.TCP || h.Status.UDP || h.Status.StartedAt.IsZero() || h.Status.CheckedAt.Before(h.Status.StartedAt))) {
			return errors.New("control: invalid stored peer health")
		}
	}
	return nil
}

// Only the one matching landing is tested. A blocked peer must not invalidate
// other landings that share the entry process. Missing/mismatched/future evidence
// fails closed; configuration flags and process readiness are insufficient.
func entryPeerFresh(entry Node, target Node, now time.Time) bool {
	return entryPeerFreshSource(entry, target, now, target.RouteEntries[entry.ID].Address)
}

// Bound public listeners authorize their source through the original client
// enrollment; legacy server transports retain their RouteEntries requirement.
func entryPeerFreshSource(entry Node, target Node, now time.Time, source string, path ...string) bool {
	key := target.ID
	if len(path) == 1 {
		key = path[0]
	}
	if entry.Desired.Entry == nil || entry.Desired.EntryNetwork == nil || entry.Receipt == nil || entry.Receipt.EntryHealth == nil || validateEntryHealth(entry.Desired, entry.Receipt.EntryHealth) != nil {
		return false
	}
	health := entry.Receipt.EntryHealth
	if nodeSampleInFuture(health.SampledAt, now) {
		return false
	}
	if target.Desired.Landing == nil || health.Source == nil || health.Source.Address != source {
		return false
	}
	peer, found := health.Peers[key]
	if !found || peer.Identity.Address != target.Desired.Landing.Address {
		return false
	}
	status := peer.Status
	return status.State == "healthy" && !nodeSampleInFuture(status.StartedAt, now) && !nodeSampleInFuture(status.CheckedAt, now)
}

func invalidateChangedEntryProofs(nodes map[string]Node, old, current Node, now time.Time) error {
	for key, target := range nodes {
		if _, found := target.RouteEntries[current.ID]; !found {
			continue
		}
		if runtimeFresh(old, now) != runtimeFresh(current, now) || entryPeerFresh(old, target, now) != entryPeerFresh(current, target, now) {
			check, found := target.Checks[current.ID]
			if !found {
				continue
			}
			attempt, err := newRouteAttempt()
			if err != nil {
				return err
			}
			// Preserve the complete authorized inventory and other entries'
			// results. A new challenge prevents replay of the old success or
			// an in-flight check started before this peer's readiness change.
			check.Request.AttemptID = attempt
			check.IssuedAt, check.ReceivedAt = now, time.Time{}
			check.Result = nil
			check.Retries = 0
			target.Checks = maps.Clone(target.Checks)
			target.Checks[current.ID] = check
			nodes[key] = target
		}
	}
	return nil
}

func samePeerIdentityPtr(a, b *landing.PeerIdentity) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// sameSteadyEntryHealth reports whether current preserves the exact verified
// healthy peer state of old, differing only in steady-state freshness
// timestamps. Any non-healthy peer or structural/policy change returns false
// so Store.Exchange commits immediately.
func sameSteadyEntryHealth(old, current *EntryHealthReport) bool {
	if old == nil || current == nil {
		return old == current
	}
	if !samePeerIdentityPtr(old.Source, current.Source) || len(old.Peers) != len(current.Peers) {
		return false
	}
	for key, after := range current.Peers {
		before, ok := old.Peers[key]
		if !ok || before.Identity != after.Identity {
			return false
		}
		a, b := before.Status, after.Status
		if b.State != "healthy" ||
			a.State != b.State ||
			a.Revision != b.Revision ||
			a.LinkState != b.LinkState ||
			a.Stage != b.Stage ||
			a.Reason != b.Reason ||
			a.TCP != b.TCP ||
			a.UDP != b.UDP ||
			a.ExitIP != b.ExitIP ||
			!a.StartedAt.Equal(b.StartedAt) ||
			!a.AllowedUntil.Equal(b.AllowedUntil) ||
			a.ConsecutiveFailures != b.ConsecutiveFailures {
			return false
		}
	}
	return true
}

func entryRouteMatches(entry Node, probe RouteProbe) bool {
	if entry.Desired.EntryNetwork == nil {
		return false
	}
	for _, peer := range entry.Desired.EntryNetwork.Peers {
		if peer.ClientChainID == "" && peer.EgressID == probe.LandingID {
			return peer.Target == probe.Target && peer.ExpectedExit == probe.ExpectedExit
		}
	}
	return false
}
