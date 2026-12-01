package control

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
	"github.com/petauron/glivela/landing"
)

func TestLatencyProbeValidateSupportsIPv4AndIPv6Sources(t *testing.T) {
	valid := []LatencyProbe{
		{AttemptID: "a1", EntryID: "entry-a", LandingID: "relay-a", Port: glivela.RelayPoolPort, Address: "8.8.8.8", Source: "1.1.1.1"},
		{AttemptID: "a2", EntryID: "relay-a", LandingID: "landing-a", Port: glivela.RelayPoolPort, Address: "8.8.4.4", Source: "10.0.0.5"},
		{AttemptID: "a3", EntryID: "entry-a", LandingID: "relay-a", Port: glivela.RelayPoolPort, Address: "2606:4700:4700::1111", Source: "2001:4860:4860::8888"},
		{AttemptID: "a4", EntryID: "entry-a", LandingID: "landing-a", Port: 1080, Address: "8.8.8.8"},
	}
	for _, p := range valid {
		if err := p.Validate(); err != nil {
			t.Fatalf("expected valid probe %+v, got %v", p, err)
		}
	}
	invalid := []LatencyProbe{
		{AttemptID: "b1", EntryID: "entry-a", LandingID: "entry-a", Port: glivela.RelayPoolPort, Address: "8.8.8.8", Source: "1.1.1.1"},
		{AttemptID: "b2", EntryID: "entry-a", LandingID: "relay-a", Port: glivela.RelayPoolPort, Address: "2606:4700:4700::1111", Source: "1.1.1.1"},
		{AttemptID: "b3", EntryID: "entry-a", LandingID: "relay-a", Port: glivela.RelayPoolPort, Address: "8.8.8.8", Source: "2001:4860:4860::8888"},
		{AttemptID: "b4", EntryID: "entry-a", LandingID: "relay-a", Port: glivela.RelayPoolPort, Address: "8.8.8.8", Source: "8.8.8.8"},
		{AttemptID: "b5", EntryID: "entry-a", LandingID: "relay-a", Port: 1080, Address: "8.8.8.8", Source: "1.1.1.1"},
		{AttemptID: "b6", EntryID: "entry-a", LandingID: "relay-a", Port: glivela.RelayPoolPort, Address: "10.0.0.2", Source: "10.0.0.1"},
	}
	for _, p := range invalid {
		if err := p.Validate(); err == nil {
			t.Fatalf("expected invalid probe to be rejected: %+v", p)
		}
	}
}

func TestLatencyDialConfigSelectsAddressFamily(t *testing.T) {
	netName, addr, err := latencyDialConfig("")
	if err != nil || netName != "tcp" || addr != nil {
		t.Fatalf("empty source: net=%q addr=%v err=%v", netName, addr, err)
	}
	netName, addr, err = latencyDialConfig("1.1.1.1")
	if err != nil || netName != "tcp4" || addr == nil || addr.IP.String() != "1.1.1.1" {
		t.Fatalf("ipv4 source: net=%q addr=%v err=%v", netName, addr, err)
	}
	netName, addr, err = latencyDialConfig("2001:4860:4860::8888")
	if err != nil || netName != "tcp6" || addr == nil || addr.IP.String() != "2001:4860:4860::8888" {
		t.Fatalf("ipv6 source: net=%q addr=%v err=%v", netName, addr, err)
	}
	if _, _, err := latencyDialConfig("not-an-ip"); err == nil {
		t.Fatal("invalid source accepted")
	}
}

