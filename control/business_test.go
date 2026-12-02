package control

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
)

func dataImportFixture(t *testing.T) glivela.ImportMaterial {
	t.Helper()
	secret := "11111111-1111-4111-8111-111111111111"
	account := glivela.Account{ID: "account-example", DisplayName: "Example", Plan: glivela.AccountPlan{Enabled: true}, DesiredRevision: 7, AppliedRevision: 6}
	credential := glivela.Credential{ID: "credential-example", AccountID: account.ID, Kind: glivela.NativeCredential, User: "example", Identity: glivela.Identity(secret), EntryID: "entry-example", Enabled: true}
	plan, err := glivela.PlanImport([]glivela.ImportAccount{{Account: account, SubscriptionTokenFingerprint: glivela.SubscriptionTokenFingerprint("example-token"), Credentials: []glivela.Credential{credential}, Usage: []glivela.UsageMember{{CredentialID: credential.ID, Baseline: 1000, Observed: 5000, Active: true}}}})
	if err != nil {
		t.Fatal(err)
	}
	m := glivela.ImportMaterial{Plan: plan, SubscriptionTokens: map[string]string{account.ID: "example-token"}, ProtocolSecrets: map[string]string{credential.ID: secret},
		ResetSchedules:  map[string]glivela.ImportResetSchedule{account.ID: {NextResetAt: "2026-11-03T00:00:00Z"}},
		TrafficCounters: map[string]glivela.ImportTrafficCounters{credential.ID: {UploadBytes: 2000, DownloadBytes: 3000, RawUploadBytes: 4000, RawDownloadBytes: 6000}},
	}
	m.Endpoints = []glivela.ImportEndpoint{{Reality: glivela.RealityEndpoint{ID: "endpoint-example", EntryID: "entry-example", InboundTag: "inbound-example", ListenAddress: "100.64.0.2", ListenPort: 10443, AdvertiseHost: "entry.example.test", AdvertisePort: 443, Target: "www.example.com:443", ServerNames: []string{"www.example.com"}, PrivateKey: "synthetic-private-key", PublicKey: "synthetic-public-key", ShortIDs: []string{"abcd"}, Fingerprint: "chrome"}, ServiceID: "service-example", TargetIP: "203.0.113.20", VLESSEnabled: true, DesiredRevision: 3, AppliedRevision: 2, PreviousStatus: "failed", CreatedAt: "2026-10-19T00:00:00Z", UpdatedAt: "2026-10-19T02:03:04Z", SourcePeerJSON: json.RawMessage(`{}`)}}
	m.References = glivela.ImportReferences{Nodes: map[string]glivela.ImportNode{"node-entry-example": {Name: "Example", PreviousStatus: "active"}}, Applications: map[string]glivela.ImportApplication{"entry-example": {Name: "Example proxy", NodeID: "node-entry-example", Runtime: "docker", PreviousStatus: "running"}}, Services: map[string]glivela.ImportService{"service-example": {ApplicationID: "entry-example", Name: "entry", Protocol: "tcp", ContainerPort: 10443, HostPort: 443}}, Publications: map[string]glivela.ImportPublication{}}
	m.SourceSHA256 = glivela.Identity("synthetic-source")
	m.RetainedSource, err = json.Marshal(map[string]any{"version": 1, "sourceSchema": 113, "snapshotId": "snapshot-example", "sourceSha256": m.SourceSHA256, "history": []string{"synthetic-event"}})
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func ownershipFixture(m glivela.ImportMaterial) glivela.BusinessOwnership {
	return glivela.BusinessOwnership{SourceSHA256: m.SourceSHA256, CaptureSHA256: glivela.Identity("capture-example"), PreviousWriterID: strings.Repeat("a", 64), StoppedAt: "2026-10-19T02:00:00Z", CapturedAt: "2026-10-19T02:01:00Z"}
}

func quotaReceipt(d Desired, started, sampled time.Time, bytes int64) *Observation {
	counters := map[string]TrafficCounter{}
	for _, c := range d.Entry.Credentials {
		counters[c.Credential.ID] = TrafficCounter{}
	}
	counters[d.Entry.Credentials[0].Credential.ID] = TrafficCounter{Upload: bytes}
	return &Observation{AppliedReceipt: glivela.AppliedReceipt{Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, RuntimeReady: true}, Traffic: &EntryTraffic{StartedAt: started.Format(time.RFC3339Nano), SampledAt: sampled, Counters: counters}}
}

func ownedBusinessStore(t *testing.T) (*Store, string, glivela.ImportMaterial) {
	t.Helper()
	s := store(t)
	dir := filepath.Dir(s.path)
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	m := dataImportFixture(t)
	m.ServerTransportVersion = glivela.CurrentServerTransportVersion
	ownership := ownershipFixture(m)
	m.Ownership = &ownership
	storage := bytes.Repeat([]byte{22}, 32)
	intentRaw, err := json.Marshal(businessAdoptionIntent{
		Version:       1,
		SnapshotID:    "snapshot-example",
		SourceSHA256:  ownership.SourceSHA256,
		CaptureSHA256: ownership.CaptureSHA256,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := writeNewBusinessFile(dir, "business.adoption.json", intentRaw); err != nil {
		t.Fatal(err)
	}
	if err := createBusinessSQLite(dir, storage, "snapshot-example", m); err != nil {
		t.Fatal(err)
	}
	keyPath := filepath.Join(dir, "business.key")
	if err := os.WriteFile(keyPath, storage, 0600); err != nil {
		t.Fatal(err)
	}
	return s, keyPath, m
}

func TestControllerLoadsOwnedBusinessWithoutLeakingSecrets(t *testing.T) {
	s, key, m := ownedBusinessStore(t)
	dir := filepath.Dir(s.path)
	unlock, err := LockDirectory(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.LoadBusiness(key); err != nil {
		t.Fatal(err)
	}
	view := s.Business()
	if view.State != "owned" || view.SnapshotID != "snapshot-example" || len(view.Accounts) != 1 || len(view.Endpoints) != 1 || len(view.Nodes) != 1 {
		t.Fatalf("incorrect owned inventory: %+v", view)
	}
	account := view.Accounts[0]
	if account.Account != m.Plan.Accounts[0].Account || account.Schedule != m.ResetSchedules[account.Account.ID] || !reflect.DeepEqual(account.Usage, m.Plan.Accounts[0].Usage) || !reflect.DeepEqual(account.Traffic, m.TrafficCounters) {
		t.Fatal("loaded inventory changed original account or ledger")
	}
	endpoint := view.Endpoints[0]
	if endpoint.ID != m.Endpoints[0].Reality.ID || endpoint.EntryID != m.Endpoints[0].Reality.EntryID || endpoint.ServiceID != m.Endpoints[0].ServiceID || endpoint.NodeID != m.References.Applications[endpoint.EntryID].NodeID {
		t.Fatal("endpoint binding changed")
	}
	raw, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"example-token", m.ProtocolSecrets["credential-example"], "synthetic-private-key", "synthetic-event", "subscriptionTokens", "retainedSource", "privateKey"} {
		if bytes.Contains(raw, []byte(secret)) {
			t.Fatal("private business material in management response")
		}
	}
	beforeJSON, marshalErr := json.Marshal(s.business.material)
	if marshalErr != nil {
		t.Fatal(marshalErr)
	}
	view.Accounts[0].Account.DisplayName = "changed"
	view.Accounts[0].Usage[0].Observed++
	view.Accounts[0].Traffic["credential-example"] = glivela.ImportTrafficCounters{}
	view.Nodes[0].Name = "changed"
	view.Endpoints[0].Name = "changed"
	if reflect.DeepEqual(view, s.Business()) {
		t.Fatal("inventory view aliases controller business state")
	}
	observedJSON, marshalErr := json.Marshal(s.business.material)
	if marshalErr != nil {
		t.Fatal(marshalErr)
	}
	if !bytes.Equal(observedJSON, beforeJSON) {
		t.Fatal("view mutation changed private state")
	}
	if s.LoadBusiness(key) == nil {
		t.Fatal("business state reloaded over live controller")
	}
	beforeRestart := s.Business()
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	unlock()
	reopened, err := OpenStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if err := reopened.LoadBusiness(key); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(reopened.Business(), beforeRestart) {
		t.Fatal("business identity changed across restart")
	}
}

func TestControllerBusinessLoadingFailsClosed(t *testing.T) {
	for _, fault := range []string{"missing-key", "wrong-key", "short-key", "public-key", "symlink-key", "relative-key", "corrupt-database", "missing-database"} {
		t.Run(fault, func(t *testing.T) {
			s, key, _ := ownedBusinessStore(t)
			switch fault {
			case "missing-key":
				key = ""
			case "wrong-key":
				if err := os.WriteFile(key, bytes.Repeat([]byte{23}, 32), 0600); err != nil {
					t.Fatal(err)
				}
			case "short-key":
				if err := os.WriteFile(key, []byte("short"), 0600); err != nil {
					t.Fatal(err)
				}
			case "public-key":
				if err := os.Chmod(key, 0644); err != nil {
					t.Fatal(err)
				}
			case "symlink-key":
				link := key + ".link"
				if err := os.Symlink(key, link); err != nil {
					t.Fatal(err)
				}
				key = link
			case "relative-key":
				key = "business.key"
			case "corrupt-database":
				if err := os.WriteFile(filepath.Join(filepath.Dir(s.path), businessSQLiteFile), []byte("{}"), 0600); err != nil {
					t.Fatal(err)
				}
			case "missing-database":
				if err := os.Remove(filepath.Join(filepath.Dir(s.path), businessSQLiteFile)); err != nil {
					t.Fatal(err)
				}
			}
			if s.LoadBusiness(key) == nil || s.business != nil || s.Business().State != "empty" {
				t.Fatal("failed load exposed partial business state")
			}
		})
	}
	s := store(t)
	if err := s.LoadBusiness(""); err != nil || s.Business().State != "empty" {
		t.Fatal("new controller without business database refused", err)
	}
}

func TestBusinessAPIPreserves64BitValuesForBrowserClients(t *testing.T) {
	const large int64 = 9007199254740993
	a := BusinessAccount{Account: glivela.Account{ID: "account-example", Plan: glivela.AccountPlan{TotalBytes: large, ExpiryTime: large}, DesiredRevision: uint64(large), AppliedRevision: uint64(large)},
		Usage:   []glivela.UsageMember{{CredentialID: "credential-example", Baseline: large, Observed: large}},
		Traffic: map[string]glivela.ImportTrafficCounters{"credential-example": {UploadBytes: large, DownloadBytes: large, RawUploadBytes: large, RawDownloadBytes: large}}}
	raw, err := json.Marshal(a)
	if err != nil {
		t.Fatal(err)
	}
	var view struct {
		Account struct {
			Plan            map[string]any
			DesiredRevision string
			AppliedRevision string
		}
		Usage []struct {
			Baseline string
			Observed string
		}
		Traffic map[string]struct {
			UploadBytes      string
			DownloadBytes    string
			RawUploadBytes   string
			RawDownloadBytes string
		}
	}
	if json.Unmarshal(raw, &view) != nil {
		t.Fatal("counter API did not use exact decimal strings")
	}
	const want = "9007199254740993"
	traffic := view.Traffic["credential-example"]
	if view.Account.Plan["totalBytes"] != want || view.Account.Plan["expiryTime"] != want || view.Account.DesiredRevision != want || view.Account.AppliedRevision != want || len(view.Usage) != 1 || view.Usage[0].Baseline != want || view.Usage[0].Observed != want || traffic.UploadBytes != want || traffic.DownloadBytes != want || traffic.RawUploadBytes != want || traffic.RawDownloadBytes != want {
		t.Fatal("64-bit API value rounded or omitted")
	}
}

func TestBusinessInventoryExposesSortedAuthorizedEntryIDsWithoutCredentials(t *testing.T) {
	s := store(t)
	s.business = &businessState{
		material: glivela.ImportMaterial{
			Ownership: &glivela.BusinessOwnership{},
			Endpoints: []glivela.ImportEndpoint{
				{Reality: glivela.RealityEndpoint{ID: "ep-b", EntryID: "entry-b"}},
				{Reality: glivela.RealityEndpoint{ID: "ep-a", EntryID: "entry-a"}},
				{Reality: glivela.RealityEndpoint{ID: "ep-retired", EntryID: "entry-retired"}, Retired: true},
			},
			Plan: glivela.ImportPlan{
				Accounts: []glivela.ImportAccount{
					{
						Account: glivela.Account{ID: "acct-1", DisplayName: "Demo"},
						Credentials: []glivela.Credential{
							{ID: "cred-b1", Kind: glivela.NativeCredential, EntryID: "entry-b", Identity: "secret-should-not-leak"},
							{ID: "cred-a", Kind: glivela.NativeCredential, EntryID: "entry-a", Identity: "secret-a"},
							{ID: "cred-b2", Kind: glivela.NativeCredential, EntryID: "entry-b", Identity: "secret-b2"},
							{ID: "cred-retired", Kind: glivela.NativeCredential, EntryID: "entry-retired", Identity: "secret-ret"},
							{ID: "cred-unregistered", Kind: glivela.NativeCredential, EntryID: "entry-missing", Identity: "secret-miss"},
							{ID: "cred-route", Kind: glivela.RouteCredential, EntryID: "entry-route-only", Identity: "secret-route"},
						},
					},
					{
						Account: glivela.Account{ID: "acct-empty", DisplayName: "Empty"},
					},
				},
			},
		},
	}

	inv := s.Business()
	if len(inv.Accounts) != 2 {
		t.Fatalf("expected 2 accounts, got %d", len(inv.Accounts))
	}
	got := inv.Accounts[0].EntryIDs
	if len(got) != 2 || got[0] != "entry-a" || got[1] != "entry-b" {
		t.Fatalf("expected sorted deduplicated active native entryIds [entry-a entry-b], got %v", got)
	}
	if inv.Accounts[1].EntryIDs == nil || len(inv.Accounts[1].EntryIDs) != 0 {
		t.Fatalf("expected non-nil empty entryIds slice for empty account, got %#v", inv.Accounts[1].EntryIDs)
	}
	encoded, err := json.Marshal(inv)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "secret-") {
		t.Fatal("credential secret leaked into BusinessInventory JSON")
	}
	var decoded struct {
		Accounts []struct {
			EntryIDs []string `json:"entryIds"`
		} `json:"accounts"`
	}
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.Accounts) != 2 || !reflect.DeepEqual(decoded.Accounts[0].EntryIDs, []string{"entry-a", "entry-b"}) {
		t.Fatalf("MarshalJSON did not preserve accounts[0].entryIds, got %#v", decoded.Accounts)
	}
	if decoded.Accounts[1].EntryIDs == nil || len(decoded.Accounts[1].EntryIDs) != 0 {
		t.Fatalf("MarshalJSON did not serialize empty accounts[1].entryIds as [], got %#v", decoded.Accounts[1].EntryIDs)
	}
}

func TestBusinessInventoryProjectsVerifiedRouteTrafficSampleWithoutCredentials(t *testing.T) {
	d := routedEntryArtifact(t)
	base := d.Entry.Credentials[0]
	routeCred := d.Entry.Credentials[1]
	grant := d.Entry.Grants[0]
	endpoint := d.Entry.RealityEndpoints[0]

	const largeUp int64 = 9007199254740993
	const largeDown int64 = 9007199254740995
	now := time.Now().UTC()
	startedAt := now.Add(-10 * time.Minute)
	sampledAt := now.Add(-5 * time.Second)
	entryCert := glivela.Identity("entry-cert-traffic-example")

	makeStore := func(mutate func(*Store, *Node, *glivela.RouteGrant)) *Store {
		s := store(t)
		node := Node{
			ID:            grant.EntryID,
			CertificateID: entryCert,
			Desired:       d.clone(),
			ReportedAt:    now.Add(-2 * time.Second),
			Receipt: &Observation{
				AppliedReceipt: glivela.AppliedReceipt{
					Revision:     d.Revision,
					ConfigSHA256: d.ConfigSHA256,
					RuntimeReady: true,
				},
				Traffic: &EntryTraffic{
					StartedAt: startedAt.Format(time.RFC3339Nano),
					SampledAt: sampledAt,
					Counters: map[string]TrafficCounter{
						base.Credential.ID:      {Upload: 11, Download: 22},
						routeCred.Credential.ID: {Upload: largeUp, Download: largeDown},
					},
				},
			},
		}
		g := grant
		s.business = &businessState{
			material: glivela.ImportMaterial{
				Ownership: &glivela.BusinessOwnership{},
				Endpoints: []glivela.ImportEndpoint{{Reality: endpoint, QuotaAppliedEnabled: true}},
				ProtocolSecrets: map[string]string{
					base.Credential.ID:      base.ProtocolID,
					routeCred.Credential.ID: routeCred.ProtocolID,
				},
				Plan: glivela.ImportPlan{
					Accounts: []glivela.ImportAccount{{
						Account:     glivela.Account{ID: grant.AccountID, DisplayName: "Demo", Plan: glivela.AccountPlan{Enabled: true}},
						Credentials: []glivela.Credential{base.Credential, routeCred.Credential},
						Grants:      []glivela.RouteGrant{g},
						Usage: []glivela.UsageMember{
							{CredentialID: base.Credential.ID, Active: true},
							{CredentialID: routeCred.Credential.ID, Active: true},
						},
					}},
				},
			},
		}
		if mutate != nil {
			mutate(s, &node, &g)
			s.business.material.Plan.Accounts[0].Grants[0] = g
		}
		s.nodes[entryCert] = node
		return s
	}

	// Happy path: fresh, config-verified sample projected with exact 64-bit decimal strings and zero credential leaks
	inv := makeStore(nil).Business()
	if len(inv.Routes) != 1 || inv.Routes[0].TrafficSample == nil {
		t.Fatalf("expected verified route traffic sample, got %#v", inv.Routes)
	}
	got := inv.Routes[0].TrafficSample
	if got.UploadBytes != largeUp || got.DownloadBytes != largeDown || got.Revision != d.Revision || got.StartedAt != startedAt.Format(time.RFC3339Nano) || !got.SampledAt.Equal(sampledAt) {
		t.Fatalf("unexpected route traffic sample: %#v", got)
	}
	routeJSON, err := json.Marshal(inv.Routes[0])
	if err != nil {
		t.Fatal(err)
	}
	text := string(routeJSON)
	for _, want := range []string{`"uploadBytes":"9007199254740993"`, `"downloadBytes":"9007199254740995"`, `"revision":"1"`} {
		if !strings.Contains(text, want) {
			t.Fatalf("expected %s in route JSON: %s", want, text)
		}
	}
	for _, forbidden := range []string{routeCred.Credential.ID, base.Credential.ID, routeCred.ProtocolID, base.ProtocolID, routeCred.Credential.Identity, base.Credential.Identity} {
		if strings.Contains(text, forbidden) {
			t.Fatalf("credential identifier or secret %q leaked into BusinessRoute JSON: %s", forbidden, text)
		}
	}

	// Fail-closed cases: stale sample, future sample, stale runtime, mismatched config digest, missing traffic, disabled route
	cases := []struct {
		name   string
		mutate func(*Store, *Node, *glivela.RouteGrant)
	}{
		{"stale-sample", func(_ *Store, n *Node, _ *glivela.RouteGrant) {
			n.Receipt.Traffic.SampledAt = now.Add(-2 * time.Minute)
		}},
		{"future-sample", func(_ *Store, n *Node, _ *glivela.RouteGrant) { n.Receipt.Traffic.SampledAt = now.Add(2 * time.Minute) }},
		{"stale-runtime", func(_ *Store, n *Node, _ *glivela.RouteGrant) { n.ReportedAt = now.Add(-2 * time.Minute) }},
		{"wrong-config-digest", func(_ *Store, n *Node, _ *glivela.RouteGrant) {
			n.Receipt.AppliedReceipt.ConfigSHA256 = glivela.Identity("other")
		}},
		{"missing-traffic", func(_ *Store, n *Node, _ *glivela.RouteGrant) { n.Receipt.Traffic = nil }},
		{"disabled-route", func(_ *Store, _ *Node, g *glivela.RouteGrant) { g.Enabled = false }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			view := makeStore(tc.mutate).Business()
			if len(view.Routes) != 1 || view.Routes[0].TrafficSample != nil {
				t.Fatalf("case %s expected nil trafficSample, got %#v", tc.name, view.Routes)
			}
		})
	}
}

