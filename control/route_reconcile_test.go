package control

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/petauron/glivela/landing"
)

func TestRouteCheckRetryDelayProgression(t *testing.T) {
	cases := []struct {
		retries int
		want    time.Duration
	}{
		{-1, 15 * time.Second},
		{0, 15 * time.Second},
		{1, 30 * time.Second},
		{2, time.Minute},
		{3, 2 * time.Minute},
		{4, 4 * time.Minute},
		{5, 5 * time.Minute},
		{6, 5 * time.Minute},
	}
	for _, tc := range cases {
		if got := routeCheckRetryDelay(tc.retries); got != tc.want {
			t.Fatalf("routeCheckRetryDelay(%d) = %v, want %v", tc.retries, got, tc.want)
		}
	}
}

func nextObservationTime(barrier time.Time) time.Time {
	now := time.Now().UTC()
	if !now.After(barrier) {
		return barrier.Add(time.Millisecond)
	}
	return now
}

func refreshNodesForReconcile(src map[string]Node, at time.Time) map[string]Node {
	nodes := make(map[string]Node, len(src))
	for cert, node := range src {
		node.ReportedAt = at
		if node.Receipt != nil {
			rec := node.Receipt.clone()
			if rec.EntryHealth != nil {
				rec.EntryHealth.SampledAt = at
			}
			node.Receipt = &rec
		}
		if len(node.Checks) > 0 {
			cloned := make(map[string]RouteCheck, len(node.Checks))
			for id, check := range node.Checks {
				if check.Result != nil {
					res := *check.Result
					check.Result = &res
				}
				cloned[id] = check
			}
			node.Checks = cloned
		}
		nodes[cert] = node
	}
	return nodes
}

