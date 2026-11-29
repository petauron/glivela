package control

import (
	"context"
	"errors"
	"math"
	"net/netip"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"time"

	glivela "github.com/petauron/glivela"
	"github.com/petauron/glivela/landing"
)

func (s *Store) serverLatencyTargetLocked(entryID, landingID string) (latencyTarget, bool) {
	targets := s.latencyTargetsLocked()
	for _, node := range s.nodes {
		if node.ID == landingID && node.Desired.Landing != nil && node.Desired.Landing.HasServerListener() {
			t, ok := targets[latencyKey(entryID, landingID, node.Desired.Landing.Transport.ListenerPort())]
			return t, ok
		}
	}
	return latencyTarget{}, false
}

// Diagnostics never change desired state, accounting or route acceptance.
// Only completed samples are retained as display history across restarts.
type LatencyProbe struct {
	AttemptID string `json:"attemptId"`
	EntryID   string `json:"entryId"`
	LandingID string `json:"landingId"`
	Address   string `json:"address"`
	Source    string `json:"source,omitempty"`
	Port      int    `json:"port"`
}

func (p LatencyProbe) Validate() error {
	a, err := netip.ParseAddr(p.Address)
	if !glivela.ValidIdentifier(p.AttemptID) || !glivela.ValidIdentifier(p.EntryID) || !glivela.ValidIdentifier(p.LandingID) || p.EntryID == p.LandingID || err != nil || a.String() != p.Address || a.Zone() != "" || !a.IsGlobalUnicast() || p.Port != landing.SOCKSPort && (p.Port < 24000 || p.Port > 24999) {
		return errors.New("control: invalid latency assignment")
	}
	if p.Source != "" {
		if p.Source == p.Address || p.Port == landing.SOCKSPort {
			return errors.New("control: invalid latency source")
		}
		s, sErr := netip.ParseAddr(p.Source)
		if sErr != nil || s.String() != p.Source || s.Zone() != "" || s.Is4() != a.Is4() {
			return errors.New("control: invalid latency source")
		}
		if a.Is6() {
			if !glivela.PublicTransportIPv6(p.Source) || !glivela.PublicTransportIPv6(p.Address) {
				return errors.New("control: invalid IPv6 latency source")
			}
		} else {
			if !glivela.PublicTransportIPv4(p.Address) || !(glivela.PublicTransportIPv4(p.Source) || s.IsPrivate()) {
				return errors.New("control: invalid IPv4 latency source")
			}
		}
	}
	return nil
}

type LatencyResult struct {
	AttemptID     string   `json:"attemptId"`
	LatencyMillis *float64 `json:"latencyMs,omitempty"`
	Samples       int      `json:"samples"`
}

// LatencySample is one completed diagnostic round, retained for display.
type LatencySample struct {
	CheckedAt     time.Time `json:"checkedAt"`
	LatencyMillis *float64  `json:"latencyMs,omitempty"`
	Samples       int       `json:"samples"`
}

type LatencyView struct {
	EntryID            string          `json:"entryId"`
	LandingID          string          `json:"landingId"`
	Port               int             `json:"port"`
	Address            string          `json:"address"`
	Source             string          `json:"source,omitempty"`
	State              string          `json:"state"`
	CheckedAt          *time.Time      `json:"checkedAt,omitempty"`
	LatencyMillis      *float64        `json:"latencyMs,omitempty"`
	Samples            int             `json:"samples"`
	History            []LatencySample `json:"history,omitempty"`
	HistoryUnavailable bool            `json:"historyUnavailable,omitempty"`
}
type latencyTarget struct {
	Certificate     string
	EntryRevision   uint64
	LandingRevision uint64
	EntryHash       string
	LandingHash     string
	Address         string
	Source          string
	EntryID         string
	LandingID       string
	Port            int
}
type latencyRecord struct {
	Target    latencyTarget
	Probe     LatencyProbe
	QueuedAt  time.Time
	IssuedAt  time.Time
	CheckedAt time.Time
	Result    *LatencyResult
	History   []LatencySample
}