func TestBusinessInventoryProjectsRouteCumulativeTrafficAndTransportKindWithoutCredentials(t *testing.T) {
	d := routedEntryArtifact(t)
	base := d.Entry.Credentials[0]
	routeCred := d.Entry.Credentials[1]
	grant := d.Entry.Grants[0]
	endpoint := d.Entry.RealityEndpoints[0]
	entryCert := glivela.Identity("entry-cert-cumulative-example")
	observedAt := "2026-12-01T15:30:00Z"

	const largeUp int64 = 9007199254740993
	const largeDown int64 = 9007199254740995

	makeStore := func(counter glivela.ImportTrafficCounters) *Store {
		s := store(t)
		s.nodes[entryCert] = Node{
			ID:            grant.EntryID,
			CertificateID: entryCert,
			Desired:       d.clone(),
			ReportedAt:    time.Now().UTC(),
		}
		s.business = &businessState{
			material: glivela.ImportMaterial{
				Ownership: &glivela.BusinessOwnership{},
				Endpoints: []glivela.ImportEndpoint{{Reality: endpoint, QuotaAppliedEnabled: true}},
				TrafficCounters: map[string]glivela.ImportTrafficCounters{
					routeCred.Credential.ID: counter,
				},
				Plan: glivela.ImportPlan{
					Accounts: []glivela.ImportAccount{{
						Account:     glivela.Account{ID: grant.AccountID, DisplayName: "Demo", Plan: glivela.AccountPlan{Enabled: true}},
						Credentials: []glivela.Credential{base.Credential, routeCred.Credential},
						Grants:      []glivela.RouteGrant{grant},
					}},
				},
			},
		}
		return s
	}

	inv := makeStore(glivela.ImportTrafficCounters{
		UploadBytes:   largeUp,
		DownloadBytes: largeDown,
		ObservedAt:    observedAt,
	}).Business()
	if len(inv.Routes) != 1 || inv.Routes[0].CumulativeTraffic == nil {
		t.Fatalf("expected cumulative traffic projection, got %#v", inv.Routes)
	}
	got := inv.Routes[0]
	if got.TransportKind != "socks" {
		t.Fatalf("expected transportKind socks for retained SOCKS peer, got %q", got.TransportKind)
	}
	if got.CumulativeTraffic.UploadBytes != largeUp || got.CumulativeTraffic.DownloadBytes != largeDown || got.CumulativeTraffic.LastActiveAt != observedAt {
		t.Fatalf("unexpected cumulative traffic: %#v", got.CumulativeTraffic)
	}
	raw, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, want := range []string{`"transportKind":"socks"`, `"uploadBytes":"9007199254740993"`, `"downloadBytes":"9007199254740995"`, `"lastActiveAt":"2026-12-01T15:30:00Z"`} {
		if !strings.Contains(text, want) {
			t.Fatalf("expected %s in BusinessRoute JSON: %s", want, text)
		}
	}
	for _, forbidden := range []string{routeCred.Credential.ID, base.Credential.ID, routeCred.ProtocolID, base.ProtocolID} {
		if strings.Contains(text, forbidden) {
			t.Fatalf("credential identifier or secret %q leaked into BusinessRoute JSON: %s", forbidden, text)
		}
	}

	// Zeroed post-reset counters must not advertise a stale pre-reset LastActiveAt timestamp.
	resetInv := makeStore(glivela.ImportTrafficCounters{
		UploadBytes:   0,
		DownloadBytes: 0,
		ObservedAt:    observedAt,
	}).Business()
	if len(resetInv.Routes) != 1 || resetInv.Routes[0].CumulativeTraffic == nil {
		t.Fatalf("expected zero cumulative traffic projection, got %#v", resetInv.Routes)
	}
	if resetInv.Routes[0].CumulativeTraffic.LastActiveAt != "" {
		t.Fatalf("expected empty lastActiveAt when cycle bytes are zero, got %q", resetInv.Routes[0].CumulativeTraffic.LastActiveAt)
	}

	// Transport classification covers relay pools, partial/full landing groups, EIH, LAN, IPv6, public IPv4, plain SS2022, and SOCKS.
	cases := []struct {
		name    string
		grant   glivela.RouteGrant
		binding glivela.LandingGroupBinding
		peer    *glivela.RoutePeer
		want    string
	}{
		{"relay-pool", glivela.RouteGrant{RelayPoolID: "pool-1"}, glivela.LandingGroupBinding{}, nil, "relay-pool-eih"},
		{"primary-landing-group", glivela.RouteGrant{EgressID: "l-main"}, glivela.LandingGroupBinding{Active: true, PrimaryGroupID: "lg-primary"}, nil, "landing-group-eih"},
		{"ipv4-only-landing-group-preserves-primary-peer", glivela.RouteGrant{EgressID: "l-main", IPv4EgressID: "l-v4"}, glivela.LandingGroupBinding{Active: true, IPv4GroupID: "lg-v4"}, &glivela.RoutePeer{Transport: glivela.PrivateTransport{Protocol: "ss2022", PublicAddress: "2606:4700::1111"}}, "ipv6-ss2022"},
		{"nil-peer", glivela.RouteGrant{}, glivela.LandingGroupBinding{}, nil, ""},
		{"lan-ss2022", glivela.RouteGrant{}, glivela.LandingGroupBinding{}, &glivela.RoutePeer{Transport: glivela.PrivateTransport{Protocol: "ss2022", PrivateLink: &glivela.PrivateClientLink{Address: "10.0.0.2", Source: "10.0.0.1", Interface: "eth1"}}}, "lan-ss2022"},
		{"ss2022-eih", glivela.RouteGrant{}, glivela.LandingGroupBinding{}, &glivela.RoutePeer{Transport: glivela.PrivateTransport{Protocol: "ss2022", Key: "serverkey:userkey"}}, "ss2022-eih"},
		{"ipv6-ss2022", glivela.RouteGrant{}, glivela.LandingGroupBinding{}, &glivela.RoutePeer{Transport: glivela.PrivateTransport{Protocol: "ss2022", PublicAddress: "2606:4700::1111"}}, "ipv6-ss2022"},
		{"public-ss2022", glivela.RouteGrant{}, glivela.LandingGroupBinding{}, &glivela.RoutePeer{Transport: glivela.PrivateTransport{Protocol: "ss2022", PublicAddress: "1.1.1.1"}}, "public-ss2022"},
		{"plain-ss2022", glivela.RouteGrant{}, glivela.LandingGroupBinding{}, &glivela.RoutePeer{Transport: glivela.PrivateTransport{Protocol: "ss2022"}}, "ss2022"},
		{"socks", glivela.RouteGrant{}, glivela.LandingGroupBinding{}, &glivela.RoutePeer{}, "socks"},
	}
	for _, tc := range cases {
		if gotKind := routeTransportKind(tc.grant, tc.binding, tc.peer); gotKind != tc.want {
			t.Fatalf("case %s: routeTransportKind() = %q, want %q", tc.name, gotKind, tc.want)
		}
	}

	ipv4Cases := []struct {
		name    string
		grant   glivela.RouteGrant
		binding glivela.LandingGroupBinding
		peer    *glivela.RoutePeer
		want    string
	}{
		{"no-ipv4-split", glivela.RouteGrant{EgressID: "l-main"}, glivela.LandingGroupBinding{}, &glivela.RoutePeer{Transport: glivela.PrivateTransport{Protocol: "ss2022", PublicAddress: "1.1.1.1"}}, ""},
		{"ipv4-split-public-ss2022", glivela.RouteGrant{EgressID: "l-main", IPv4EgressID: "l-v4"}, glivela.LandingGroupBinding{Active: true, PrimaryGroupID: "lg-primary"}, &glivela.RoutePeer{Transport: glivela.PrivateTransport{Protocol: "ss2022", PublicAddress: "1.1.1.1"}}, "public-ss2022"},
		{"ipv4-split-landing-group", glivela.RouteGrant{EgressID: "l-main", IPv4EgressID: "l-v4"}, glivela.LandingGroupBinding{Active: true, IPv4GroupID: "lg-v4"}, nil, "landing-group-eih"},
		{"ipv4-split-lan-ss2022", glivela.RouteGrant{EgressID: "l-main", IPv4EgressID: "l-v4"}, glivela.LandingGroupBinding{}, &glivela.RoutePeer{Transport: glivela.PrivateTransport{Protocol: "ss2022", PrivateLink: &glivela.PrivateClientLink{Address: "10.0.0.2", Source: "10.0.0.1", Interface: "eth1"}}}, "lan-ss2022"},
	}
	for _, tc := range ipv4Cases {
		if gotKind := routeIPv4TransportKind(tc.grant, tc.binding, tc.peer); gotKind != tc.want {
			t.Fatalf("case %s: routeIPv4TransportKind() = %q, want %q", tc.name, gotKind, tc.want)
		}
	}
}