func TestFailedRouteCheckAutoRetriesWithBackoffAndRecovers(t *testing.T) {
	s, d, entryCert, landingCert := subscriptionFixture(t, true)
	now := time.Now().UTC()
	good := healthyEntryObservation(d, now)
	if _, err := s.Exchange(context.Background(), entryCert, &good); err != nil {
		t.Fatal(err)
	}
	reportRuntime(t, s, landingCert, s.nodes[landingCert].Desired)

	pending, err := s.RouteExchange(context.Background(), entryCert, nil)
	if err != nil || len(pending) != 1 {
		t.Fatalf("expected initial route check, got pending=%d err=%v", len(pending), err)
	}
	first := pending[0]
	failedReport := RouteProbeResult{
		AttemptID:    first.AttemptID,
		SnapshotID:   first.SnapshotID,
		EntryID:      first.EntryID,
		LandingID:    first.LandingID,
		Revision:     first.Revision,
		ConfigSHA256: first.ConfigSHA256,
		CheckedAt:    time.Now().UTC(),
		Failure:      "connect-or-tls",
	}
	if _, err := s.RouteExchange(context.Background(), entryCert, &failedReport); err != nil {
		t.Fatal(err)
	}
	if inv := s.Business(); len(inv.Routes) != 1 || inv.Routes[0].State != "unverified" {
		t.Fatalf("failed check must keep route unverified, got %+v", inv.Routes)
	}
	gate, err := s.AcceptLandingRoutes(first.LandingID, first.SnapshotID, first.Revision, first.ConfigSHA256)
	if err != nil || gate.RoutesPassed || gate.Reason != "route-failed" {
		t.Fatalf("expected route-failed acceptance gate, got %+v err=%v", gate, err)
	}

	// Verify exponential backoff progression and cap on a snapshot of store nodes.
	sim := refreshNodesForReconcile(s.nodes, time.Now().UTC())
	expectedDelays := []time.Duration{
		15 * time.Second,
		30 * time.Second,
		time.Minute,
		2 * time.Minute,
		4 * time.Minute,
		5 * time.Minute,
		5 * time.Minute,
	}
	for step, delay := range expectedDelays {
		current := sim[landingCert].Checks["entry-example"]
		prevAttempt := current.Request.AttemptID
		receivedAt := current.ReceivedAt

		before := receivedAt.Add(delay - time.Second)
		sim = refreshNodesForReconcile(sim, before)
		if err := reconcileOwnedRouteChecks(sim, s.business, before); err != nil {
			t.Fatal(err)
		}
		if got := sim[landingCert].Checks["entry-example"]; got.Request.AttemptID != prevAttempt || got.Result == nil {
			t.Fatalf("step %d: reissued before backoff elapsed (%v)", step, delay)
		}

		at := receivedAt.Add(delay)
		sim = refreshNodesForReconcile(sim, at)
		if err := reconcileOwnedRouteChecks(sim, s.business, at); err != nil {
			t.Fatal(err)
		}
		reissued := sim[landingCert].Checks["entry-example"]
		wantRetries := min(step+1, routeCheckMaxBackoffSteps)
		if reissued.Request.AttemptID == prevAttempt || reissued.Result != nil || !reissued.ReceivedAt.IsZero() || !reissued.IssuedAt.Equal(at) || reissued.Retries != wantRetries {
			t.Fatalf("step %d: unexpected reissued check %+v (want retries=%d)", step, reissued, wantRetries)
		}

		// Record another failure for the reissued attempt to test the next backoff step.
		failAt := at.Add(time.Second)
		p := reissued.Request
		reissued.Result = &RouteProbeResult{
			AttemptID:    p.AttemptID,
			SnapshotID:   p.SnapshotID,
			EntryID:      p.EntryID,
			LandingID:    p.LandingID,
			Revision:     p.Revision,
			ConfigSHA256: p.ConfigSHA256,
			CheckedAt:    failAt,
			Failure:      "connect-or-tls",
		}
		reissued.ReceivedAt = failAt
		landingNode := sim[landingCert]
		landingNode.Checks["entry-example"] = reissued
		sim[landingCert] = landingNode
	}

	// End-to-end recovery through Store.Exchange: verify steady-state heartbeat
	// coalescing stays active before backoff, while auto-retry bypasses coalescing
	// via sameRouteChecks to commit immediately and wake the entry via nodeSignalRoute.
	s.nodesFlushInterval = time.Hour
	s.nodesCommittedAt = time.Now().UTC()
	session := &nodeEventSession{wake: make(chan struct{}, 1), cancel: func() {}}
	s.nodeEvents.replace(entryCert, session)
	defer s.nodeEvents.remove(entryCert, session)

	steadyBefore := good.clone()
	steadyBefore.EntryHealth.SampledAt = nextObservationTime(s.nodes[entryCert].EntryHealthBarrierAt)
	if _, err := s.Exchange(context.Background(), entryCert, &steadyBefore); err != nil {
		t.Fatal(err)
	}
	if !s.nodesDirty {
		t.Fatal("steady-state heartbeat unexpectedly bypassed coalescing before backoff")
	}

	aged := s.nodes[landingCert].Checks["entry-example"]
	aged.IssuedAt = time.Now().UTC().Add(-20 * time.Second)
	aged.ReceivedAt = time.Now().UTC().Add(-16 * time.Second)
	s.nodes[landingCert].Checks["entry-example"] = aged

	obs := good.clone()
	obs.EntryHealth.SampledAt = nextObservationTime(s.nodes[entryCert].EntryHealthBarrierAt)
	if _, err := s.Exchange(context.Background(), entryCert, &obs); err != nil {
		t.Fatal(err)
	}
	if s.nodesDirty {
		t.Fatal("auto-retry failed to bypass steady-state heartbeat coalescing")
	}
	retried := s.nodes[landingCert].Checks["entry-example"]
	if retried.Request.AttemptID == first.AttemptID || retried.Result != nil || retried.Retries != 1 {
		t.Fatalf("Store.Exchange did not reissue failed route check: %+v", retried)
	}
	if mask, ok := s.nodeEvents.take(entryCert, session); !ok || mask&nodeSignalRoute == 0 {
		t.Fatalf("expected nodeSignalRoute wakeup on auto-retry, got ok=%v mask=%d", ok, mask)
	}
	reloaded, err := OpenStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	persisted := reloaded.nodes[landingCert].Checks["entry-example"]
	if persisted.Request.AttemptID != retried.Request.AttemptID || persisted.Result != nil || persisted.Retries != 1 {
		t.Fatalf("auto-retry was not immediately persisted: %+v", persisted)
	}

	pending, err = s.RouteExchange(context.Background(), entryCert, nil)
	if err != nil || len(pending) != 1 || pending[0].AttemptID != retried.Request.AttemptID {
		t.Fatalf("expected retried route check in RouteExchange, got %+v err=%v", pending, err)
	}
	passReport := RouteProbeResult{
		AttemptID:    retried.Request.AttemptID,
		SnapshotID:   retried.Request.SnapshotID,
		EntryID:      retried.Request.EntryID,
		LandingID:    retried.Request.LandingID,
		Revision:     retried.Request.Revision,
		ConfigSHA256: retried.Request.ConfigSHA256,
		CheckedAt:    time.Now().UTC(),
		TLSVerified:  true,
		HTTPStatus:   200,
		ObservedExit: retried.Request.ExpectedExit,
		Passed:       true,
	}
	if _, err := s.RouteExchange(context.Background(), entryCert, &passReport); err != nil {
		t.Fatal(err)
	}
	passed := s.nodes[landingCert].Checks["entry-example"]
	if passed.Result == nil || !passed.Result.Passed || passed.Retries != 0 {
		t.Fatalf("expected passed check with reset retries, got %+v", passed)
	}
	if inv := s.Business(); len(inv.Routes) != 1 || inv.Routes[0].State != "verified" {
		t.Fatalf("recovered route should be verified, got %+v", inv.Routes)
	}
	gate, err = s.AcceptLandingRoutes(first.LandingID, first.SnapshotID, first.Revision, first.ConfigSHA256)
	if err != nil || !gate.RoutesPassed || gate.Reason != "verified" {
		t.Fatalf("expected verified acceptance gate after recovery, got %+v err=%v", gate, err)
	}

	future := time.Now().UTC().Add(24 * time.Hour)
	stable := refreshNodesForReconcile(s.nodes, future)
	if err := reconcileOwnedRouteChecks(stable, s.business, future); err != nil {
		t.Fatal(err)
	}
	if got := stable[landingCert].Checks["entry-example"]; got.Request.AttemptID != passed.Request.AttemptID || got.Result == nil || !got.Result.Passed {
		t.Fatalf("passed check must not be reissued by wall clock: %+v", got)
	}
}

