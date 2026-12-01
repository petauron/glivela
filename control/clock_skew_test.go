package control

import (
	"context"
	"os"
	"path/filepath"
	"strings"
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
	if err := reopened.loadBusiness(s.business.keyPath, true); err != nil {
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
	if err := restoreControllerBackup(paths[0], s.business.keyPath, destination, true); err != nil {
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

func TestEntryQuotaClockSkewTolerance(t *testing.T) {
	q, d, cutover := quotaFixture(t)
	now := cutover.Add(time.Minute)

	q1, _, err := advanceEntryQuota(q, d, quotaReceipt(d, cutover, now.Add(nodeClockSkewTolerance), 15), now)
	if err != nil {
		t.Fatalf("quota sample at exact skew tolerance rejected: %v", err)
	}
	if q1.UsedBytes != q.UsedBytes+15 {
		t.Fatalf("unexpected quota used bytes: got %d want %d", q1.UsedBytes, q.UsedBytes+15)
	}
	if _, _, err := advanceEntryQuota(q, d, quotaReceipt(d, cutover, now.Add(nodeClockSkewTolerance+time.Nanosecond), 15), now); err == nil {
		t.Fatal("quota sample beyond clock skew tolerance accepted")
	}

	// Unlimited transport-origin quotas derive CutoverAt from node StartedAt; seeded quotas remain strict.
	origin := d.clone()
	unlimited := &EntryQuota{
		CutoverAt:       now.Add(nodeClockSkewTolerance),
		Base:            d.clone(),
		TransportOrigin: &origin,
		Forwarded:       quotaReceipt(d, now.Add(nodeClockSkewTolerance), now.Add(nodeClockSkewTolerance), 0).Traffic,
	}
	if _, _, err := advanceEntryQuota(unlimited, d, nil, now); err != nil {
		t.Fatalf("unlimited transport-origin CutoverAt at exact skew tolerance rejected: %v", err)
	}
	unlimitedBeyond := unlimited.clone()
	unlimitedBeyond.CutoverAt = now.Add(nodeClockSkewTolerance + time.Nanosecond)
	unlimitedBeyond.Forwarded = quotaReceipt(d, unlimitedBeyond.CutoverAt, unlimitedBeyond.CutoverAt, 0).Traffic
	if _, _, err := advanceEntryQuota(unlimitedBeyond, d, nil, now); err == nil {
		t.Fatal("unlimited transport-origin CutoverAt beyond skew tolerance accepted")
	}
	seededAhead := q.clone()
	seededAhead.CutoverAt = now.Add(time.Nanosecond)
	seededAhead.Forwarded = quotaReceipt(d, seededAhead.CutoverAt, seededAhead.CutoverAt, 0).Traffic
	if _, _, err := advanceEntryQuota(seededAhead, d, nil, now); err == nil {
		t.Fatal("seeded quota CutoverAt ahead of controller clock accepted")
	}
}

func TestTransportTailResumeSwitchAndProbeUpdateClockSkewTolerance(t *testing.T) {
	newQuotaStore := func(t *testing.T) (*Store, *EntryQuota, Desired, time.Time, string) {
		t.Helper()
		s := store(t)
		q, d, started := quotaFixture(t)
		q.ResetDay, q.Timezone, q.NextResetAt = 0, "", time.Time{}
		q.TotalBytes = 1000000
		cert := strings.Repeat("a", 64)
		if err := s.Put(Node{ID: "entry-example", CertificateID: cert, Desired: d, EntryQuota: q}); err != nil {
			t.Fatal(err)
		}
		return s, q, d, started, cert
	}

	t.Run("tail-and-resume", func(t *testing.T) {
		s, q, d, started, cert := newQuotaStore(t)
		t1 := time.Now().UTC().Add(2 * time.Second)
		receipt := healthyEntryObservation(d, t1)
		receipt.Traffic = quotaReceipt(d, started, t1, 25).Traffic
		if _, err := s.Exchange(context.Background(), cert, &receipt); err != nil {
			t.Fatal(err)
		}
		if !s.nodes[cert].EntryHealthBarrierAt.Equal(t1) {
			t.Fatalf("expected EntryHealthBarrierAt=%v, got %v", t1, s.nodes[cert].EntryHealthBarrierAt)
		}

		beyond := time.Now().UTC().Add(nodeClockSkewTolerance + 2*time.Second)
		badTail := TransportTail{Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, Traffic: quotaReceipt(d, started, beyond, 30).Traffic}
		if s.RecordTransportTail(context.Background(), cert, badTail) == nil {
			t.Fatal("RecordTransportTail accepted sample beyond clock skew tolerance")
		}

		t2 := t1.Add(200 * time.Millisecond)
		tail := TransportTail{Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, Traffic: quotaReceipt(d, started, t2, 30).Traffic}
		if err := s.RecordTransportTail(context.Background(), cert, tail); err != nil {
			t.Fatalf("RecordTransportTail rejected bounded forward-skewed sample: %v", err)
		}
		if s.nodes[cert].EntryQuota.UsedBytes != q.UsedBytes+30 || !s.nodes[cert].EntryHealthBarrierAt.Equal(t2) {
			t.Fatalf("unexpected tail state: used=%d barrier=%v want=%v", s.nodes[cert].EntryQuota.UsedBytes, s.nodes[cert].EntryHealthBarrierAt, t2)
		}

		t3 := t2.Add(200 * time.Millisecond)
		t3Health := t3.Add(50 * time.Millisecond)
		badTrafficResume := healthyEntryObservation(d, t3)
		badTrafficResume.Traffic = quotaReceipt(d, started, beyond, 35).Traffic
		if s.ResumeTransportPreparation(context.Background(), cert, badTrafficResume) == nil {
			t.Fatal("ResumeTransportPreparation accepted traffic beyond clock skew tolerance")
		}

		badHealthResume := healthyEntryObservation(d, beyond)
		badHealthResume.Traffic = quotaReceipt(d, started, t3, 35).Traffic
		if s.ResumeTransportPreparation(context.Background(), cert, badHealthResume) == nil {
			t.Fatal("ResumeTransportPreparation accepted entry health beyond clock skew tolerance")
		}

		goodResume := healthyEntryObservation(d, t3Health)
		goodResume.Traffic = quotaReceipt(d, started, t3, 35).Traffic
		if err := s.ResumeTransportPreparation(context.Background(), cert, goodResume); err != nil {
			t.Fatalf("ResumeTransportPreparation rejected bounded forward-skewed observation: %v", err)
		}
		if s.nodes[cert].TransportTail != nil || s.nodes[cert].EntryQuota.UsedBytes != q.UsedBytes+35 || !s.nodes[cert].EntryHealthBarrierAt.Equal(t3Health) {
			t.Fatalf("unexpected resumed state: tail=%v used=%d barrier=%v want=%v", s.nodes[cert].TransportTail, s.nodes[cert].EntryQuota.UsedBytes, s.nodes[cert].EntryHealthBarrierAt, t3Health)
		}

		// Pre-drain skewed health sampled between t1 and t2 must remain fenced after resume.
		preDrain := healthyEntryObservation(d, t1.Add(100*time.Millisecond))
		if _, err := s.Exchange(context.Background(), cert, &preDrain); err != nil {
			t.Fatal(err)
		}
		if s.nodes[cert].Receipt != nil || !s.nodes[cert].PublicationSuspended {
			t.Fatalf("pre-drain skewed observation restored health or publication after resume: receipt=%#v suspended=%v", s.nodes[cert].Receipt, s.nodes[cert].PublicationSuspended)
		}
	})

	t.Run("unlimited-recent-start", func(t *testing.T) {
		s := store(t)
		d := routedEntryArtifact(t)
		cert := strings.Repeat("c", 64)
		if err := s.Put(Node{ID: "entry-example", CertificateID: cert, Desired: d}); err != nil {
			t.Fatal(err)
		}
		started := time.Now().UTC().Add(1500 * time.Millisecond)
		t1 := started.Add(200 * time.Millisecond)
		obs := healthyEntryObservation(d, t1)
		obs.Traffic = quotaReceipt(d, started, t1, 25).Traffic
		if _, err := s.Exchange(context.Background(), cert, &obs); err != nil {
			t.Fatal(err)
		}
		t2 := t1.Add(200 * time.Millisecond)
		tail := TransportTail{Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, Traffic: quotaReceipt(d, started, t2, 30).Traffic}
		if err := s.RecordTransportTail(context.Background(), cert, tail); err != nil {
			t.Fatalf("RecordTransportTail failed for recently started skewed unlimited entry: %v", err)
		}
		if s.nodes[cert].EntryQuota == nil || s.nodes[cert].EntryQuota.UsedBytes != 5 || !s.nodes[cert].EntryHealthBarrierAt.Equal(t2) {
			t.Fatalf("unexpected unlimited tail state: quota=%#v barrier=%v want=%v", s.nodes[cert].EntryQuota, s.nodes[cert].EntryHealthBarrierAt, t2)
		}
		t3 := t2.Add(200 * time.Millisecond)
		resume := healthyEntryObservation(d, t3)
		resume.Traffic = quotaReceipt(d, started, t3, 35).Traffic
		if err := s.ResumeTransportPreparation(context.Background(), cert, resume); err != nil {
			t.Fatalf("ResumeTransportPreparation failed for recently started skewed unlimited entry: %v", err)
		}
		if s.nodes[cert].TransportTail != nil || s.nodes[cert].EntryQuota.UsedBytes != 10 || !s.nodes[cert].EntryHealthBarrierAt.Equal(t3) {
			t.Fatalf("unexpected unlimited resumed state: tail=%v used=%d barrier=%v want=%v", s.nodes[cert].TransportTail, s.nodes[cert].EntryQuota.UsedBytes, s.nodes[cert].EntryHealthBarrierAt, t3)
		}
	})

	t.Run("transport-switch", func(t *testing.T) {
		s, _, d, started, entryCert := newQuotaStore(t)
		landingCert := strings.Repeat("b", 64)
		land := Node{ID: "landing-example", CertificateID: landingCert, Desired: artifact(1)}
		if err := s.Put(land); err != nil {
			t.Fatal(err)
		}
		t1 := time.Now().UTC().Add(2 * time.Second)
		receipt := quotaReceipt(d, started, t1, 25)
		if _, err := s.Exchange(context.Background(), entryCert, receipt); err != nil {
			t.Fatal(err)
		}
		if err := s.RecordTransportTail(context.Background(), entryCert, TransportTail{Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, Traffic: receipt.Traffic}); err != nil {
			t.Fatal(err)
		}
		request := TransportSwitch{
			LandingID: land.ID,
			Transport: glivela.PrivateTransport{Protocol: "ss2022", Key: "AAECAwQFBgcICQoLDA0ODw=="},
			Expected: map[string]TransportCheckpoint{
				land.ID:         {Revision: 1, ConfigSHA256: land.Desired.ConfigSHA256},
				"entry-example": {Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, Traffic: receipt.Traffic.clone()},
			},
		}

		saved := s.nodes[entryCert]
		beyond := time.Now().UTC().Add(nodeClockSkewTolerance + 2*time.Second)
		futureNode := saved
		futureNode.TransportTail = &TransportTail{Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, Traffic: receipt.Traffic.clone()}
		futureNode.TransportTail.Traffic.SampledAt = beyond
		futureNode.EntryQuota = saved.EntryQuota.clone()
		futureNode.EntryQuota.Raw = futureNode.TransportTail.Traffic.clone()
		futureNode.EntryQuota.Forwarded.SampledAt = beyond
		s.nodes[entryCert] = futureNode
		badReq := request
		badReq.Expected = map[string]TransportCheckpoint{
			land.ID:         request.Expected[land.ID],
			"entry-example": {Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, Traffic: futureNode.TransportTail.Traffic.clone()},
		}
		if s.SwitchPrivateTransport(badReq) == nil {
			t.Fatal("SwitchPrivateTransport accepted tail beyond clock skew tolerance")
		}

		s.nodes[entryCert] = saved
		if err := s.SwitchPrivateTransport(request); err != nil {
			t.Fatalf("SwitchPrivateTransport rejected bounded forward-skewed tail: %v", err)
		}
	})

	t.Run("probe-update", func(t *testing.T) {
		s, _, d, started, cert := newQuotaStore(t)
		t1 := time.Now().UTC().Add(2 * time.Second)
		receipt := quotaReceipt(d, started, t1, 25)
		if _, err := s.Exchange(context.Background(), cert, receipt); err != nil {
			t.Fatal(err)
		}
		if err := s.RecordTransportTail(context.Background(), cert, TransportTail{Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, Traffic: receipt.Traffic}); err != nil {
			t.Fatal(err)
		}
		peer := d.EntryNetwork.Peers[0]
		request := ProbeUpdate{
			EntryID:  "entry-example",
			Expected: TransportCheckpoint{Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, Traffic: receipt.Traffic.clone()},
			Targets:  map[string]string{peer.EgressID: "https://probe.example.net"},
		}

		saved := s.nodes[cert]
		beyond := time.Now().UTC().Add(nodeClockSkewTolerance + 2*time.Second)
		futureNode := saved
		futureNode.TransportTail = &TransportTail{Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, Traffic: receipt.Traffic.clone()}
		futureNode.TransportTail.Traffic.SampledAt = beyond
		futureNode.EntryQuota = saved.EntryQuota.clone()
		futureNode.EntryQuota.Raw = futureNode.TransportTail.Traffic.clone()
		futureNode.EntryQuota.Forwarded.SampledAt = beyond
		s.nodes[cert] = futureNode
		badReq := request
		badReq.Expected.Traffic = futureNode.TransportTail.Traffic.clone()
		if s.UpdateProbeTargets(badReq) == nil {
			t.Fatal("UpdateProbeTargets accepted tail beyond clock skew tolerance")
		}

		s.nodes[cert] = saved
		if err := s.UpdateProbeTargets(request); err != nil {
			t.Fatalf("UpdateProbeTargets rejected bounded forward-skewed tail: %v", err)
		}
	})
}