func latencyKey(entry, landing string, port int) string {
	return entry + "/" + landing + "/" + strconv.Itoa(port)
}

func latencyPathKey(entry, landing string, port int, source, address string) string {
	key := latencyKey(entry, landing, port)
	if source != "" {
		key += "/" + source + "/" + address
	}
	return key
}

func latencyTargetKey(t latencyTarget) string {
	return latencyPathKey(t.EntryID, t.LandingID, t.Port, t.Source, t.Address)
}

// Only the current enrolled transport can supply a target. The administrator
// and node APIs accept neither arbitrary addresses nor caller-chosen ports.
func (s *Store) latencyTargetsLocked() map[string]latencyTarget {
	out := map[string]latencyTarget{}
	landings := map[string]Node{}
	for _, n := range s.nodes {
		if n.Desired.Landing != nil {
			landings[n.ID] = n
		}
	}
	for cert, entry := range s.nodes {
		if entry.Desired.Entry == nil {
			continue
		}
		for _, peer := range entry.Desired.Entry.Peers {
			// A single TCP sample cannot describe both legs of a three-hop path.
			if peer.Relay != nil {
				continue
			}
			node, ok := landings[peer.EgressID]
			if !ok || node.Desired.Landing == nil {
				continue
			}
			if peer.Transport.ClientListenerID != "" {
				chain, authorized := s.boundServerTransport(entry, node, peer)
				if !authorized {
					continue
				}
				target := latencyTarget{Certificate: cert, EntryRevision: entry.Desired.Revision, LandingRevision: node.Desired.Revision, EntryHash: entry.Desired.ConfigSHA256, LandingHash: node.Desired.ConfigSHA256, Address: peer.Transport.Endpoint(peer.Address), EntryID: entry.ID, LandingID: node.ID, Port: peer.Port}
				if chain.Listener.Transport == "ipv6-ss2022" {
					target.Source = chain.Listener.Source
				}
				out[latencyTargetKey(target)] = target
				continue
			}
			enrolled, ok := node.RouteEntries[entry.ID]
			if !ok || !node.Desired.Landing.HasServerListener() || enrolled.CertificateID != cert || peer.Transport != node.Desired.Landing.Transport || peer.Address != node.Desired.Landing.Address {
				continue
			}
			target := latencyTarget{Certificate: cert, EntryRevision: entry.Desired.Revision, LandingRevision: node.Desired.Revision, EntryHash: entry.Desired.ConfigSHA256, LandingHash: node.Desired.ConfigSHA256, Address: peer.Transport.Endpoint(peer.Address), EntryID: entry.ID, LandingID: node.ID, Port: peer.Port}
			out[latencyKey(entry.ID, node.ID, target.Port)] = target
		}
		// Leg 1 of dynamic three-hop RelayPool routes: entry -> relay member (24000 EIH).
		for _, edge := range entry.Desired.Entry.RelayEdges {
			relayNode, ok := landings[edge.RelayNodeID]
			if !ok || relayNode.Desired.Landing == nil {
				continue
			}
			serverKey, userKey, ok := strings.Cut(edge.Key, ":")
			if !ok || !relayEIHListenerAuthorizesEdge(relayNode.Desired.Landing.EIHListeners, edge, serverKey, userKey) {
				continue
			}
			target := latencyTarget{
				Certificate:     cert,
				EntryRevision:   entry.Desired.Revision,
				LandingRevision: relayNode.Desired.Revision,
				EntryHash:       entry.Desired.ConfigSHA256,
				LandingHash:     relayNode.Desired.ConfigSHA256,
				Address:         edge.Address,
				Source:          edge.Source,
				EntryID:         entry.ID,
				LandingID:       relayNode.ID,
				Port:            edge.Port,
			}
			out[latencyTargetKey(target)] = target
		}
	}
	// Leg 2 of dynamic three-hop RelayPool routes: relay member -> fixed landing (24000 EIH).
	for relayCert, relayNode := range s.nodes {
		if relayNode.Desired.Landing == nil {
			continue
		}
		for _, listener := range relayNode.Desired.Landing.EIHListeners {
			for _, user := range listener.Users {
				if user.Role != "relay" || user.EgressIP == "" {
					continue
				}
				for _, rt := range user.RelayTargets {
					landingNode, ok := findAuthorizedEIHLanding(landings, relayNode.ID, user.EgressIP, rt)
					if !ok {
						continue
					}
					target := latencyTarget{
						Certificate:     relayCert,
						EntryRevision:   relayNode.Desired.Revision,
						LandingRevision: landingNode.Desired.Revision,
						EntryHash:       relayNode.Desired.ConfigSHA256,
						LandingHash:     landingNode.Desired.ConfigSHA256,
						Address:         rt.Address,
						Source:          user.EgressIP,
						EntryID:         relayNode.ID,
						LandingID:       landingNode.ID,
						Port:            rt.Port,
					}
					out[latencyTargetKey(target)] = target
				}
			}
		}
	}
	return out
}