func TestExpiredPendingRouteCheckAutoReissuesWhenEntryHealthy(t *testing.T) {
	s, d, entryCert, landingCert := subscriptionFixture(t, true)
	now := time.Now().UTC()
	good := healthyEntryObservation(d, now)
	if _, err := s.Exchange(context.Background(), entryCert, &good); err != nil {
		t.Fatal(err)
	}
	reportRuntime(t, s, landingCert, s.nodes[landingCert].Desired)

	initial := s.nodes[landingCert].Checks["entry-example"]
	if initial.Result != nil {
		t.Fatalf("expected pending check, got %+v", initial)
	}

	beforeExpiry := initial.IssuedAt.Add(routeCheckAttemptTTL - time.Second)
	sim := refreshNodesForReconcile(s.nodes, beforeExpiry)
	if err := reconcileOwnedRouteChecks(sim, s.business, beforeExpiry); err != nil {
		t.Fatal(err)
	}
	if got := sim[landingCert].Checks["entry-example"]; got.Request.AttemptID != initial.Request.AttemptID || got.Retries != 0 {
		t.Fatalf("pending check reissued before TTL expired: %+v", got)
	}

	// Expire the pending check on the live store and verify Store.Exchange reissues it.
	expired := initial
	expired.IssuedAt = time.Now().UTC().Add(-routeCheckAttemptTTL - time.Second)
	s.nodes[landingCert].Checks["entry-example"] = expired

	obs := healthyEntryObservation(d, nextObservationTime(s.nodes[entryCert].EntryHealthBarrierAt))
	if _, err := s.Exchange(context.Background(), entryCert, &obs); err != nil {
		t.Fatal(err)
	}
	reissued := s.nodes[landingCert].Checks["entry-example"]
	if reissued.Request.AttemptID == initial.Request.AttemptID || reissued.Result != nil || reissued.Retries != 1 {
		t.Fatalf("expired pending check did not reissue: %+v", reissued)
	}
	pending, err := s.RouteExchange(context.Background(), entryCert, nil)
	if err != nil || len(pending) != 1 || pending[0].AttemptID != reissued.Request.AttemptID {
		t.Fatalf("RouteExchange did not offer reissued attempt: %+v err=%v", pending, err)
	}
	staleReport := RouteProbeResult{
		AttemptID:    initial.Request.AttemptID,
		SnapshotID:   initial.Request.SnapshotID,
		EntryID:      initial.Request.EntryID,
		LandingID:    initial.Request.LandingID,
		Revision:     initial.Request.Revision,
		ConfigSHA256: initial.Request.ConfigSHA256,
		CheckedAt:    time.Now().UTC(),
		TLSVerified:  true,
		HTTPStatus:   200,
		ObservedExit: initial.Request.ExpectedExit,
		Passed:       true,
	}
	if _, err := s.RouteExchange(context.Background(), entryCert, &staleReport); err == nil {
		t.Fatal("expired attempt report was accepted after reissue")
	}
}

