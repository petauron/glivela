package control

import (
	"maps"
	"net"
	"reflect"
	"strconv"
	"time"
)

// Reuse the existing bounded route protocol. Only complete already-enrolled
// source inventories and their exact entry-owned probe targets are eligible.
// There is no platform task, guessed peer, arbitrary target or success override.
func reconcileOwnedRouteChecks(nodes map[string]Node, business *businessState, now time.Time, availability ...map[string]Availability) error {
	pauses := map[string]Availability{}
	if len(availability) == 1 {
		pauses = availability[0]
	}
	if business != nil && business.faulted {
		return nil
	}
	for certificate, node := range nodes {
		if node.Desired.Landing == nil || !node.Desired.Landing.HasServerListener() || !runtimeFresh(node, now) || len(node.RouteEntries) == 0 {
			continue
		}
		landingPause, landingPaused := pauses[node.ID]
		if availabilitySuspended(landingPause, landingPaused, now) {
			continue
		}
		landingBarrier := availabilityBarrier(landingPause)
		if !landingBarrier.IsZero() && (!node.ReportedAt.After(landingBarrier) || !now.After(landingBarrier)) {
			continue
		}
		snapshot := ""
		if business != nil && business.material.Ownership != nil {
			snapshot = business.snapshotID
		} else {
			for _, previous := range node.Checks {
				if snapshot != "" && snapshot != previous.Request.SnapshotID {
					snapshot = ""
					break
				}
				snapshot = previous.Request.SnapshotID
			}
		}
		if snapshot == "" {
			continue
		}
		checks := make(map[string]RouteCheck, len(node.RouteEntries))
		complete := true
		for id, authorized := range node.RouteEntries {
			pause, paused := pauses[id]
			if availabilitySuspended(pause, paused, now) {
				continue
			}
			entryBarrier := availabilityBarrier(pause)
			entry, enrolled := nodes[authorized.CertificateID]
			if !enrolled || entry.ID != id || entry.Desired.EntryNetwork == nil || entry.Desired.EntryNetwork.Source == nil || entry.Desired.EntryNetwork.Source.Address != authorized.Address {
				complete = false
				break
			}
			var peer *EntryPeer
			for i := range entry.Desired.EntryNetwork.Peers {
				candidate := &entry.Desired.EntryNetwork.Peers[i]
				if candidate.EgressID == node.ID && candidate.Identity.Address == node.Desired.Landing.Address {
					peer = candidate
					break
				}
			}
			if peer == nil {
				complete = false
				break
			}
			request := RouteProbe{SnapshotID: snapshot, EntryID: id, LandingID: node.ID, Revision: node.Desired.Revision, ConfigSHA256: node.Desired.ConfigSHA256, SOCKSAddress: net.JoinHostPort(node.Desired.Landing.Transport.Endpoint(node.Desired.Landing.Address), strconv.Itoa(node.Desired.Landing.Transport.ListenerPort())), Target: peer.Target, ExpectedExit: peer.ExpectedExit}
			request.Transport = node.Desired.Landing.Transport
			old, exists := node.Checks[id]
			request.AttemptID = old.Request.AttemptID
			reuse := exists && old.CertificateID == authorized.CertificateID && reflect.DeepEqual(old.Request, request) && !old.IssuedAt.After(now)
			if !landingBarrier.IsZero() {
				reuse = reuse && old.IssuedAt.After(landingBarrier)
			}
			if !entryBarrier.IsZero() {
				reuse = reuse && old.IssuedAt.After(entryBarrier)
			}
			// Accepted startup checks remain stable for this exact
			// configuration and are never renewed by wall clock. Failed checks
			// retry with bounded exponential backoff and expired pending checks
			// reissue once both runtimes and entry peer health are fresh.
			retries := 0
			if reuse {
				if !routeCheckReadyForRetry(old, entry, node, entryBarrier, now) {
					checks[id] = old
					continue
				}
				retries = min(max(old.Retries, 0)+1, routeCheckMaxBackoffSteps)
			} else if !entryBarrier.IsZero() && !now.After(entryBarrier) {
				complete = false
				break
			}
			attempt, err := newRouteAttempt()
			if err != nil {
				return err
			}
			request.AttemptID = attempt
			if request.Validate() != nil {
				complete = false
				break
			}
			checks[id] = RouteCheck{CertificateID: authorized.CertificateID, Request: request, IssuedAt: now, Retries: retries}
		}
		if !complete {
			continue
		} // Never turn a partial inventory into acceptance.
		if !reflect.DeepEqual(node.Checks, checks) {
			node.Checks = maps.Clone(checks)
			nodes[certificate] = node
		}
	}
	return nil
}

func availabilityBarrier(a Availability) time.Time {
	if a.ResumeAt.After(a.ChangedAt) {
		return a.ResumeAt
	}
	return a.ChangedAt
}

func availabilitySuspended(a Availability, ok bool, now time.Time) bool {
	return ok && (a.ResumeAt.IsZero() || now.Before(a.ResumeAt))
}

func routeCheckReadyForRetry(old RouteCheck, entry, landing Node, entryBarrier, now time.Time) bool {
	if !runtimeFresh(entry, now) || !entryPeerFresh(entry, landing, now) {
		return false
	}
	if !entryBarrier.IsZero() && (!now.After(entryBarrier) || !entry.ReportedAt.After(entryBarrier) || entry.Receipt == nil || entry.Receipt.EntryHealth == nil || !entry.Receipt.EntryHealth.SampledAt.After(entryBarrier)) {
		return false
	}
	if old.Result == nil {
		return now.Sub(old.IssuedAt) > routeCheckAttemptTTL
	}
	if old.Result.Passed {
		return false
	}
	completedAt := old.ReceivedAt
	if completedAt.IsZero() {
		completedAt = old.IssuedAt
	}
	return !now.Before(completedAt.Add(routeCheckRetryDelay(old.Retries)))
}
