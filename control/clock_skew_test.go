package control

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
)

func TestExchangeToleratesBoundedForwardClockSkewAndPreservesReplayBarrier(t *testing.T) {
	s, d, entryCert, landingCert := subscriptionFixture(t, true)
	routeCredID := d.Entry.Grants[0].Route.ID

	t1 := time.Now().UTC().Add(1500 * time.Millisecond)
	started := t1.Add(-time.Second)

	makeTraffic := func(sampled time.Time, routeUp, routeDown int64) *EntryTraffic {
		counters := map[string]TrafficCounter{}
		for _, c := range d.Entry.Credentials {
			counters[c.Credential.ID] = TrafficCounter{}
		}
		counters[routeCredID] = TrafficCounter{Upload: routeUp, Download: routeDown}
		return &EntryTraffic{
			StartedAt: started.Format(time.RFC3339Nano),
			SampledAt: sampled,
			Counters:  counters,
		}
	}

	obs1 := healthyEntryObservation(d, t1)
	obs1.Traffic = makeTraffic(t1, 120, 340)
	obs1.Observatory = &EntryObservatoryReport{SampledAt: t1, Paths: []ObservatoryPathStatus{}}
	if _, err := s.Exchange(context.Background(), entryCert, &obs1); err != nil {
		t.Fatalf("bounded forward-skewed exchange failed: %v", err)
	}
	reportRuntime(t, s, landingCert, s.nodes[landingCert].Desired)

	entryNode := s.nodes[entryCert]
	if entryNode.Receipt == nil || entryNode.Receipt.EntryHealth == nil || entryNode.Receipt.Traffic == nil || entryNode.Receipt.Observatory == nil {
		t.Fatalf("expected skewed EntryHealth, Traffic, and Observatory to be accepted, got %#v", entryNode.Receipt)
	}
	if !entryNode.EntryHealthBarrierAt.Equal(t1) {
		t.Fatalf("expected EntryHealthBarrierAt=%v, got %v", t1, entryNode.EntryHealthBarrierAt)
	}
	if !entryPeerFresh(entryNode, s.nodes[landingCert], time.Now().UTC()) {
		t.Fatal("entryPeerFresh rejected bounded forward-skewed health/start/check timestamps")
	}

	check, ok := s.nodes[landingCert].Checks[entryNode.ID]
	if !ok {
		t.Fatal("expected owned route check for skewed entry")
	}
	p := check.Request
	probeResult := RouteProbeResult{
		AttemptID:    p.AttemptID,
		SnapshotID:   p.SnapshotID,
		EntryID:      p.EntryID,
		LandingID:    p.LandingID,
		Revision:     p.Revision,
		ConfigSHA256: p.ConfigSHA256,
		CheckedAt:    t1,
		Passed:       true,
		TLSVerified:  true,
		HTTPStatus:   200,
		ObservedExit: p.ExpectedExit,
	}
	if _, err := s.RouteExchange(context.Background(), entryCert, &probeResult); err != nil {
		t.Fatalf("route exchange failed under bounded forward skew: %v", err)
	}

	inv := s.Business()
	if len(inv.Routes) != 1 || inv.Routes[0].State != "verified" || inv.Routes[0].TrafficSample == nil {
		t.Fatalf("expected verified route with trafficSample, got %#v", inv.Routes)
	}
	if inv.Routes[0].TrafficSample.UploadBytes != 120 || inv.Routes[0].TrafficSample.DownloadBytes != 340 {
		t.Fatalf("unexpected route trafficSample: %#v", inv.Routes[0].TrafficSample)
	}

	beforeCounter := s.business.material.TrafficCounters[routeCredID]
	t2 := t1.Add(500 * time.Millisecond)
	obs2 := obs1.clone()
	obs2.EntryHealth.SampledAt = t2
	for id, peer := range obs2.EntryHealth.Peers {
		peer.Status.CheckedAt = t2.Add(-100 * time.Millisecond)
		peer.Status.LastHealthyAt = t2.Add(-100 * time.Millisecond)
		obs2.EntryHealth.Peers[id] = peer
	}
	obs2.Traffic = makeTraffic(t2, 150, 380)
	obs2.Observatory = &EntryObservatoryReport{SampledAt: t2, Paths: []ObservatoryPathStatus{}}
	if _, err := s.Exchange(context.Background(), entryCert, &obs2); err != nil {
		t.Fatalf("second bounded forward-skewed exchange failed: %v", err)
	}
	afterCounter := s.business.material.TrafficCounters[routeCredID]
	if afterCounter.UploadBytes != beforeCounter.UploadBytes+30 || afterCounter.DownloadBytes != beforeCounter.DownloadBytes+40 {
		t.Fatalf("owned traffic delta wrong under forward skew: before=%#v after=%#v", beforeCounter, afterCounter)
	}
	inv = s.Business()
	if len(inv.Routes) != 1 || inv.Routes[0].TrafficSample == nil || inv.Routes[0].TrafficSample.UploadBytes != 150 || inv.Routes[0].TrafficSample.DownloadBytes != 380 {
		t.Fatalf("updated route trafficSample missing: %#v", inv.Routes)
	}

	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(s.path)
	if err != nil {
		t.Fatalf("reopen failed after skewed observations: %v", err)
	}
	if err := reopened.LoadBusiness(s.business.keyPath); err != nil {
		t.Fatalf("business reload failed after skewed observations: %v", err)
	}
	if !reopened.nodes[entryCert].EntryHealthBarrierAt.Equal(t2) {
		t.Fatalf("reopen lost skewed EntryHealthBarrierAt: got %v want %v", reopened.nodes[entryCert].EntryHealthBarrierAt, t2)
	}

	// Replay barrier must remain strictly monotonic while timestamps are skewed ahead of controller time.
	// Re-anchor t3 and the replayed observation near now + 3.5s so both remain ahead of controller time
	// across the backup/restore and nil-clear commits below without risking wall-clock flake.
	t3 := time.Now().UTC().Add(3500 * time.Millisecond)
	blocked := healthyEntryObservation(d, t3)
	peer := blocked.EntryHealth.Peers["landing-example"]
	peer.Status.State, peer.Status.AllowedUntil = "blocked", time.Time{}
	blocked.EntryHealth.Peers["landing-example"] = peer
	if _, err := s.Exchange(context.Background(), entryCert, &blocked); err != nil {
		t.Fatalf("blocked exchange failed: %v", err)
	}
	reportedAfterBlocked := s.nodes[entryCert].ReportedAt
	if s.nodes[entryCert].Receipt.EntryHealth.Peers["landing-example"].Status.State != "blocked" || !s.nodes[entryCert].EntryHealthBarrierAt.Equal(t3) {
		t.Fatal("blocked observation did not update receipt and barrier")
	}

	replayNearT3 := healthyEntryObservation(d, t3.Add(-200*time.Millisecond))
	if _, err := s.Exchange(context.Background(), entryCert, &replayNearT3); err != nil {
		t.Fatal(err)
	}
	if s.nodes[entryCert].Receipt.EntryHealth.Peers["landing-example"].Status.State != "blocked" || !s.nodes[entryCert].ReportedAt.Equal(reportedAfterBlocked) {
		t.Fatal("replayed skewed healthy observation overwrote newer blocked state or extended freshness")
	}

	// Backup restore within the skew window must not move EntryHealthBarrierAt backwards.
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	if err := s.BackupController(time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	paths, err := filepath.Glob(filepath.Join(filepath.Dir(s.path), "controller-backup-*.gcm"))
	if err != nil || len(paths) != 1 {
		t.Fatalf("expected controller backup snapshot, err=%v paths=%v", err, paths)
	}
	parent, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(parent, 0700); err != nil {
		t.Fatal(err)
	}
	destination := filepath.Join(parent, "restored")
	if err := RestoreControllerBackup(paths[0], s.business.keyPath, destination); err != nil {
		t.Fatal(err)
	}
	restored, err := OpenStore(filepath.Join(destination, "nodes.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !restored.nodes[entryCert].EntryHealthBarrierAt.Equal(t3) {
		t.Fatalf("restore rewound EntryHealthBarrierAt: got %v want %v", restored.nodes[entryCert].EntryHealthBarrierAt, t3)
	}
	if _, err := restored.Exchange(context.Background(), entryCert, &replayNearT3); err != nil {
		t.Fatal(err)
	}
	if restored.nodes[entryCert].Receipt != nil {
		t.Fatal("replayed pre-backup skewed observation restored receipt after backup restore")
	}

	// Clearing via nil observation must not rewind EntryHealthBarrierAt below t3.
	if _, err := s.Exchange(context.Background(), entryCert, nil); err != nil {
		t.Fatal(err)
	}
	if s.nodes[entryCert].Receipt != nil || !s.nodes[entryCert].EntryHealthBarrierAt.Equal(t3) {
		t.Fatalf("nil clear rewound EntryHealthBarrierAt: receipt=%#v barrier=%v want=%v", s.nodes[entryCert].Receipt, s.nodes[entryCert].EntryHealthBarrierAt, t3)
	}
	if _, err := s.Exchange(context.Background(), entryCert, &replayNearT3); err != nil {
		t.Fatal(err)
	}
	if s.nodes[entryCert].Receipt != nil {
		t.Fatal("replayed skewed observation restored cleared receipt")
	}

	// A nil-health report carrying verified forward-skewed traffic must advance EntryHealthBarrierAt past traffic SampledAt.
	t4 := t3.Add(200 * time.Millisecond)
	nilHealthWithTraffic := Observation{
		AppliedReceipt: glivela.AppliedReceipt{Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, RuntimeReady: true},
		Traffic:        makeTraffic(t4, 180, 420),
	}
	if _, err := s.Exchange(context.Background(), entryCert, &nilHealthWithTraffic); err != nil {
		t.Fatalf("nil-health skewed traffic exchange failed: %v", err)
	}
	if s.nodes[entryCert].Receipt == nil || s.nodes[entryCert].Receipt.EntryHealth != nil || !s.nodes[entryCert].EntryHealthBarrierAt.Equal(t4) {
		t.Fatalf("expected nil-health exchange to advance barrier to %v, got receipt=%#v barrier=%v", t4, s.nodes[entryCert].Receipt, s.nodes[entryCert].EntryHealthBarrierAt)
	}
	replayBeforeT4 := healthyEntryObservation(d, t3.Add(100*time.Millisecond))
	if _, err := s.Exchange(context.Background(), entryCert, &replayBeforeT4); err != nil {
		t.Fatal(err)
	}
	if s.nodes[entryCert].Receipt.EntryHealth != nil {
		t.Fatal("replayed healthy observation older than traffic SampledAt restored EntryHealth")
	}
}

func TestExchangeAndViewsRejectObservationBeyondClockSkewTolerance(t *testing.T) {
	now := time.Now().UTC()
	if nodeSampleInFuture(now.Add(nodeClockSkewTolerance), now) {
		t.Fatal("exact tolerance boundary rejected")
	}
	if !nodeSampleInFuture(now.Add(nodeClockSkewTolerance+time.Nanosecond), now) {
		t.Fatal("sample past tolerance boundary accepted")
	}

	s, d, entryCert, landingCert := subscriptionFixture(t, true)
	reportRuntime(t, s, landingCert, s.nodes[landingCert].Desired)
	beyond := time.Now().UTC().Add(nodeClockSkewTolerance + 2*time.Second)

	// 1. Owned traffic beyond tolerance is refused without changing counters or ReportedAt.
	beforeReported := s.nodes[entryCert].ReportedAt
	beforeCounter := s.business.material.TrafficCounters[d.Entry.Credentials[0].Credential.ID]
	badTraffic := quotaReceipt(d, time.Now().UTC().Add(-time.Minute), beyond, 500)
	if _, err := s.Exchange(context.Background(), entryCert, badTraffic); err == nil {
		t.Fatal("traffic beyond clock skew tolerance accepted")
	}
	if !s.nodes[entryCert].ReportedAt.Equal(beforeReported) || s.business.material.TrafficCounters[d.Entry.Credentials[0].Credential.ID] != beforeCounter {
		t.Fatal("refused beyond-tolerance traffic mutated node or ledger state")
	}

	// 2. EntryHealth and Observatory beyond tolerance are discarded cleanly without poisoning the barrier.
	badObs := healthyEntryObservation(d, beyond)
	badObs.Observatory = &EntryObservatoryReport{SampledAt: beyond, Paths: []ObservatoryPathStatus{}}
	if _, err := s.Exchange(context.Background(), entryCert, &badObs); err != nil {
		t.Fatalf("beyond-tolerance health/observatory blocked config delivery: %v", err)
	}
	entryNode := s.nodes[entryCert]
	if entryNode.Receipt == nil || entryNode.Receipt.EntryHealth != nil || entryNode.Receipt.Observatory != nil {
		t.Fatalf("expected beyond-tolerance EntryHealth and Observatory to be discarded, got %#v", entryNode.Receipt)
	}
	if entryNode.EntryHealthBarrierAt.After(time.Now().UTC()) {
		t.Fatalf("beyond-tolerance health poisoned EntryHealthBarrierAt: %v", entryNode.EntryHealthBarrierAt)
	}

	// 3. entryPeerFresh rejects health/start/check timestamps beyond tolerance.
	directNode := entryNode
	directNode.Receipt = &badObs
	if entryPeerFresh(directNode, s.nodes[landingCert], time.Now().UTC()) {
		t.Fatal("entryPeerFresh accepted observation beyond clock skew tolerance")
	}

	// 4. Business view verifiedEntryTrafficLocked ignores traffic beyond tolerance.
	validNow := time.Now().UTC().Add(time.Second)
	good := healthyEntryObservation(d, validNow)
	good.Traffic = quotaReceipt(d, validNow.Add(-time.Minute), validNow, 100).Traffic
	if _, err := s.Exchange(context.Background(), entryCert, &good); err != nil {
		t.Fatal(err)
	}
	beforeInv := s.Business()
	if len(beforeInv.Routes) != 1 || beforeInv.Routes[0].TrafficSample == nil {
		t.Fatalf("expected Business view traffic sample within tolerance, got %#v", beforeInv.Routes)
	}
	mutated := s.nodes[entryCert]
	copiedReceipt := mutated.Receipt.clone()
	copiedReceipt.Traffic.SampledAt = time.Now().UTC().Add(nodeClockSkewTolerance + 2*time.Second)
	mutated.Receipt = &copiedReceipt
	s.nodes[entryCert] = mutated
	inv := s.Business()
	if len(inv.Routes) != 1 || inv.Routes[0].TrafficSample != nil {
		t.Fatalf("Business view exposed beyond-tolerance traffic sample: %#v", inv.Routes)
	}
}