func TestFailedAndExpiredRouteChecksDoNotRetryWhenEntryStaleOrBlocked(t *testing.T) {
	s, d, entryCert, landingCert := subscriptionFixture(t, true)
	now := time.Now().UTC()
	good := healthyEntryObservation(d, now)
	if _, err := s.Exchange(context.Background(), entryCert, &good); err != nil {
		t.Fatal(err)
	}
	reportRuntime(t, s, landingCert, s.nodes[landingCert].Desired)

	baseCheck := s.nodes[landingCert].Checks["entry-example"]
	cases := []struct {
		name    string
		pending bool
		blocked bool
		stale   bool
	}{
		{name: "failed-with-stale-entry", stale: true},
		{name: "failed-with-blocked-peer", blocked: true},
		{name: "expired-with-stale-entry", pending: true, stale: true},
		{name: "expired-with-blocked-peer", pending: true, blocked: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			checkAt := time.Now().UTC().Add(10 * time.Minute)
			nodes := refreshNodesForReconcile(s.nodes, checkAt)

			landingNode := nodes[landingCert]
			check := baseCheck
			if tc.pending {
				check.IssuedAt = checkAt.Add(-routeCheckAttemptTTL - time.Minute)
				check.Result = nil
				check.ReceivedAt = time.Time{}
			} else {
				check.IssuedAt = checkAt.Add(-2 * time.Minute)
				check.ReceivedAt = checkAt.Add(-time.Minute)
				p := check.Request
				check.Result = &RouteProbeResult{
					AttemptID:    p.AttemptID,
					SnapshotID:   p.SnapshotID,
					EntryID:      p.EntryID,
					LandingID:    p.LandingID,
					Revision:     p.Revision,
					ConfigSHA256: p.ConfigSHA256,
					CheckedAt:    check.ReceivedAt,
					Failure:      "connect-or-tls",
				}
			}
			landingNode.Checks["entry-example"] = check
			nodes[landingCert] = landingNode

			entryNode := nodes[entryCert]
			if tc.stale {
				entryNode.ReportedAt = checkAt.Add(-2 * time.Minute)
			}
			if tc.blocked {
				rec := entryNode.Receipt.clone()
				peer := rec.EntryHealth.Peers["landing-example"]
				peer.Status.State = "blocked"
				peer.Status.Reason = "startup_failed"
				peer.Status.AllowedUntil = time.Time{}
				rec.EntryHealth.Peers["landing-example"] = peer
				entryNode.Receipt = &rec
			}
			nodes[entryCert] = entryNode

			if err := reconcileOwnedRouteChecks(nodes, s.business, checkAt); err != nil {
				t.Fatal(err)
			}
			got := nodes[landingCert].Checks["entry-example"]
			if got.Request.AttemptID != check.Request.AttemptID || got.Retries != check.Retries {
				t.Fatalf("unexpected retry when entry unhealthy: got=%+v want=%+v", got, check)
			}
		})
	}
}

