package control

import (
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
	"github.com/petauron/glivela/landing"
)

func TestGroupedPathPlansRespectFamilyPinsAndMemberOrder(t *testing.T) {
	primary := Node{ID: "landing-primary", CertificateID: glivela.Identity("primary"), MaxLandingRenderVersion: landing.RenderVersion,
		Desired: Desired{Landing: &landing.Plan{EgressIP: "9.9.9.9"}}}
	backup := Node{ID: "landing-backup", CertificateID: glivela.Identity("backup"), MaxLandingRenderVersion: landing.RenderVersion,
		Desired: Desired{Landing: &landing.Plan{EgressIP: "1.1.1.1"}}}
	ipv6 := Node{ID: "landing-ipv6", CertificateID: glivela.Identity("ipv6"), MaxLandingRenderVersion: landing.RenderVersion,
		Desired: Desired{Landing: &landing.Plan{EgressIP: "2606:4700:4700::1111", IPv6OnlyAddress: "2606:4700:4700::1111"}}}
	entry := Node{ID: "entry", Desired: Desired{Entry: &glivela.XrayPlan{}}}
	byID := map[string]Node{entry.ID: entry, primary.ID: primary, backup.ID: backup, ipv6.ID: ipv6}
	group := glivela.LandingGroup{ID: "landing-group-example", Name: "Example", Revision: 1, Members: []glivela.LandingGroupMember{
		{NodeID: primary.ID, CertificateID: primary.CertificateID},
		{NodeID: backup.ID, CertificateID: backup.CertificateID},
		{NodeID: ipv6.ID, CertificateID: ipv6.CertificateID},
	}}
	material := glivela.ImportMaterial{
		LandingGroups:     map[string]glivela.LandingGroup{group.ID: group},
		EntryRelayConfigs: map[string]glivela.EntryRelayConfig{entry.ID: {SourceIPv4: "8.8.8.8", SourceIPv6: "2001:4860:4860::8888"}},
	}
	grant := glivela.RouteGrant{ID: "test-route", EntryID: entry.ID, AccountID: "example", EgressID: "legacy-v6", IPv4EgressID: "legacy-v4"}
	now := time.Date(2026, 1, 15, 0, 0, 0, 0, time.UTC)
	suspended := func(string) bool { return false }
	paths4 := groupedPathPlans(byID, material, grant, groupExit{group.ID, "", glivela.EgressIPv4Only}, now, suspended, nil)
	if len(paths4) != 2 || paths4[0].landingID != primary.ID || paths4[1].landingID != backup.ID {
		t.Fatal("IPv4 paths must retain primary and backup order")
	}
	paths6 := groupedPathPlans(byID, material, grant, groupExit{group.ID, "", glivela.EgressIPv6Only}, now, suspended, nil)
	if len(paths6) != 1 || paths6[0].landingID != ipv6.ID {
		t.Fatal("IPv6 branch admitted a mismatched exit family")
	}
	single := grant
	single.IPv4EgressID = ""
	exit := landingGroupExits(single, glivela.LandingGroupBinding{PrimaryGroupID: group.ID, PrimaryFamily: glivela.EgressIPv6Only})[0]
	if got := groupedPathPlans(byID, material, single, exit, now, suspended, nil); len(got) != 1 || got[0].landingID != ipv6.ID {
		t.Fatal("migration of a fixed IPv6-only grant lost the explicit family policy")
	}
	pinned := groupedPathPlans(byID, material, grant, groupExit{group.ID, "1.1.1.1", glivela.EgressIPv4Only}, now, suspended, nil)
	if len(pinned) != 1 || pinned[0].landingID != backup.ID {
		t.Fatal("explicit public exit was not preserved")
	}
	remaining := groupedPathPlans(byID, material, grant, groupExit{group.ID, "", glivela.EgressIPv4Only}, now, func(id string) bool { return id == primary.ID }, nil)
	if len(remaining) != 1 || remaining[0].landingID != backup.ID {
		t.Fatal("suspended landing remained eligible")
	}
	primary.CertificateID = glivela.Identity("different")
	byID[primary.ID] = primary
	remaining = groupedPathPlans(byID, material, grant, groupExit{group.ID, "", glivela.EgressIPv4Only}, now, suspended, nil)
	if len(remaining) != 1 || remaining[0].landingID != backup.ID {
		t.Fatal("a changed certificate inherited the old member authorization")
	}
}

