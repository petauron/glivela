package glivela

import (
	"encoding/json"
	"testing"
)

func TestLandingGroupXrayRouteKeepsFixedPathUntilActivation(t *testing.T) {
	baseID := "00000000-0000-4000-8000-000000000001"
	routeID := "00000000-0000-4000-8000-000000000002"
	base := Credential{ID: "native", AccountID: "account", Kind: NativeCredential, User: "native-user", Identity: Identity(baseID), EntryID: "entry", Enabled: true}
	routed := Credential{ID: "credential", AccountID: "account", Kind: RouteCredential, User: RouteUser("test-route"), Identity: Identity(routeID), EntryID: "entry", EgressID: "old-exit", Enabled: true}
	grant := RouteGrant{ID: "test-route", AccountID: "account", EntryID: "entry", EgressID: "old-exit", InboundTag: "entry-in", Base: base, Route: routed, Mode: FixedMode, Enabled: true, DesiredRev: 1}
	group := EntryLandingRoute{GrantID: grant.ID, Primary: EntryLandingLeg{GroupID: "landing-group-example", Candidates: []EntryLandingPath{
		{LandingID: "primary", Address: "9.9.9.9", Source: "8.8.8.8", Key: testSS2022Key16(1) + ":" + testSS2022Key16(2), ExpectedIP: "9.9.9.9"},
		{LandingID: "backup", Address: "1.1.1.1", Source: "8.8.8.8", Key: testSS2022Key16(3) + ":" + testSS2022Key16(4), ExpectedIP: "1.1.1.1"},
	}}}
	plan := XrayPlan{
		Revision:         1,
		RealityEndpoints: []RealityEndpoint{{ID: "endpoint", EntryID: "entry", InboundTag: "entry-in", ListenAddress: "100.64.0.2", ListenPort: RealityBackendPort, AdvertiseHost: "entry.example.com", AdvertisePort: 443, Target: "www.example.com:443", ServerNames: []string{"www.example.com"}, PrivateKey: "private", PublicKey: "public", ShortIDs: []string{"0123456789abcdef"}, Fingerprint: "chrome"}},
		Credentials:      []CredentialMaterial{{Credential: base, ProtocolID: baseID}, {Credential: routed, ProtocolID: routeID}},
		Grants:           []RouteGrant{grant}, Peers: []RoutePeer{{EgressID: "old-exit", Address: "100.64.0.10", Port: 1080}},
		LandingRoutes: []EntryLandingRoute{group},
	}
	type configuration struct {
		Routing struct {
			Rules     []map[string]any `json:"rules"`
			Balancers []map[string]any `json:"balancers"`
		} `json:"routing"`
	}
	render := func(t *testing.T, plan XrayPlan) configuration {
		t.Helper()
		raw, err := RenderXrayConfiguration(plan)
		if err != nil {
			t.Fatal(err)
		}
		var cfg configuration
		if err := json.Unmarshal(raw, &cfg); err != nil {
			t.Fatal(err)
		}
		return cfg
	}
	publicTCP := func(cfg configuration) map[string]any {
		for _, rule := range cfg.Routing.Rules {
			tags, ok := rule["inboundTag"].([]any)
			if ok && len(tags) == 1 && tags[0] == grant.InboundTag && rule["network"] == "tcp" {
				return rule
			}
		}
		return nil
	}

	t.Run("prepare", func(t *testing.T) {
		cfg := render(t, plan)
		if publicTCP(cfg)["outboundTag"] != routeOutboundTag(grant.ID) || len(cfg.Routing.Balancers) != 2 {
			t.Fatal("preparation changed the public route or omitted group probes")
		}
	})
	t.Run("active", func(t *testing.T) {
		plan := plan
		plan.Peers = nil
		group := group
		group.Active = true
		plan.LandingRoutes = []EntryLandingRoute{group}
		cfg := render(t, plan)
		primary := LandingGroupPathTag(grant.ID, false, 0)
		backup := LandingGroupPathTag(grant.ID, false, 1)
		if publicTCP(cfg)["balancerTag"] != "bal-"+primary || len(cfg.Routing.Balancers) != 2 {
			t.Fatal("user traffic must prefer the first landing")
		}
		for _, bal := range cfg.Routing.Balancers {
			switch bal["tag"] {
			case "bal-" + primary:
				if bal["fallbackTag"] != "landing-group-hop-"+backup {
					t.Fatal("primary does not fall back to the backup routing rule")
				}
			case "bal-" + backup:
				if bal["fallbackTag"] != "blocked" {
					t.Fatal("backup must block traffic if no landing passes probes")
				}
			default:
				t.Fatal("unexpected balancer")
			}
		}
		group.Primary.Candidates = nil
		plan.LandingRoutes = []EntryLandingRoute{group}
		if cfg := render(t, plan); publicTCP(cfg)["outboundTag"] != "blocked" {
			t.Fatal("empty active group did not block the routed credential")
		}
	})
	t.Run("invalid certificate-independent target", func(t *testing.T) {
		bad := LandingGroup{ID: "landing-group-example", Name: "Example", Revision: 1, Members: []LandingGroupMember{
			{NodeID: "first", CertificateID: Identity("same")},
			{NodeID: "second", CertificateID: Identity("same")},
		}}
		if bad.Validate() == nil {
			t.Fatal("one physical identity must not occupy two member positions")
		}
	})
}