func TestFailedRouteCheckRetryPreservesSiblingEntryProofs(t *testing.T) {
	s := store(t)
	landingCert := strings.Repeat("a", 64)
	entryACert := strings.Repeat("b", 64)
	entryBCert := strings.Repeat("c", 64)

	landingPlan := *artifact(1).Landing
	landingPlan.Sources = append(landingPlan.Sources, landing.Source{Address: "100.64.0.4"})
	target, err := NewDesired(landingPlan)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Put(Node{
		ID:            "landing-example",
		CertificateID: landingCert,
		Desired:       target,
		RouteEntries: map[string]RouteEntry{
			"entry-a": {CertificateID: entryACert, Address: "100.64.0.3"},
			"entry-b": {CertificateID: entryBCert, Address: "100.64.0.4"},
		},
	}); err != nil {
		t.Fatal(err)
	}
	reportRuntime(t, s, landingCert, target)

	entryA := withRoutedEntry(t, entryArtifact(t, "entry-a", 1))
	entryBBase := withRoutedEntry(t, entryArtifact(t, "entry-b", 1))
	planB := *entryBBase.clone().Entry
	planB.RealityEndpoints[0].ListenAddress = "100.64.0.4"
	netB := entryBBase.EntryNetwork.clone()
	netB.Source = &landing.PeerIdentity{ID: "entry-b-mesh", PublicKey: "nodekey:entry-b", Address: "100.64.0.4"}
	entryB, err := NewEntryDesired(planB, netB)
	if err != nil {
		t.Fatal(err)
	}

	for _, item := range []struct {
		id, cert string
		desired  Desired
	}{
		{"entry-a", entryACert, entryA},
		{"entry-b", entryBCert, entryB},
	} {
		if err := s.Put(Node{ID: item.id, CertificateID: item.cert, Desired: item.desired}); err != nil {
			t.Fatal(err)
		}
		obs := healthyEntryObservation(item.desired, time.Now().UTC())
		if _, err := s.Exchange(context.Background(), item.cert, &obs); err != nil {
			t.Fatal(err)
		}
	}

	peerA := entryA.EntryNetwork.Peers[0]
	peerB := entryB.EntryNetwork.Peers[0]
	if err := s.AssignRouteChecks([]RouteCheck{
		{CertificateID: entryACert, Request: RouteProbe{SnapshotID: "shared-snapshot", EntryID: "entry-a", LandingID: "landing-example", Revision: target.Revision, ConfigSHA256: target.ConfigSHA256, SOCKSAddress: "100.64.0.2:1080", Target: peerA.Target, ExpectedExit: peerA.ExpectedExit}},
		{CertificateID: entryBCert, Request: RouteProbe{SnapshotID: "shared-snapshot", EntryID: "entry-b", LandingID: "landing-example", Revision: target.Revision, ConfigSHA256: target.ConfigSHA256, SOCKSAddress: "100.64.0.2:1080", Target: peerB.Target, ExpectedExit: peerB.ExpectedExit}},
	}); err != nil {
		t.Fatal(err)
	}

	pA := s.nodes[landingCert].Checks["entry-a"].Request
	pB := s.nodes[landingCert].Checks["entry-b"].Request
	failA := RouteProbeResult{AttemptID: pA.AttemptID, SnapshotID: pA.SnapshotID, EntryID: pA.EntryID, LandingID: pA.LandingID, Revision: pA.Revision, ConfigSHA256: pA.ConfigSHA256, CheckedAt: time.Now().UTC(), Failure: "connect-or-tls"}
	passB := RouteProbeResult{AttemptID: pB.AttemptID, SnapshotID: pB.SnapshotID, EntryID: pB.EntryID, LandingID: pB.LandingID, Revision: pB.Revision, ConfigSHA256: pB.ConfigSHA256, CheckedAt: time.Now().UTC(), TLSVerified: true, HTTPStatus: 200, ObservedExit: pB.ExpectedExit, Passed: true}
	if _, err := s.RouteExchange(context.Background(), entryACert, &failA); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RouteExchange(context.Background(), entryBCert, &passB); err != nil {
		t.Fatal(err)
	}

	siblingBefore := s.nodes[landingCert].Checks["entry-b"]
	retryAt := s.nodes[landingCert].Checks["entry-a"].ReceivedAt.Add(routeCheckInitialRetry)
	nodes := refreshNodesForReconcile(s.nodes, retryAt)
	if err := reconcileOwnedRouteChecks(nodes, s.business, retryAt); err != nil {
		t.Fatal(err)
	}
	gotA := nodes[landingCert].Checks["entry-a"]
	gotB := nodes[landingCert].Checks["entry-b"]
	if gotA.Request.AttemptID == pA.AttemptID || gotA.Result != nil || gotA.Retries != 1 {
		t.Fatalf("failed entry-a did not retry: %+v", gotA)
	}
	if gotB.Request.AttemptID != siblingBefore.Request.AttemptID || gotB.Result == nil || !gotB.Result.Passed || !gotB.ReceivedAt.Equal(siblingBefore.ReceivedAt) || gotB.Retries != 0 {
		t.Fatalf("sibling entry-b proof was disturbed: got=%+v want=%+v", gotB, siblingBefore)
	}
}

