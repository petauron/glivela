//go:build linux

package landing

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
)

func TestOfficialCoreLandingGroupDispatch(t *testing.T) {
	core := requireRelayPoolNamespace(t)
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()

	const (
		primaryIP = "203.0.113.51"
		backupIP  = "203.0.113.52"
		witness   = "198.51.100.34:8444"
		socks     = "127.0.0.1:19180"
		grantID   = "group-route"
		inbound   = "entry-example"
		nativeID  = "00000000-0000-4000-8000-000000000001"
		routeID   = "00000000-0000-4000-8000-000000000002"
		key       = "MDEyMzQ1Njc4OWFiY2RlZg==:YWJjZGVmZ2hpamtsbW5vcA=="
	)
	setupRelayPoolLoopback(t, ctx, []string{primaryIP + "/32", backupIP + "/32", relayPoolDocTargetCIDR}, nil)
	witnessTraffic := startSourceEchoTCPServer(t, witness)

	native := glivela.Credential{ID: "base", AccountID: "account", Kind: glivela.NativeCredential, User: "native-user", Identity: glivela.Identity(nativeID), EntryID: inbound, Enabled: true}
	route := glivela.Credential{ID: "routed", AccountID: "account", Kind: glivela.RouteCredential, User: glivela.RouteUser(grantID), Identity: glivela.Identity(routeID), EntryID: inbound, EgressID: "landing-example", Enabled: true}
	plan := glivela.XrayPlan{
		Revision: 7,
		RealityEndpoints: []glivela.RealityEndpoint{{
			ID: "endpoint", EntryID: inbound, InboundTag: inbound, ListenAddress: "100.64.0.2", ListenPort: glivela.RealityBackendPort,
			AdvertiseHost: "entry.example.com", AdvertisePort: 443, Target: "www.example.com:443", ServerNames: []string{"www.example.com"},
			PrivateKey: "private", PublicKey: "public", ShortIDs: []string{"0123456789abcdef"}, Fingerprint: "chrome",
		}},
		Credentials: []glivela.CredentialMaterial{{Credential: native, ProtocolID: nativeID}, {Credential: route, ProtocolID: routeID}},
		Grants:      []glivela.RouteGrant{{ID: grantID, AccountID: "account", EntryID: inbound, EgressID: route.EgressID, InboundTag: inbound, Base: native, Route: route, Mode: glivela.FixedMode, Enabled: true, DesiredRev: 1}},
		LandingRoutes: []glivela.EntryLandingRoute{{GrantID: grantID, Active: true,
			Primary: glivela.EntryLandingLeg{GroupID: "landing-group-example", Candidates: []glivela.EntryLandingPath{
				{LandingID: "primary", Address: "9.9.9.9", Source: "8.8.8.8", ExpectedIP: "9.9.9.9", Key: key},
				{LandingID: "backup", Address: "1.1.1.1", Source: "8.8.8.8", ExpectedIP: "1.1.1.1", Key: key},
			}},
		}},
	}
	data, err := glivela.RenderXrayConfiguration(plan)
	if err != nil {
		t.Fatal(err)
	}
	var config map[string]any
	if err := json.Unmarshal(data, &config); err != nil {
		t.Fatal(err)
	}

	// Keep the actual rendered user rules, balancer, API and accounting.
	// The namespace uses a plain VLESS listener and a local source witness
	// in place of the REALITY and EIH transports covered by separate cases.
	const port = 19182
	inbounds := config["inbounds"].([]any)
	inbounds[1] = map[string]any{
		"protocol": "vless", "listen": "127.0.0.1", "port": port, "tag": inbound,
		"settings": map[string]any{"decryption": "none", "clients": []any{map[string]any{"id": routeID, "email": route.User}}},
	}
	outbounds := config["outbounds"].([]any)
	primary := glivela.LandingGroupPathTag(grantID, false, 0)
	backup := glivela.LandingGroupPathTag(grantID, false, 1)
	for i, raw := range outbounds {
		tag := raw.(map[string]any)["tag"]
		var source string
		switch tag {
		case primary:
			source = primaryIP
		case backup:
			source = backupIP
		default:
			continue
		}
		outbounds[i] = map[string]any{"tag": tag, "protocol": "freedom", "sendThrough": source,
			"settings": map[string]any{"finalRules": []any{
				map[string]any{"action": "allow", "ip": []string{relayPoolDocTargetCIDR}},
				map[string]any{"action": "block", "ip": []string{"0.0.0.0/0", "::/0"}},
			}},
		}
	}
	// Keep the generated Observatory configuration, but probe only a witness
	// inside the isolated namespace.
	_ = startControllableProbeServer(t, "198.51.100.34:18080")
	config["burstObservatory"].(map[string]any)["pingConfig"].(map[string]any)["destination"] = "http://198.51.100.34:18080/generate_204"
	api := fmt.Sprintf("127.0.0.1:%d", glivela.XrayAPIListenPort)
	dir := t.TempDir()
	startManagedXray(t, ctx, core, dir, "group-entry", []string{api, fmt.Sprintf("127.0.0.1:%d", port)}, config)
	startManagedXray(t, ctx, core, dir, "group-client", []string{socks}, map[string]any{
		"inbounds": []any{map[string]any{"listen": "127.0.0.1", "port": 19180, "protocol": "socks", "settings": map[string]any{"auth": "noauth"}}},
		"outbounds": []any{map[string]any{"protocol": "vless", "settings": map[string]any{"vnext": []any{map[string]any{
			"address": "127.0.0.1", "port": port, "users": []any{map[string]any{"id": routeID, "encryption": "none"}},
		}}}}},
	})
	assertBlocked := func() {
		t.Helper()
		before := witnessTraffic.total()
		if err := assertSOCKS5TCPEcho(socks, witness, primaryIP, 64); err == nil || witnessTraffic.total() != before {
			t.Fatal("unselected group reached the witness")
		}
	}
	assertBlocked()
	for _, selected := range []struct{ target, source string }{{primary, primaryIP}, {backup, backupIP}} {
		if err := OverrideBalancerTargets(ctx, api, map[string]string{glivela.LandingGroupBalancerTag(grantID, false, plan.Revision): selected.target}); err != nil {
			t.Fatal(err)
		}
		counter := "user>>>" + route.User + ">>>traffic>>>uplink"
		before := queryCoreStats(t, ctx, core, api)[counter]
		if err := assertSOCKS5TCPEcho(socks, witness, selected.source, relayPoolTestPayloadBytes); err != nil {
			t.Fatalf("route did not dispatch through %s: %v", selected.target, err)
		}
		after := queryCoreStats(t, ctx, core, api)[counter]
		if want := int64(relayPoolTestPayloadBytes + 4); after-before != want {
			t.Fatalf("user uplink after %s = %d, want %d counted once", selected.target, after-before, want)
		}
	}
	if err := OverrideBalancerTargets(ctx, api, map[string]string{glivela.LandingGroupBalancerTag(grantID, false, plan.Revision): "blocked"}); err != nil {
		t.Fatal(err)
	}
	assertBlocked()
}