func TestRelayPoolPerLegLatencyTargetsExchangeAndHistory(t *testing.T) {
	s, entryCert, landing1Cert, grant := managedServerLandingFixture(t)
	revision := func() uint64 { return s.business.material.Plan.Accounts[0].Account.DesiredRevision }

	relayACert := strings.Repeat("c", 64)
	relayBCert := strings.Repeat("d", 64)
	relayAID := enrollPoolTestLanding(t, s, "relay-a", relayACert, "100.64.0.21", "9.9.9.10", "2001:4860:4860::1111")
	relayBID := enrollPoolTestLanding(t, s, "relay-b", relayBCert, "100.64.0.22", "9.9.9.11", "9.9.9.11")
	landing1ID := s.nodes[entryCert].Desired.EntryNetwork.Peers[0].Identity
	reportFreshEntry(t, s, entryCert)

	obs := glivela.DefaultObservatoryConfig()
	if _, err := s.ChangeEntryRelayConfig(context.Background(), EntryRelayConfigChange{
		EntryID:          grant.EntryID,
		ExpectedRevision: s.nodes[entryCert].Desired.Revision,
		Config:           glivela.EntryRelayConfig{SourceIPv4: "1.1.1.10", SourceIPv6: "2001:4860:4860::8888", Observatory: &obs},
	}); err != nil {
		t.Fatal(err)
	}

	// Pool 1: IPv6 Leg 1 (entry -> relay-a) + IPv6 Leg 2 (relay-a -> landing-example).
	// Pool 2: IPv4 Leg 1 (entry -> relay-b) + IPv4 Leg 2 (relay-b -> landing-example).
	if _, err := s.ChangeRelayPool(context.Background(), RelayPoolChange{
		Pool: glivela.RelayPool{
			ID:       "pool-v6",
			Name:     "Pool V6",
			Strategy: glivela.DefaultRelayPoolStrategy(1),
			Members: []glivela.RelayPoolMember{
				{NodeID: "relay-a", CertificateID: relayACert, IngressIPv6: "2001:4860:4860::1111", EgressIPv6: "2001:4860:4860::1111"},
			},
		},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ChangeRelayPool(context.Background(), RelayPoolChange{
		Pool: glivela.RelayPool{
			ID:       "pool-v4",
			Name:     "Pool V4",
			Strategy: glivela.DefaultRelayPoolStrategy(1),
			Members: []glivela.RelayPoolMember{
				{NodeID: "relay-b", CertificateID: relayBCert, IngressIPv4: "9.9.9.11", EgressIPv4: "9.9.9.11"},
			},
		},
	}); err != nil {
		t.Fatal(err)
	}

	gV6 := grant
	gV6.ID = "pooled-v6"
	gV6.RelayPoolID = "pool-v6"
	gV6.LandingAddress = "2606:4700:4700::1111"
	gV6.ExpectedExit = "8.8.8.8"
	gV6.EgressIP = "8.8.8.8"
	gV6.Name = "V6 Pooled"
	gV6.ExpectedRevision = revision()
	if _, err := s.ChangeRoute(context.Background(), gV6); err != nil {
		t.Fatal(err)
	}

	gV4 := grant
	gV4.ID = "pooled-v4"
	gV4.RelayPoolID = "pool-v4"
	gV4.LandingAddress = "8.8.4.4"
	gV4.ExpectedExit = "8.8.4.4"
	gV4.EgressIP = "8.8.4.4"
	gV4.Name = "V4 Pooled"
	gV4.ExpectedRevision = revision()
	if _, err := s.ChangeRoute(context.Background(), gV4); err != nil {
		t.Fatal(err)
	}

	reportFreshLanding(t, s, relayACert, relayAID)
	reportFreshLanding(t, s, relayBCert, relayBID)
	reportFreshLanding(t, s, landing1Cert, landing1ID)
	reportFreshEntry(t, s, entryCert)

	views, err := s.RouteLatencies(true, false)
	if err != nil {
		t.Fatal(err)
	}
	byKey := map[string]LatencyView{}
	for _, v := range views {
		byKey[latencyPathKey(v.EntryID, v.LandingID, v.Port, v.Source, v.Address)] = v
	}
	leg1V6Key := latencyPathKey(grant.EntryID, "relay-a", glivela.RelayPoolPort, "2001:4860:4860::8888", "2001:4860:4860::1111")
	leg2V6Key := latencyPathKey("relay-a", grant.EgressID, glivela.RelayPoolPort, "2001:4860:4860::1111", "2606:4700:4700::1111")
	leg1V4Key := latencyPathKey(grant.EntryID, "relay-b", glivela.RelayPoolPort, "1.1.1.10", "9.9.9.11")
	leg2V4Key := latencyPathKey("relay-b", grant.EgressID, glivela.RelayPoolPort, "9.9.9.11", "8.8.4.4")
	for _, wantKey := range []string{leg1V6Key, leg2V6Key, leg1V4Key, leg2V4Key} {
		v, ok := byKey[wantKey]
		if !ok || v.State != "pending" {
			t.Fatalf("missing or non-pending relay pool leg %s: ok=%v view=%+v", wantKey, ok, v)
		}
	}

	// Destination-only landing has no outgoing relay legs and receives nil.
	ctx := context.Background()
	if p, err := s.LatencyExchange(ctx, landing1Cert, nil); err != nil || p != nil {
		t.Fatalf("destination-only landing received unexpected probe: %+v err=%v", p, err)
	}

	// Drain all queued probes for entryCert (Leg 1 v4/v6 + any two-hop) and relayACert/relayBCert (Leg 2).
	deliverProbes := func(cert string, latency float64) []LatencyProbe {
		t.Helper()
		var probes []LatencyProbe
		for i := 0; i < 8; i++ {
			p, err := s.LatencyExchange(ctx, cert, nil)
			if err != nil {
				t.Fatalf("LatencyExchange(%s) fetch: %v", cert, err)
			}
			if p == nil {
				break
			}
			probes = append(probes, *p)
			ms := latency
			// Ensure another certificate cannot report this node's attempt.
			if _, err := s.LatencyExchange(ctx, landing1Cert, &LatencyResult{AttemptID: p.AttemptID, LatencyMillis: &ms, Samples: 3}); err == nil {
				t.Fatalf("foreign certificate accepted for attempt %s", p.AttemptID)
			}
			if _, err := s.LatencyExchange(ctx, cert, &LatencyResult{AttemptID: p.AttemptID, LatencyMillis: &ms, Samples: 3}); err != nil {
				t.Fatalf("LatencyExchange(%s) report: %v", cert, err)
			}
		}
		return probes
	}

	entryProbes := deliverProbes(entryCert, 18.5)
	relayAProbes := deliverProbes(relayACert, 42.0)
	relayBProbes := deliverProbes(relayBCert, 55.5)
	if len(entryProbes) < 2 || len(relayAProbes) != 1 || len(relayBProbes) != 1 {
		t.Fatalf("unexpected probe counts: entry=%d relayA=%d relayB=%d", len(entryProbes), len(relayAProbes), len(relayBProbes))
	}
	if relayAProbes[0].EntryID != "relay-a" || relayAProbes[0].LandingID != grant.EgressID || relayAProbes[0].Source != "2001:4860:4860::1111" || relayAProbes[0].Address != "2606:4700:4700::1111" {
		t.Fatalf("unexpected relay-a leg2 probe: %+v", relayAProbes[0])
	}
	if relayBProbes[0].EntryID != "relay-b" || relayBProbes[0].LandingID != grant.EgressID || relayBProbes[0].Source != "9.9.9.11" || relayBProbes[0].Address != "8.8.4.4" {
		t.Fatalf("unexpected relay-b leg2 probe: %+v", relayBProbes[0])
	}

	views, err = s.RouteLatencies(false, false)
	if err != nil {
		t.Fatal(err)
	}
	byKey = map[string]LatencyView{}
	for _, v := range views {
		byKey[latencyPathKey(v.EntryID, v.LandingID, v.Port, v.Source, v.Address)] = v
	}
	for key, wantMs := range map[string]float64{
		leg1V6Key: 18.5,
		leg2V6Key: 42.0,
		leg1V4Key: 18.5,
		leg2V4Key: 55.5,
	} {
		v, ok := byKey[key]
		if !ok || v.State != "ready" || v.LatencyMillis == nil || *v.LatencyMillis != wantMs || len(v.History) != 1 || v.HistoryUnavailable {
			t.Fatalf("unexpected completed view for %s: ok=%v view=%+v", key, ok, v)
		}
	}

	// Reload from disk and verify both IPv4 and IPv6 sourced histories survive cleanly.
	reloaded, err := OpenStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	if err := reloaded.loadBusiness(filepath.Join(filepath.Dir(s.path), "business.key"), true); err != nil {
		t.Fatal(err)
	}
	reloadedViews, err := reloaded.RouteLatencies(false, false)
	if err != nil {
		t.Fatal(err)
	}
	reloadedByKey := map[string]LatencyView{}
	for _, v := range reloadedViews {
		reloadedByKey[latencyPathKey(v.EntryID, v.LandingID, v.Port, v.Source, v.Address)] = v
	}
	for _, key := range []string{leg1V6Key, leg2V6Key, leg1V4Key, leg2V4Key} {
		v, ok := reloadedByKey[key]
		if !ok || len(v.History) != 1 || v.HistoryUnavailable {
			t.Fatalf("reloaded history missing for %s: ok=%v view=%+v", key, ok, v)
		}
	}

	// Draining relay-b removes its Leg 1 and Leg 2 targets while keeping relay-a intact.
	poolV4 := s.business.material.RelayPools["pool-v4"]
	poolV4.Members[0].Drained = true
	poolV4.Members[0].DrainReason = "maintenance"
	if _, err := s.ChangeRelayPool(ctx, RelayPoolChange{Pool: poolV4, ExpectedRevision: poolV4.Revision}); err != nil {
		t.Fatal(err)
	}
	afterDrain, err := s.RouteLatencies(false, false)
	if err != nil {
		t.Fatal(err)
	}
	afterByKey := map[string]LatencyView{}
	for _, v := range afterDrain {
		afterByKey[latencyPathKey(v.EntryID, v.LandingID, v.Port, v.Source, v.Address)] = v
	}
	if _, ok := afterByKey[leg1V4Key]; ok {
		t.Fatal("drained relay-b leg1 target was not pruned")
	}
	if _, ok := afterByKey[leg2V4Key]; ok {
		t.Fatal("drained relay-b leg2 target was not pruned")
	}
	if _, ok := afterByKey[leg1V6Key]; !ok {
		t.Fatal("active relay-a leg1 target disappeared")
	}
	if _, ok := afterByKey[leg2V6Key]; !ok {
		t.Fatal("active relay-a leg2 target disappeared")
	}
}

func TestRelayPoolLatencyAuthorizationFailClosedAndStarvationRotation(t *testing.T) {
	// relayEIHListenerAuthorizesEdge must enforce exact address, port, ServerKey, role, userKey, and source.
	edge := glivela.EntryRelayEdge{RelayNodeID: "relay-a", Address: "9.9.9.10", Port: glivela.RelayPoolPort, Source: "1.1.1.10"}
	goodListener := landing.EIHListener{
		Address:   "9.9.9.10",
		Port:      glivela.RelayPoolPort,
		ServerKey: "srv-key",
		Users:     []landing.EIHUser{{Role: "relay", Key: "usr-key", Source: "1.1.1.10"}},
	}
	if !relayEIHListenerAuthorizesEdge([]landing.EIHListener{goodListener}, edge, "srv-key", "usr-key") {
		t.Fatal("expected exact EIH listener to authorize relay edge")
	}
	if relayEIHListenerAuthorizesEdge([]landing.EIHListener{goodListener}, edge, "wrong-srv", "usr-key") ||
		relayEIHListenerAuthorizesEdge([]landing.EIHListener{goodListener}, edge, "srv-key", "wrong-usr") ||
		relayEIHListenerAuthorizesEdge([]landing.EIHListener{{Address: "9.9.9.10", Port: glivela.RelayPoolPort, ServerKey: "srv-key", Users: []landing.EIHUser{{Role: "landing", Key: "usr-key", Source: "1.1.1.10"}}}}, edge, "srv-key", "usr-key") ||
		relayEIHListenerAuthorizesEdge([]landing.EIHListener{{Address: "9.9.9.10", Port: glivela.RelayPoolPort, ServerKey: "srv-key", Users: []landing.EIHUser{{Role: "relay", Key: "usr-key", Source: "1.1.1.11"}}}}, edge, "srv-key", "usr-key") {
		t.Fatal("mismatched relay EIH listener authorized edge")
	}

	// findAuthorizedEIHLanding must fail closed on ambiguous matches across multiple landings.
	mkLanding := func(id string) Node {
		p := landing.Plan{
			EIHListeners: []landing.EIHListener{{
				Address: "8.8.4.4",
				Port:    glivela.RelayPoolPort,
				Users:   []landing.EIHUser{{Role: "landing", Source: "9.9.9.10"}},
			}},
		}
		return Node{ID: id, Desired: Desired{Landing: &p}}
	}
	rt := landing.EIHRelayTarget{Address: "8.8.4.4", Port: glivela.RelayPoolPort}
	if got, ok := findAuthorizedEIHLanding(map[string]Node{"landing-a": mkLanding("landing-a")}, "relay-a", "9.9.9.10", rt); !ok || got.ID != "landing-a" {
		t.Fatalf("unique landing match failed: ok=%v got=%q", ok, got.ID)
	}
	if _, ok := findAuthorizedEIHLanding(map[string]Node{"landing-a": mkLanding("landing-a"), "landing-b": mkLanding("landing-b")}, "relay-a", "9.9.9.10", rt); ok {
		t.Fatal("ambiguous EIH landing match was accepted")
	}

	// LatencyExchange must issue unissued probes ahead of previously-issued timed-out probes so
	// an older entry rejecting an IPv4-sourced probe cannot starve another probe.
	s, entryCert, landing1Cert, grant := managedServerLandingFixture(t)
	revision := func() uint64 { return s.business.material.Plan.Accounts[0].Account.DesiredRevision }
	relayBCert := strings.Repeat("e", 64)
	relayBID := enrollPoolTestLanding(t, s, "relay-b", relayBCert, "100.64.0.25", "9.9.9.15", "9.9.9.15")
	landing1ID := s.nodes[entryCert].Desired.EntryNetwork.Peers[0].Identity
	reportFreshEntry(t, s, entryCert)
	obs := glivela.DefaultObservatoryConfig()
	if _, err := s.ChangeEntryRelayConfig(context.Background(), EntryRelayConfigChange{
		EntryID:          grant.EntryID,
		ExpectedRevision: s.nodes[entryCert].Desired.Revision,
		Config:           glivela.EntryRelayConfig{SourceIPv4: "1.1.1.15", Observatory: &obs},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ChangeRelayPool(context.Background(), RelayPoolChange{
		Pool: glivela.RelayPool{
			ID:       "pool-rot",
			Name:     "Pool Rotation",
			Strategy: glivela.DefaultRelayPoolStrategy(1),
			Members:  []glivela.RelayPoolMember{{NodeID: "relay-b", CertificateID: relayBCert, IngressIPv4: "9.9.9.15", EgressIPv4: "9.9.9.15"}},
		},
	}); err != nil {
		t.Fatal(err)
	}
	g := grant
	g.ID = "pooled-rot"
	g.RelayPoolID = "pool-rot"
	g.LandingAddress = "8.8.4.4"
	g.ExpectedExit = "8.8.4.4"
	g.EgressIP = "8.8.4.4"
	g.Name = "Rot Pooled"
	g.ExpectedRevision = revision()
	if _, err := s.ChangeRoute(context.Background(), g); err != nil {
		t.Fatal(err)
	}
	reportFreshLanding(t, s, relayBCert, relayBID)
	reportFreshLanding(t, s, landing1Cert, landing1ID)
	reportFreshEntry(t, s, entryCert)

	if _, err := s.RouteLatencies(true, false); err != nil {
		t.Fatal(err)
	}
	first, err := s.LatencyExchange(context.Background(), entryCert, nil)
	if err != nil || first == nil {
		t.Fatalf("first LatencyExchange failed: probe=%+v err=%v", first, err)
	}
	// Simulate the first probe timing out (>30s) without a report while keeping an older QueuedAt.
	s.mu.Lock()
	for _, rec := range s.latencies {
		if rec.Probe.AttemptID == first.AttemptID {
			rec.QueuedAt = time.Now().UTC().Add(-2 * time.Minute)
			rec.IssuedAt = time.Now().UTC().Add(-45 * time.Second)
		}
	}
	s.mu.Unlock()
	second, err := s.LatencyExchange(context.Background(), entryCert, nil)
	if err != nil || second == nil {
		t.Fatalf("second LatencyExchange failed: probe=%+v err=%v", second, err)
	}
	if second.AttemptID == first.AttemptID {
		t.Fatalf("timed-out probe %s starved unissued probe", first.AttemptID)
	}
}