func TestRouteCheckRetryValidationAndResets(t *testing.T) {
	s, d, entryCert, landingCert := subscriptionFixture(t, true)
	now := time.Now().UTC()
	good := healthyEntryObservation(d, now)
	if _, err := s.Exchange(context.Background(), entryCert, &good); err != nil {
		t.Fatal(err)
	}
	reportRuntime(t, s, landingCert, s.nodes[landingCert].Desired)

	base := s.nodes[landingCert].Checks["entry-example"]
	if err := s.AssignRouteChecks([]RouteCheck{{CertificateID: entryCert, Request: base.Request, Retries: 1}}); err == nil {
		t.Fatal("AssignRouteChecks accepted non-zero retries")
	}

	// Verify invalidateChangedEntryProofs resets Retries to 0.
	checkWithRetries := s.nodes[landingCert].Checks["entry-example"]
	checkWithRetries.Retries = 3
	s.nodes[landingCert].Checks["entry-example"] = checkWithRetries

	blocked := good.clone()
	blocked.EntryHealth.SampledAt = nextObservationTime(s.nodes[entryCert].EntryHealthBarrierAt)
	peer := blocked.EntryHealth.Peers["landing-example"]
	peer.Status.State = "blocked"
	peer.Status.Reason = "startup_failed"
	peer.Status.AllowedUntil = time.Time{}
	blocked.EntryHealth.Peers["landing-example"] = peer
	if _, err := s.Exchange(context.Background(), entryCert, &blocked); err != nil {
		t.Fatal(err)
	}
	if got := s.nodes[landingCert].Checks["entry-example"]; got.Retries != 0 || got.Result != nil {
		t.Fatalf("invalidateChangedEntryProofs did not reset retries: %+v", got)
	}

	// Verify normalizeStoredRouteChecks accepts [0, routeCheckMaxBackoffSteps] and rejects out-of-range values.
	for _, tc := range []struct {
		name    string
		retries int
		valid   bool
	}{
		{name: "valid-cap", retries: routeCheckMaxBackoffSteps, valid: true},
		{name: "negative", retries: -1, valid: false},
		{name: "above-cap", retries: routeCheckMaxBackoffSteps + 1, valid: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			storeCopy := store(t)
			landingNode := s.nodes[landingCert]
			check := landingNode.Checks["entry-example"]
			check.Retries = tc.retries
			landingNode.Checks = map[string]RouteCheck{"entry-example": check}
			raw, err := json.Marshal([]Node{landingNode})
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(storeCopy.path, raw, 0600); err != nil {
				t.Fatal(err)
			}
			_, err = OpenStore(storeCopy.path)
			if tc.valid && err != nil {
				t.Fatalf("valid retries=%d rejected: %v", tc.retries, err)
			}
			if !tc.valid && err == nil {
				t.Fatalf("invalid retries=%d accepted", tc.retries)
			}
		})
	}
}

