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
	paths4 := groupedPathPlans(byID, material, grant, group.ID, "", true, now, suspended, nil)
	if len(paths4) != 2 || paths4[0].landingID != primary.ID || paths4[1].landingID != backup.ID {
		t.Fatal("IPv4 paths must retain primary and backup order")
	}
	paths6 := groupedPathPlans(byID, material, grant, group.ID, "", false, now, suspended, nil)
	if len(paths6) != 1 || paths6[0].landingID != ipv6.ID {
		t.Fatal("IPv6 branch admitted a mismatched exit family")
	}
	pinned := groupedPathPlans(byID, material, grant, group.ID, "1.1.1.1", true, now, suspended, nil)
	if len(pinned) != 1 || pinned[0].landingID != backup.ID {
		t.Fatal("explicit public exit was not preserved")
	}
	remaining := groupedPathPlans(byID, material, grant, group.ID, "", true, now, func(id string) bool { return id == primary.ID }, nil)
	if len(remaining) != 1 || remaining[0].landingID != backup.ID {
		t.Fatal("suspended landing remained eligible")
	}
	primary.CertificateID = glivela.Identity("different")
	byID[primary.ID] = primary
	remaining = groupedPathPlans(byID, material, grant, group.ID, "", true, now, suspended, nil)
	if len(remaining) != 1 || remaining[0].landingID != backup.ID {
		t.Fatal("a changed certificate inherited the old member authorization")
	}
}
