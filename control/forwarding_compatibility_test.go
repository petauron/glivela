package control

import (
	"errors"
	"testing"

	glivela "github.com/petauron/glivela"
)

func TestOwnedForwardingRefusesRetiredRoutesButReadsHistory(t *testing.T) {
	material := glivela.ImportMaterial{
		ServerTransportVersion: glivela.CurrentServerTransportVersion,
		Plan: glivela.ImportPlan{Accounts: []glivela.ImportAccount{{
			Grants: []glivela.RouteGrant{{ID: "old-route", ClientChainID: "old-chain"}},
		}}},
		ClientChains:        []glivela.ClientChain{{ID: "old-chain"}},
		DeletedClientChains: map[string]bool{"old-chain": true},
		DeletedRoutes:       map[string]bool{"old-route": true},
		PooledRoutes:        map[string]glivela.PooledRoute{"pooled-route": {LegacyTransportID: "old-transport"}},
	}
	if err := validateSupportedForwarding(material, nil); err != nil {
		t.Fatalf("historic records prevented loading current forwarding: %v", err)
	}

	material.DeletedRoutes = nil
	if err := validateSupportedForwarding(material, nil); !errors.Is(err, errRetiredForwarding) {
		t.Fatalf("legacy grant returned %v", err)
	}

	material.Plan.Accounts = nil
	route := material.PooledRoutes["pooled-route"]
	route.RetiringLegacyTransport = true
	material.PooledRoutes["pooled-route"] = route
	if err := validateSupportedForwarding(material, nil); !errors.Is(err, errRetiredForwarding) {
		t.Fatalf("unfinished legacy cutover returned %v", err)
	}
}