func TestLandingMaintenanceSuppressesRetryAndRespectsRecoveryBarrier(t *testing.T) {
	s, d, entryCert, landingCert := subscriptionFixture(t, true)
	now := time.Now().UTC()
	good := healthyEntryObservation(d, now)
	if _, err := s.Exchange(context.Background(), entryCert, &good); err != nil {
		t.Fatal(err)
	}
	reportRuntime(t, s, landingCert, s.nodes[landingCert].Desired)

	pending, err := s.RouteExchange(context.Background(), entryCert, nil)
	if err != nil || len(pending) != 1 {
		t.Fatalf("expected initial route check, got pending=%d err=%v", len(pending), err)
	}
	first := pending[0]
	failedReport := RouteProbeResult{
		AttemptID:    first.AttemptID,
		SnapshotID:   first.SnapshotID,
		EntryID:      first.EntryID,
		LandingID:    first.LandingID,
		Revision:     first.Revision,
		ConfigSHA256: first.ConfigSHA256,
		CheckedAt:    time.Now().UTC(),
		Failure:      "connect-or-tls",
	}
	if _, err := s.RouteExchange(context.Background(), entryCert, &failedReport); err != nil {
		t.Fatal(err)
	}

	// Put the landing into maintenance. Neither failed nor expired checks may
	// retry or wake the entry while the landing is suspended.
	if err := s.SetAvailability("landing-example", "maintenance", time.Time{}, s.availability.Revision); err != nil {
		t.Fatal(err)
	}
	session := &nodeEventSession{wake: make(chan struct{}, 1), cancel: func() {}}
	s.nodeEvents.replace(entryCert, session)
	defer s.nodeEvents.remove(entryCert, session)

	aged := s.nodes[landingCert].Checks["entry-example"]
	aged.IssuedAt = time.Now().UTC().Add(-10 * time.Minute)
	aged.ReceivedAt = time.Now().UTC().Add(-5 * time.Minute)
	s.nodes[landingCert].Checks["entry-example"] = aged

	obsMaint := good.clone()
	obsMaint.EntryHealth.SampledAt = nextObservationTime(s.nodes[entryCert].EntryHealthBarrierAt)
	if _, err := s.Exchange(context.Background(), entryCert, &obsMaint); err != nil {
		t.Fatal(err)
	}
	reportRuntime(t, s, landingCert, s.nodes[landingCert].Desired)

	duringMaint := s.nodes[landingCert].Checks["entry-example"]
	if duringMaint.Request.AttemptID != first.AttemptID || duringMaint.Result == nil || duringMaint.Retries != 0 {
		t.Fatalf("check retried while landing was suspended: %+v", duringMaint)
	}
	if mask, ok := s.nodeEvents.take(entryCert, session); !ok || mask&nodeSignalRoute != 0 {
		t.Fatalf("unexpected nodeSignalRoute wakeup during landing maintenance: ok=%v mask=%d", ok, mask)
	}

	// An expired pending check on the suspended landing must not reissue either.
	maintPendingAt := time.Now().UTC()
	simMaint := refreshNodesForReconcile(s.nodes, maintPendingAt)
	simLanding := simMaint[landingCert]
	pendingAged := simLanding.Checks["entry-example"]
	pendingAged.IssuedAt = maintPendingAt.Add(-routeCheckAttemptTTL - time.Minute)
	pendingAged.Result = nil
	pendingAged.ReceivedAt = time.Time{}
	simLanding.Checks["entry-example"] = pendingAged
	simMaint[landingCert] = simLanding
	if err := reconcileOwnedRouteChecks(simMaint, s.business, maintPendingAt, s.effectiveAvailabilities()); err != nil {
		t.Fatal(err)
	}
	if got := simMaint[landingCert].Checks["entry-example"]; got.Request.AttemptID != first.AttemptID || got.Retries != 0 {
		t.Fatalf("expired pending check reissued while landing was suspended: %+v", got)
	}

	// Resume the landing: checks must wait until the landing sends a fresh
	// post-resume heartbeat, then reissue with IssuedAt > recoveryBarrier and Retries = 0.
	if err := s.SetAvailability("landing-example", "resume", time.Time{}, s.availability.Revision); err != nil {
		t.Fatal(err)
	}
	landingBarrier := s.recoveryBarrier("landing-example")
	landingNode := s.nodes[landingCert]
	if !landingNode.ReportedAt.Before(landingBarrier) {
		landingNode.ReportedAt = landingBarrier.Add(-time.Second)
		s.nodes[landingCert] = landingNode
	}

	obsPreLanding := good.clone()
	obsPreLanding.EntryHealth.SampledAt = nextObservationTime(s.nodes[entryCert].EntryHealthBarrierAt)
	if _, err := s.Exchange(context.Background(), entryCert, &obsPreLanding); err != nil {
		t.Fatal(err)
	}
	if got := s.nodes[landingCert].Checks["entry-example"]; got.Request.AttemptID != first.AttemptID || got.Retries != 0 {
		t.Fatalf("check reissued before post-resume landing heartbeat: %+v", got)
	}

	reportRuntime(t, s, landingCert, s.nodes[landingCert].Desired)
	postResume := s.nodes[landingCert].Checks["entry-example"]
	if postResume.Request.AttemptID == first.AttemptID || postResume.Result != nil || postResume.Retries != 0 || !postResume.IssuedAt.After(landingBarrier) {
		t.Fatalf("post-resume check did not reset cleanly past landing barrier %v: %+v", landingBarrier, postResume)
	}
	if mask, ok := s.nodeEvents.take(entryCert, session); !ok || mask&nodeSignalRoute == 0 {
		t.Fatalf("expected nodeSignalRoute wakeup after landing resume: ok=%v mask=%d", ok, mask)
	}

	pending, err = s.RouteExchange(context.Background(), entryCert, nil)
	if err != nil || len(pending) != 1 || pending[0].AttemptID != postResume.Request.AttemptID {
		t.Fatalf("expected post-resume check from RouteExchange, got %+v err=%v", pending, err)
	}
	passReport := RouteProbeResult{
		AttemptID:    postResume.Request.AttemptID,
		SnapshotID:   postResume.Request.SnapshotID,
		EntryID:      postResume.Request.EntryID,
		LandingID:    postResume.Request.LandingID,
		Revision:     postResume.Request.Revision,
		ConfigSHA256: postResume.Request.ConfigSHA256,
		CheckedAt:    time.Now().UTC(),
		TLSVerified:  true,
		HTTPStatus:   200,
		ObservedExit: postResume.Request.ExpectedExit,
		Passed:       true,
	}
	if _, err := s.RouteExchange(context.Background(), entryCert, &passReport); err != nil {
		t.Fatal(err)
	}
	if inv := s.Business(); len(inv.Routes) != 1 || inv.Routes[0].State != "verified" {
		t.Fatalf("route did not become verified after landing resume: %+v", inv.Routes)
	}
	gate, err := s.AcceptLandingRoutes(first.LandingID, first.SnapshotID, first.Revision, first.ConfigSHA256)
	if err != nil || !gate.RoutesPassed || gate.Reason != "verified" {
		t.Fatalf("landing acceptance rejected post-resume check: %+v err=%v", gate, err)
	}
}