func TestLandingGroupTargetsForNewConnections(t *testing.T) {
	const id = "group-route"
	plan := glivela.XrayPlan{Revision: 4, LandingRoutes: []glivela.EntryLandingRoute{{
		GrantID: id, Active: true,
		Primary: glivela.EntryLandingLeg{Candidates: []glivela.EntryLandingPath{{LandingID: "primary"}, {LandingID: "backup"}}},
		IPv4:    glivela.EntryLandingLeg{Candidates: []glivela.EntryLandingPath{{LandingID: "ipv4"}}},
	}}}
	primaryLeg, ipv4Leg := glivela.LandingGroupBalancerTag(id, false, 4), glivela.LandingGroupBalancerTag(id, true, 4)
	primary, backup := glivela.LandingGroupPathTag(id, false, 0), glivela.LandingGroupPathTag(id, false, 1)
	ipv4 := glivela.LandingGroupPathTag(id, true, 0)
	samples := map[string]landing.ObservatoryOutboundStatus{primary: {Alive: true, DelayMS: 30}, backup: {Alive: true, DelayMS: 10}, ipv4: {Alive: true}}
	if got := landingGroupTargets(plan, samples); got[primaryLeg] != primary || got[ipv4Leg] != ipv4 {
		t.Fatal("a faster backup displaced the preferred healthy member")
	}
	delete(samples, primary)
	if got := landingGroupTargets(plan, samples); got[primaryLeg] != backup || got[ipv4Leg] != ipv4 {
		t.Fatal("primary failure did not select the healthy backup independently")
	}
	if got := landingGroupTargets(plan, nil); got[primaryLeg] != "blocked" || got[ipv4Leg] != "blocked" {
		t.Fatal("expected a closed route before any path passes a probe")
	}
	plan.LandingRoutes[0].Active = false
	if len(landingGroupTargets(plan, samples)) != 0 {
		t.Fatal("preparation should leave the live route alone")
	}
}

func TestGroupedPathPlansKeepIPv4ExitOverIPv6Transport(t *testing.T) {
	const ipv6Address = "2606:4700:4700::1111"
	const ipv4Exit = "9.9.9.9"
	entry := Node{ID: "entry", Desired: Desired{Entry: &glivela.XrayPlan{NativeEgress: glivela.EgressIPv6Only}}}
	target := Node{ID: "landing", CertificateID: glivela.Identity("landing"), MaxLandingRenderVersion: landing.RenderVersion,
		Desired: Desired{Landing: &landing.Plan{EgressIP: ipv4Exit}}}
	member := glivela.RelayPoolMember{NodeID: target.ID, CertificateID: target.CertificateID, IngressIPv6: ipv6Address}
	group := glivela.LandingGroup{ID: "landing-group-example", Members: []glivela.LandingGroupMember{{NodeID: target.ID, CertificateID: target.CertificateID}}}
	m := glivela.ImportMaterial{
		LandingGroups:     map[string]glivela.LandingGroup{group.ID: group},
		EntryRelayConfigs: map[string]glivela.EntryRelayConfig{entry.ID: {SourceIPv6: "2001:4860:4860::8888"}},
		RelayPools:        map[string]glivela.RelayPool{"relay-pool-example": {Members: []glivela.RelayPoolMember{member}}},
	}
	grant := glivela.RouteGrant{ID: "group-route", EntryID: entry.ID, EgressID: "retired-landing", AccountID: "account"}
	byID := map[string]Node{entry.ID: entry, target.ID: target}
	getPaths := func(fixedIP string) []groupPathPlan {
		return groupedPathPlans(byID, m, grant, groupExit{group.ID, fixedIP, glivela.EgressIPv4Only}, time.Now(), func(string) bool { return false }, nil)
	}
	if paths := getPaths("1.1.1.1"); len(paths) != 0 {
		t.Fatal("the old fixed IP must exclude a member with a different exit")
	}
	if paths := getPaths(""); len(paths) != 1 || paths[0].address != ipv6Address || paths[0].exitIP != ipv4Exit {
		t.Fatalf("expected the enrolled IPv6 address and the member's IPv4 exit, got %+v", paths)
	}
	member.CertificateID = glivela.Identity("unrelated")
	m.RelayPools["relay-pool-example"] = glivela.RelayPool{Members: []glivela.RelayPoolMember{member}}
	if paths := getPaths(""); len(paths) != 0 {
		t.Fatal("a connection address from another certificate must not be used")
	}
}