func relayEIHListenerAuthorizesEdge(listeners []landing.EIHListener, edge glivela.EntryRelayEdge, serverKey, userKey string) bool {
	for _, l := range listeners {
		if l.Address != edge.Address || l.Port != edge.Port || l.ServerKey != serverKey {
			continue
		}
		for _, u := range l.Users {
			if u.Role == "relay" && u.Key == userKey && u.Source == edge.Source {
				return true
			}
		}
	}
	return false
}

func findAuthorizedEIHLanding(landings map[string]Node, relayID, relayEgress string, rt landing.EIHRelayTarget) (Node, bool) {
	var matched Node
	count := 0
	for _, n := range landings {
		if n.ID == relayID || n.Desired.Landing == nil {
			continue
		}
		for _, l := range n.Desired.Landing.EIHListeners {
			if l.Address != rt.Address || l.Port != rt.Port {
				continue
			}
			for _, u := range l.Users {
				if u.Role == "landing" && u.Source == relayEgress {
					matched = n
					count++
					goto nextNode
				}
			}
		}
	nextNode:
	}
	return matched, count == 1
}

func (s *Store) pruneLatenciesLocked(targets map[string]latencyTarget) {
	for k, r := range s.latencies {
		if t, ok := targets[k]; !ok || t != r.Target {
			delete(s.latencies, k)
		}
	}
}
func (s *Store) latencyOnlineLocked(t latencyTarget, now time.Time) bool {
	sourceNode, ok := s.nodes[t.Certificate]
	if !ok || !s.availableRuntime(sourceNode, now) {
		return false
	}
	for _, n := range s.nodes {
		if n.ID == t.LandingID && n.Desired.Landing != nil {
			return s.availableRuntime(n, now)
		}
	}
	return false
}
func (s *Store) RouteLatencies(refresh, force bool) ([]LatencyView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	targets := s.latencyTargetsLocked()
	s.pruneLatenciesLocked(targets)
	if s.latencies == nil {
		s.latencies = map[string]*latencyRecord{}
	}
	now := time.Now().UTC()
	views := make([]LatencyView, 0, len(targets))
	for k, t := range targets {
		r := s.latencies[k]
		history := s.recentLatencyHistoryLocked(k, t)
		if r != nil {
			history = r.History
		}
		online := s.latencyOnlineLocked(t, now)
		interval := time.Minute
		if force {
			interval = 10 * time.Second
		}
		// Do not replace an in-flight attempt on each browser poll. Multiple tabs
		// share the same bounded queue and completed sample.
		due := r == nil || r.Result != nil && now.Sub(r.QueuedAt) >= interval || r.Result == nil && now.Sub(r.QueuedAt) > 2*time.Minute
		if refresh && online && due {
			attempt, err := newRouteAttempt()
			if err != nil {
				return nil, err
			}
			p := LatencyProbe{AttemptID: attempt, EntryID: t.EntryID, LandingID: t.LandingID, Address: t.Address, Source: t.Source, Port: t.Port}
			if p.Validate() != nil {
				continue
			}
			r = &latencyRecord{Target: t, Probe: p, QueuedAt: now, History: history}
			s.latencies[k] = r
			if s.nodeEvents != nil {
				s.nodeEvents.wake(t.Certificate, nodeSignalLatency)
			}
		}
		v := LatencyView{EntryID: t.EntryID, LandingID: t.LandingID, Port: t.Port, Address: t.Address, Source: t.Source, State: "unknown", History: append([]LatencySample(nil), history...), HistoryUnavailable: s.latencyHistoryFault}
		if len(history) > 0 {
			v.State = "stale"
		}
		if r != nil {
			v.State = "pending"
			if r.Result != nil {
				checked := r.CheckedAt
				v.CheckedAt = &checked
				v.Samples = r.Result.Samples
				v.LatencyMillis = r.Result.LatencyMillis
				v.State = "ready"
				if v.Samples == 0 {
					v.State = "unreachable"
				}
				if now.Sub(checked) > 2*time.Minute {
					v.State = "stale"
				}
			} else if now.Sub(r.QueuedAt) > 2*time.Minute {
				v.State = "stale"
			}
		}
		if !online {
			v.State = "unavailable"
		}
		views = append(views, v)
	}
	sort.Slice(views, func(i, j int) bool {
		return latencyPathKey(views[i].EntryID, views[i].LandingID, views[i].Port, views[i].Source, views[i].Address) < latencyPathKey(views[j].EntryID, views[j].LandingID, views[j].Port, views[j].Source, views[j].Address)
	})
	return views, nil
}
func (s *Store) LatencyExchange(ctx context.Context, certificate string, report *LatencyResult) (*LatencyProbe, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	node, ok := s.nodes[certificate]
	if !ok || (node.Desired.Entry == nil && node.Desired.Landing == nil) {
		return nil, errors.New("control: latency node identity required")
	}
	targets := s.latencyTargetsLocked()
	s.pruneLatenciesLocked(targets)
	now := time.Now().UTC()
	if report != nil {
		valid := report.Samples >= 0 && report.Samples <= 3 && (report.Samples == 0) == (report.LatencyMillis == nil)
		if report.LatencyMillis != nil {
			v := *report.LatencyMillis
			valid = valid && !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0 && v <= 3000
		}
		found := false
		for _, r := range s.latencies {
			if r.Probe.AttemptID != report.AttemptID || r.Target.Certificate != certificate {
				continue
			}
			if !valid || r.IssuedAt.IsZero() || now.Sub(r.IssuedAt) > 30*time.Second || !s.latencyOnlineLocked(r.Target, now) {
				return nil, errors.New("control: latency report refused")
			}
			if r.Result != nil && !reflect.DeepEqual(*r.Result, *report) {
				return nil, errors.New("control: latency result already received")
			}
			if r.Result == nil {
				copy := *report
				if report.LatencyMillis != nil {
					value := *report.LatencyMillis
					copy.LatencyMillis = &value
				}
				r.Result = &copy
				r.CheckedAt = now
				r.History = append(r.History, LatencySample{CheckedAt: now, LatencyMillis: copy.LatencyMillis, Samples: copy.Samples})
				if len(r.History) > latencyHistoryLimit {
					r.History = append([]LatencySample(nil), r.History[len(r.History)-latencyHistoryLimit:]...)
				}
				s.saveLatencyHistoryLocked(latencyTargetKey(r.Target), r.Target, r.History)
			}
			found = true
			break
		}
		if !found {
			return nil, errors.New("control: latency assignment changed")
		}
		return nil, nil
	}
	var next *latencyRecord
	for _, r := range s.latencies {
		if r.Target.Certificate != certificate || r.Result != nil || !s.latencyOnlineLocked(r.Target, now) || !r.IssuedAt.IsZero() && now.Sub(r.IssuedAt) < 30*time.Second {
			continue
		}
		if next == nil || r.IssuedAt.Before(next.IssuedAt) || r.IssuedAt.Equal(next.IssuedAt) && (r.QueuedAt.Before(next.QueuedAt) || r.QueuedAt.Equal(next.QueuedAt) && r.Probe.AttemptID < next.Probe.AttemptID) {
			next = r
		}
	}
	if next == nil {
		return nil, nil
	}
	next.IssuedAt = now
	p := next.Probe
	return &p, nil
}