func TestRetiredFixedLandingPeerKeepsSharedConsumer(t *testing.T) {
	retired := glivela.RouteGrant{ID: "retired", EntryID: "entry", EgressID: "old-landing"}
	shared := glivela.RouteGrant{ID: "shared", EntryID: retired.EntryID, EgressID: retired.EgressID}
	m := glivela.ImportMaterial{LandingGroupBindings: map[string]glivela.LandingGroupBinding{retired.ID: {
		Active: true, PrimaryGroupID: "landing-group-example", FixedTransportRetired: true,
	}}}
	if retiredFixedLandingPeers([]glivela.RouteGrant{retired, shared}, m)[retired.EgressID] {
		t.Fatal("a fixed peer shared with an unmigrated grant must remain")
	}
	m.DeletedRoutes = map[string]bool{shared.ID: true}
	if !retiredFixedLandingPeers([]glivela.RouteGrant{retired, shared}, m)[retired.EgressID] {
		t.Fatal("the peer should be removed once the only grant retires its fixed path")
	}
}

func TestPreferAdmittedGroupPathKeepsWorkingAddress(t *testing.T) {
	preferred := groupPathPlan{landingID: "landing", source: "8.8.8.8", address: "1.1.1.1", exitIP: "9.9.9.9"}
	current := groupPathPlan{landingID: "landing", source: "2001:4860:4860::8888", address: "2606:4700:4700::1111", exitIP: preferred.exitIP}
	previous := []glivela.EntryLandingPath{{LandingID: current.landingID, Source: current.source, Address: current.address, ExpectedIP: current.exitIP}}
	if got := preferAdmittedGroupPaths([]groupPathPlan{preferred, current}, previous); len(got) != 1 || got[0] != current {
		t.Fatal("a newly available address must not prematurely withdraw the already admitted path")
	}
}

func TestLandingGroupCutoverGuardScopesToAffectedRoute(t *testing.T) {
	grant := glivela.RouteGrant{ID: "route", EgressID: "fixed-landing"}
	binding := glivela.LandingGroupBinding{PrimaryGroupID: "landing-group-example"}
	s := Store{socketCutovers: map[string]SocketCutover{"cutover": {TargetNodeID: "other-landing"}}}
	if s.landingGroupCutoverInProgress(grant, binding) {
		t.Fatal("an unrelated socket cutover must not prevent a group switch")
	}
	s.socketCutovers["cutover"] = SocketCutover{TargetNodeID: grant.EgressID}
	if !s.landingGroupCutoverInProgress(grant, binding) {
		t.Fatal("the old landing is still in a socket cutover")
	}
	s.socketCutovers["cutover"] = SocketCutover{TargetNodeID: "relay", Consumers: []SocketCutoverConsumer{{GrantID: grant.ID}}}
	if !s.landingGroupCutoverInProgress(grant, binding) {
		t.Fatal("the old pooled route is still a socket cutover consumer")
	}
}

func TestRetireFixedLandingSourcesRemovesOnlyTheMatchingEnrollment(t *testing.T) {
	grant := glivela.RouteGrant{ID: "route", EntryID: "entry", EgressID: "landing"}
	entryCert := glivela.Identity("entry")
	oldSource, otherSource := "100.64.0.2", "100.64.0.3"
	target := Node{ID: grant.EgressID, RouteEntries: map[string]RouteEntry{
		grant.EntryID: {CertificateID: entryCert, Address: oldSource},
		"other-entry": {CertificateID: glivela.Identity("other"), Address: otherSource},
	}}
	entry := Node{ID: grant.EntryID, CertificateID: entryCert, Desired: Desired{
		Entry:        &glivela.XrayPlan{Grants: []glivela.RouteGrant{grant}, Peers: []glivela.RoutePeer{{EgressID: target.ID}}},
		EntryNetwork: &EntryNetwork{Source: &landing.PeerIdentity{Address: oldSource}},
	}}
	plan := landing.Plan{Sources: []landing.Source{{Address: oldSource}, {Address: otherSource}}}
	m := glivela.ImportMaterial{LandingGroupBindings: map[string]glivela.LandingGroupBinding{grant.ID: {
		PrimaryGroupID: "landing-group-example", Active: true, FixedTransportRetired: true,
	}}}
	entries, err := retireFixedLandingSources(&plan, target, map[string]Node{entryCert: entry}, m)
	if err != nil || len(entries) != 1 || entries["other-entry"].Address != otherSource ||
		len(plan.Sources) != 1 || plan.Sources[0].Address != otherSource || len(target.RouteEntries) != 2 {
		t.Fatalf("expected only the fixed source and enrollment to be removed: %v, %v, %v", err, entries, plan.Sources)
	}
}
