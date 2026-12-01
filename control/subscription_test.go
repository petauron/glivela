package control

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
	"gopkg.in/yaml.v3"
)

// A real encrypted handover and controller load, with synthetic runtime
// observations. This does not prove actual Docker or public inbound traffic.
func subscriptionFixture(t *testing.T, routed bool, decoyTarget ...string) (*Store, Desired, string, string) {
	t.Helper()
	return subscriptionFixtureWithLedger(t, routed, false, decoyTarget...)
}

func legacySubscriptionFixture(t *testing.T) (*Store, Desired, string, string) {
	t.Helper()
	return subscriptionFixtureWithLedger(t, false, true)
}

func subscriptionFixtureWithLedger(t *testing.T, routed, legacy bool, decoyTarget ...string) (*Store, Desired, string, string) {
	t.Helper()
	d := entryArtifact(t, "entry-example", 1)
	if routed {
		d = withRoutedEntry(t, d)
	}
	if len(decoyTarget) > 0 {
		plan := *d.clone().Entry
		plan.RealityEndpoints[0].Target = decoyTarget[0]
		plan.RealityEndpoints[0].ServerNames = []string{"example.com"}
		var err error
		d, err = NewEntryDesired(plan, *d.EntryNetwork)
		if err != nil {
			t.Fatal(err)
		}
	}
	m := dataImportFixture(t)
	m.Endpoints[0].Reality = d.Entry.RealityEndpoints[0]
	if len(decoyTarget) > 0 {
		address, port, err := net.SplitHostPort(decoyTarget[0])
		if err != nil || net.ParseIP(address) == nil || port != "443" {
			t.Fatal("decoy fixture must match the reviewed fixed-IP target on port 443")
		}
		m.Endpoints[0].TargetIP = address
	}
	m.Endpoints[0].QuotaAppliedEnabled = true
	m.Plan.Accounts[0].Credentials = nil
	m.Plan.Accounts[0].Usage = nil
	m.Plan.Accounts[0].Grants = d.Entry.Grants
	m.Plan.Accounts[0].Account.Plan.TotalBytes = 10000
	m.Plan.Accounts[0].Account.Plan.ExpiryTime = time.Now().Add(24 * time.Hour).UnixMilli()
	m.ProtocolSecrets = map[string]string{}
	m.TrafficCounters = map[string]glivela.ImportTrafficCounters{}
	for _, material := range d.Entry.Credentials {
		m.Plan.Accounts[0].Credentials = append(m.Plan.Accounts[0].Credentials, material.Credential)
		m.Plan.Accounts[0].Usage = append(m.Plan.Accounts[0].Usage, glivela.UsageMember{CredentialID: material.Credential.ID, Baseline: 100, Observed: 500, Active: true})
		m.ProtocolSecrets[material.Credential.ID] = material.ProtocolID
		m.TrafficCounters[material.Credential.ID] = glivela.ImportTrafficCounters{UploadBytes: 300, DownloadBytes: 400, RawUploadBytes: 500, RawDownloadBytes: 600}
	}
	// A second real account shares the entry but never the subscription token,
	// protocol identity or ledger. Both are encrypted in the owned checkpoint.
	otherSecret := "22222222-2222-4222-8222-222222222222"
	other := glivela.Credential{ID: "credential-other", AccountID: "account-other", EntryID: "entry-example", Kind: glivela.NativeCredential, User: "other", Identity: glivela.Identity(otherSecret), Enabled: true}
	otherAccount := glivela.ImportAccount{Account: glivela.Account{ID: other.AccountID, DisplayName: "Other", Plan: glivela.AccountPlan{Enabled: true, TotalBytes: 20000}, DesiredRevision: 1, AppliedRevision: 1}, SubscriptionTokenFingerprint: glivela.SubscriptionTokenFingerprint("other-token"), Credentials: []glivela.Credential{other}, Usage: []glivela.UsageMember{{CredentialID: other.ID, Baseline: 100, Observed: 900, Active: true}}}
	m.Plan.Accounts = append(m.Plan.Accounts, otherAccount)
	m.SubscriptionTokens[other.AccountID] = "other-token"
	m.ResetSchedules[other.AccountID] = glivela.ImportResetSchedule{}
	m.ProtocolSecrets[other.ID] = otherSecret
	m.TrafficCounters[other.ID] = glivela.ImportTrafficCounters{UploadBytes: 600, DownloadBytes: 700}
	plan := *d.Entry
	plan.Credentials = append(plan.Credentials, glivela.CredentialMaterial{Credential: other, ProtocolID: otherSecret})
	var err error
	d, err = NewEntryDesired(plan, *d.EntryNetwork)
	if err != nil {
		t.Fatal(err)
	}
	if routed {
		m.References.Nodes["landing-example"] = glivela.ImportNode{Name: "Example landing", PreviousStatus: "active"}
	}
	return ownedSubscriptionFixtureWithLedger(t, m, d, routed, legacy)
}

func ownedSubscriptionFixture(t *testing.T, m glivela.ImportMaterial, d Desired, routed bool) (*Store, Desired, string, string) {
	t.Helper()
	return ownedSubscriptionFixtureWithLedger(t, m, d, routed, false)
}

func ownedSubscriptionFixtureWithLedger(t *testing.T, m glivela.ImportMaterial, d Desired, routed, legacy bool) (*Store, Desired, string, string) {
	t.Helper()
	s := store(t)
	dir := filepath.Dir(s.path)
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	var err error
	m.Plan, err = glivela.PlanImport(m.Plan.Accounts)
	if err != nil {
		t.Fatal(err)
	}
	transfer, storage := bytes.Repeat([]byte{31}, 32), bytes.Repeat([]byte{32}, 32)
	sealed, err := glivela.SealImportMaterial(m, transfer, "snapshot-example")
	if err != nil {
		t.Fatal(err)
	}
	if err := StageImport(dir, "snapshot-example", sealed, transfer, storage); err != nil {
		t.Fatal(err)
	}
	if err := AdoptStagedBusiness(dir, "snapshot-example", ownershipFixture(m), storage); err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(dir, "business.key")
	if err := os.WriteFile(key, storage, 0600); err != nil {
		t.Fatal(err)
	}
	if legacy {
		unlock, err := LockDirectory(dir)
		if err != nil {
			t.Fatal(err)
		}
		original, snapshot, fingerprint, err := ReadOwnedBusinessForHistory(dir, storage)
		if err == nil {
			err = ReplaceOwnedBusinessHistory(dir, storage, fingerprint, original.RetainedSource)
		}
		unlock()
		if err != nil {
			t.Fatal(err)
		}
		// Historical fixtures expose their original projection without starting
		// a JSON writer. Only the offline tools may read or change these files.
		s.business = &businessState{snapshotID: snapshot, material: original, keyPath: key}
	} else {
		if err := InstallBusinessSQLite(dir, key); err != nil {
			t.Fatal(err)
		}
		if err := s.LoadBusiness(key); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = s.Close() })
	}
	entryCert, landingCert := strings.Repeat("a", 64), strings.Repeat("b", 64)
	if err := s.Put(Node{ID: d.Entry.RealityEndpoints[0].EntryID, CertificateID: entryCert, Desired: d}); err != nil {
		t.Fatal(err)
	}
	if routed {
		if err := s.Put(Node{ID: "landing-example", CertificateID: landingCert, Desired: artifact(1), RouteEntries: map[string]RouteEntry{"entry-example": {CertificateID: entryCert, Address: "100.64.0.3"}}}); err != nil {
			t.Fatal(err)
		}
	}
	// Enrollment projects the retained hostname to its reviewed fixed IP.
	// Report the actual stored revision/digest, not the pre-enrollment input.
	return s, s.nodes[entryCert].Desired.clone(), entryCert, landingCert
}

func getSubscription(t *testing.T, s *Store, path, agent string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodGet, path, nil)
	r.Header.Set("User-Agent", agent)
	SubscriptionHandler(s).ServeHTTP(w, r)
	for key, want := range map[string]string{"Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff"} {
		if w.Header().Get(key) != want {
			t.Fatal("missing sensitive-response protection", key)
		}
	}
	return w
}

// Application half of service handover: actual HTTPS with the identical
// retained public URL and token before/after private backup restoration.
// The generic platform binding is verified separately; no production DNS or
// gateway is contacted; owned authorization survives without runtime health.
func TestSubscriptionHTTPSIdentitySurvivesControllerHandover(t *testing.T) {
	s, d, certificate, _ := subscriptionFixture(t, false)
	reportRuntime(t, s, certificate, d)
	var current atomic.Pointer[Store]
	current.Store(s)
	front := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		SubscriptionHandler(current.Load()).ServeHTTP(w, r)
	}))
	defer front.Close()
	roots := x509.NewCertPool()
	roots.AddCert(front.Certificate())
	client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil, TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}, DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, front.Listener.Addr().String())
	}}}
	defer client.CloseIdleConnections()
	_, port, err := net.SplitHostPort(front.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	origin := "https://example.com:" + port
	if err := s.ConfigureSubscriptionOrigin(origin); err != nil {
		t.Fatal(err)
	}
	address, err := s.SubscriptionURL(context.Background(), "account-example")
	if err != nil || address != origin+"/sub/example-token" {
		t.Fatal("retained subscription identity unavailable", err)
	}
	read := func(want int) ([]byte, string) {
		t.Helper()
		response, err := client.Get(address)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		body, err := io.ReadAll(response.Body)
		if err != nil || response.StatusCode != want || response.TLS == nil || len(response.TLS.VerifiedChains) == 0 {
			t.Fatal("subscription HTTPS continuity failed", response.StatusCode, err)
		}
		return body, response.Header.Get("Subscription-Userinfo")
	}
	before, usage := read(http.StatusOK)
	if err := s.BackupController(time.Now()); err != nil {
		t.Fatal(err)
	}
	paths, err := filepath.Glob(filepath.Join(filepath.Dir(s.path), "controller-backup-*.gcm"))
	if err != nil || len(paths) != 1 {
		t.Fatal("private backup missing", err)
	}
	parent, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(parent, 0700); err != nil {
		t.Fatal(err)
	}
	directory := filepath.Join(parent, "restored")
	if err := RestoreControllerBackup(paths[0], s.business.keyPath, directory); err != nil {
		t.Fatal(err)
	}
	next, err := OpenStore(filepath.Join(directory, "nodes.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := next.LoadBusiness(s.business.keyPath); err != nil {
		t.Fatal(err)
	}
	if err := next.ConfigureSubscriptionOrigin(origin); err != nil {
		t.Fatal(err)
	}
	if got, err := next.SubscriptionURL(context.Background(), "account-example"); err != nil || got != address {
		t.Fatal("handover replaced public origin/token", err)
	}
	current.Store(next)
	restored, restoredUsage := read(http.StatusOK)
	if !bytes.Equal(before, restored) || usage != restoredUsage {
		t.Fatal("missing runtime health changed owned subscription")
	}
	reportRuntime(t, next, certificate, d)
	after, afterUsage := read(http.StatusOK)
	if !bytes.Equal(before, after) || usage != afterUsage {
		t.Fatal("handover changed credentials, names, subscription bytes or traffic metadata")
	}
}

func TestOwnedSubscriptionRetainsIdentityQuotaAndFormats(t *testing.T) {
	s, d, cert, _ := subscriptionFixture(t, false)
	before := s.Business()
	disk := businessBytes(t, s)
	if w := getSubscription(t, s, "/sub/example-token", ""); w.Code != 200 {
		t.Fatal("missing health hid authorized native entry", w.Code)
	}
	reportRuntime(t, s, cert, d)
	w := getSubscription(t, s, "/sub/example-token", "")
	if w.Code != 200 {
		t.Fatal("verified native unavailable", w.Code, w.Body.String())
	}
	plain, err := base64.StdEncoding.DecodeString(w.Body.String())
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(plain, []byte(d.Entry.Credentials[0].ProtocolID)) || !bytes.Contains(plain, []byte(d.Entry.RealityEndpoints[0].AdvertiseHost)) {
		t.Fatal("original credential or endpoint identity changed")
	}
	want := "upload=0; download=400; total=10000; expire=" + strconv.FormatInt(s.business.material.Plan.Accounts[0].Account.Plan.ExpiryTime/1000, 10)
	if w.Header().Get("Subscription-Userinfo") != want {
		t.Fatal("quota header changed", w.Header().Get("Subscription-Userinfo"))
	}
	for _, path := range []string{"/sub/example-token?target=clash", "/sub/example-token?format=mihomo"} {
		w := getSubscription(t, s, path, "")
		if w.Code != 200 || !strings.Contains(w.Header().Get("Content-Type"), "yaml") || strings.Contains(w.Body.String(), "skip-cert-verify: true") {
			t.Fatal("Mihomo format unavailable or certificate verification disabled")
		}
		if !strings.Contains(w.Body.String(), "uuid: "+d.Entry.Credentials[0].ProtocolID) {
			t.Fatal("Mihomo protocol identity changed")
		}
	}
	if w := getSubscription(t, s, "/sub/example-token", "Mihomo"); !strings.Contains(w.Header().Get("Content-Type"), "yaml") {
		t.Fatal("client format detection lost")
	}
	head := httptest.NewRecorder()
	SubscriptionHandler(s).ServeHTTP(head, httptest.NewRequest(http.MethodHead, "/sub/example-token", nil))
	if head.Code != 200 || head.Body.Len() != 0 || head.Header().Get("Content-Length") == "0" {
		t.Fatal("HEAD did not preserve metadata without body")
	}
	after := businessBytes(t, s)
	current := s.Business()
	// The explicit node report above changes runtime observations, not business
	// data. Keep the ledger/cycle/source comparison independent of that report.
	before.Runtimes = current.Runtimes
	if !bytes.Equal(disk, after) || !reflect.DeepEqual(before, current) {
		t.Fatal("download mutated ledger, cycle or encrypted source", err)
	}
	for _, secret := range []string{"privateKey", d.Entry.RealityEndpoints[0].PrivateKey, "example-token", "synthetic-event"} {
		if bytes.Contains(plain, []byte(secret)) {
			t.Fatal("subscription disclosed server-side secret")
		}
	}
	loaded, err := OpenStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	if err := loaded.LoadBusiness(filepath.Join(filepath.Dir(s.path), "business.key")); err != nil {
		t.Fatal(err)
	}
	if got := getSubscription(t, loaded, "/sub/example-token", ""); got.Code != 200 || got.Body.String() != w.Body.String() {
		t.Fatal("restart changed subscription")
	}
}

func TestOwnedSubscriptionSeparatesHealthFromAuthorization(t *testing.T) {
	for _, fault := range []string{"unknown-token", "staged-only", "disabled", "expired", "exhausted", "inactive-credential", "stale-runtime", "changed-config", "endpoint-limit", "retired", "credential-missing"} {
		t.Run(fault, func(t *testing.T) {
			s, d, cert, _ := subscriptionFixture(t, false)
			reportRuntime(t, s, cert, d)
			path := "/sub/example-token"
			want := http.StatusServiceUnavailable
			wantPlaceholder := false
			switch fault {
			case "unknown-token":
				path = "/sub/not-the-token"
				want = 404
			case "staged-only":
				s.business.material.Ownership = nil
				want = 404
			case "disabled":
				s.business.material.Plan.Accounts[0].Account.Plan.Enabled = false
				want = 404
			case "expired":
				s.business.material.Plan.Accounts[0].Account.Plan.ExpiryTime = time.Now().Add(-time.Second).UnixMilli()
				want = 404
			case "exhausted":
				s.business.material.Plan.Accounts[0].Account.Plan.TotalBytes = 400
				want = 404
			case "inactive-credential":
				s.business.material.Plan.Accounts[0].Usage[0].Active = false
				want = http.StatusOK
				wantPlaceholder = true
			case "stale-runtime":
				node := s.nodes[cert]
				node.ReportedAt = time.Now().Add(-2 * time.Minute)
				s.nodes[cert] = node
				want = http.StatusOK
			case "changed-config":
				s.business.material.Endpoints[0].Reality.AdvertiseHost = "other.example.test"
			case "endpoint-limit":
				s.business.material.Endpoints[0].TotalBytes = 100
				s.business.material.Endpoints[0].UsedBytes = 100
				want = http.StatusOK
				wantPlaceholder = true
			case "retired":
				s.business.material.Endpoints[0].Retired = true
				want = http.StatusOK
				wantPlaceholder = true
			case "credential-missing":
				node := s.nodes[cert]
				node.Desired = node.Desired.clone()
				node.Desired.Entry.Credentials = nil
				s.nodes[cert] = node
			}
			w := getSubscription(t, s, path, "")
			if w.Code != want {
				t.Fatal("unsafe subscription published", fault, w.Code, want)
			}
			if want == http.StatusOK {
				if w.Header().Get("Subscription-Userinfo") == "" {
					t.Fatal("health warning removed subscription accounting metadata")
				}
				if wantPlaceholder {
					plain, err := base64.StdEncoding.DecodeString(w.Body.String())
					wantPlain, _ := glivela.RenderLinksPlaceholder(false)
					if err != nil || string(plain) != string(wantPlain) {
						t.Fatalf("expected empty placeholder for %s: got %q err=%v", fault, string(plain), err)
					}
					if bytes.Contains(plain, []byte(d.Entry.Credentials[0].ProtocolID)) || bytes.Contains(plain, []byte(d.Entry.RealityEndpoints[0].AdvertiseHost)) {
						t.Fatal("placeholder response disclosed real credential or host", fault)
					}
				}
				return
			}
			if strings.Contains(w.Body.String(), d.Entry.Credentials[0].ProtocolID) || w.Header().Get("Subscription-Userinfo") != "" {
				t.Fatal("refused response disclosed credentials or account plan")
			}
		})
	}
	for _, path := range []string{"/sub/example-token?format=invalid", "/sub/example-token?target=clash&target=mihomo", "/sub/example-token?format=%QQ", "/sub/example-token?extra=value", "/v1/admin/business", "/v1/exchange", "/sub/example-token/more"} {
		s, _, _, _ := subscriptionFixture(t, false)
		w := getSubscription(t, s, path, "")
		if w.Code != 400 && w.Code != 404 {
			t.Fatal("unexpected endpoint exposed", path, w.Code)
		}
	}
}

func TestSubscriptionRouteHealthIsAdvisory(t *testing.T) {
	s, d, entryCert, landingCert := subscriptionFixture(t, true)
	reportRuntime(t, s, entryCert, d)
	reportRuntime(t, s, landingCert, artifact(1))
	routeSecret := d.Entry.Credentials[1].ProtocolID
	assertRoute := func(want bool) {
		t.Helper()
		w := getSubscription(t, s, "/sub/example-token", "")
		plain, err := base64.StdEncoding.DecodeString(w.Body.String())
		if w.Code != 200 || err != nil || bytes.Contains(plain, []byte(routeSecret)) != want {
			t.Fatal("incorrect route availability", w.Code, want)
		}
	}
	assertRoute(true)
	good := healthyEntryObservation(d, time.Now())
	if _, err := s.Exchange(context.Background(), entryCert, &good); err != nil {
		t.Fatal(err)
	}
	assertRoute(true)
	p := RouteProbe{SnapshotID: "snapshot-example", EntryID: "entry-example", LandingID: "landing-example", Revision: 1, ConfigSHA256: artifact(1).ConfigSHA256, SOCKSAddress: "100.64.0.2:1080", Target: d.EntryNetwork.Peers[0].Target, ExpectedExit: d.EntryNetwork.Peers[0].ExpectedExit}
	if err := s.AssignRouteChecks([]RouteCheck{{CertificateID: entryCert, Request: p}}); err != nil {
		t.Fatal(err)
	}
	p = s.nodes[landingCert].Checks["entry-example"].Request
	r := RouteProbeResult{AttemptID: p.AttemptID, SnapshotID: p.SnapshotID, EntryID: p.EntryID, LandingID: p.LandingID, Revision: p.Revision, ConfigSHA256: p.ConfigSHA256, CheckedAt: time.Now(), Passed: true, TLSVerified: true, HTTPStatus: 200, ObservedExit: p.ExpectedExit}
	if _, err := s.RouteExchange(context.Background(), entryCert, &r); err != nil {
		t.Fatal(err)
	}
	assertRoute(true)
	// Advancing time with continuing authenticated heartbeats must not issue
	// another E2E challenge for an already accepted configuration.
	future := time.Now().Add(24 * time.Hour)
	nodes := map[string]Node{}
	for key, node := range s.nodes {
		node.ReportedAt = future
		nodes[key] = node
	}
	attempt := nodes[landingCert].Checks["entry-example"].Request.AttemptID
	if err := reconcileOwnedRouteChecks(nodes, s.business, future); err != nil {
		t.Fatal(err)
	}
	if got := nodes[landingCert].Checks["entry-example"]; got.Request.AttemptID != attempt || got.Result == nil {
		t.Fatal("timer renewed completed route challenge")
	}
	bad := good.clone()
	bad.EntryHealth.SampledAt = time.Now()
	peer := bad.EntryHealth.Peers["landing-example"]
	peer.Status.State = "blocked"
	peer.Status.AllowedUntil = time.Time{}
	bad.EntryHealth.Peers["landing-example"] = peer
	if _, err := s.Exchange(context.Background(), entryCert, &bad); err != nil {
		t.Fatal(err)
	}
	assertRoute(true)
	// HideNative remains policy during health warnings: publish the authorized
	// double hop without substituting the native/direct credential.
	s.business.material.Plan.Accounts[0].Grants[0].HideNative = true
	node := s.nodes[entryCert]
	plan := *node.Desired.clone().Entry
	plan.Grants[0].HideNative = true
	updated, err := NewEntryDesired(plan, *node.Desired.EntryNetwork)
	node.Desired = updated
	if err != nil {
		t.Fatal(err)
	}
	s.nodes[entryCert] = node
	w := getSubscription(t, s, "/sub/example-token", "")
	plain, err := base64.StdEncoding.DecodeString(w.Body.String())
	if w.Code != 200 || err != nil || !bytes.Contains(plain, []byte(routeSecret)) || bytes.Contains(plain, []byte(d.Entry.Credentials[0].ProtocolID)) {
		t.Fatal("health warning hid routed credential or exposed direct fallback", w.Code)
	}
}

func TestSubscriptionOriginIsPrivateAndHasNoControlAuthority(t *testing.T) {
	s, d, cert, _ := subscriptionFixture(t, false)
	reportRuntime(t, s, cert, d)
	for _, address := range []string{":8080", "0.0.0.0:8080", "[::]:8080", "8.8.8.8:8080", "localhost:8080"} {
		if _, err := NewSubscriptionServer(address, s); err == nil {
			t.Fatal("public/ambiguous origin allowed", address)
		}
	}
	origin, err := NewSubscriptionServer("127.0.0.1:0", s)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(origin.Handler)
	defer server.Close()
	response, err := server.Client().Get(server.URL + "/sub/example-token")
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 200 {
		t.Fatal("token-only client could not download")
	}
	for _, path := range []string{"/v1/admin/business", "/v1/exchange"} {
		response, err := server.Client().Post(server.URL+path, "application/json", strings.NewReader(`{}`))
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != 405 {
			t.Fatal("subscription origin exposed control API")
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := s.subscription(ctx, "example-token", false); err == nil {
		t.Fatal("canceled request ignored")
	}
	// Neither a forwarded identity nor an unknown bearer selects an account.
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodGet, "/sub/unknown", nil)
	r.Header.Set("X-Forwarded-User", "account-example")
	SubscriptionHandler(s).ServeHTTP(w, r)
	if w.Code != 404 {
		t.Fatal("forwarded account identity trusted")
	}
}

func TestSubscriptionFixturesRemainValid(t *testing.T) {
	s, _, _, _ := subscriptionFixture(t, true)
	if err := s.business.material.Validate(); err != nil {
		t.Fatal(err)
	}
	if _, err := json.Marshal(s.Business()); err != nil {
		t.Fatal(err)
	}
}

func TestSubscriptionTokensIsolateAccountsOnSharedEntry(t *testing.T) {
	s, d, cert, _ := subscriptionFixture(t, false)
	reportRuntime(t, s, cert, d)
	for _, item := range []struct{ token, secret, other, header string }{{"example-token", d.Entry.Credentials[0].ProtocolID, "22222222-2222-4222-8222-222222222222", "upload=0; download=400; total=10000"}, {"other-token", "22222222-2222-4222-8222-222222222222", d.Entry.Credentials[0].ProtocolID, "upload=0; download=800; total=20000"}} {
		w := getSubscription(t, s, "/sub/"+item.token, "")
		plain, err := base64.StdEncoding.DecodeString(w.Body.String())
		if w.Code != 200 || err != nil || !bytes.Contains(plain, []byte(item.secret)) || bytes.Contains(plain, []byte(item.other)) || !strings.HasPrefix(w.Header().Get("Subscription-Userinfo"), item.header) {
			t.Fatal("shared-entry subscription mixed accounts")
		}
	}
}

func TestSubscriptionEmptyPlaceholderFormatsAndOrderIsolation(t *testing.T) {
	s, d, cert, _ := subscriptionFixture(t, false)
	reportRuntime(t, s, cert, d)
	if err := s.SetAvailability("entry-example", "maintenance", time.Time{}, s.availability.Revision); err != nil {
		t.Fatal(err)
	}
	wantPlain, err := glivela.RenderLinksPlaceholder(false)
	if err != nil {
		t.Fatal(err)
	}
	secret := d.Entry.Credentials[0].ProtocolID
	host := d.Entry.RealityEndpoints[0].AdvertiseHost

	// Base64 URI links format.
	linksResp := getSubscription(t, s, "/sub/example-token", "")
	if linksResp.Code != http.StatusOK || linksResp.Header().Get("Subscription-Userinfo") == "" {
		t.Fatalf("links placeholder status=%d userinfo=%q", linksResp.Code, linksResp.Header().Get("Subscription-Userinfo"))
	}
	decoded, err := base64.StdEncoding.DecodeString(linksResp.Body.String())
	if err != nil || string(decoded) != string(wantPlain) || bytes.Contains(decoded, []byte(secret)) || bytes.Contains(decoded, []byte(host)) {
		t.Fatalf("unexpected links placeholder: %q err=%v", string(decoded), err)
	}

	// Mihomo nodes-only format.
	mihomoResp := getSubscription(t, s, "/sub/example-token?format=mihomo", "")
	if mihomoResp.Code != http.StatusOK || !strings.Contains(mihomoResp.Header().Get("Content-Type"), "yaml") || mihomoResp.Header().Get("Subscription-Userinfo") == "" {
		t.Fatalf("mihomo placeholder status=%d ct=%q", mihomoResp.Code, mihomoResp.Header().Get("Content-Type"))
	}
	var doc struct {
		Proxies []struct {
			Name   string `yaml:"name"`
			Type   string `yaml:"type"`
			Server string `yaml:"server"`
			Port   int    `yaml:"port"`
		} `yaml:"proxies"`
	}
	if err := yaml.Unmarshal(mihomoResp.Body.Bytes(), &doc); err != nil || len(doc.Proxies) != 1 || doc.Proxies[0].Name != glivela.EmptySubscriptionPlaceholderName || doc.Proxies[0].Server != "127.0.0.1" || doc.Proxies[0].Port != 1 {
		t.Fatalf("unexpected mihomo placeholder: %+v err=%v", doc.Proxies, err)
	}
	if strings.Contains(mihomoResp.Body.String(), secret) || strings.Contains(mihomoResp.Body.String(), host) {
		t.Fatal("mihomo placeholder leaked real credential or host")
	}

	// Mihomo Aethersailor full profile.
	aetherResp := getSubscription(t, s, "/sub/example-token?format=mihomo&profile=aethersailor", "")
	if aetherResp.Code != http.StatusOK || !strings.Contains(aetherResp.Body.String(), glivela.EmptySubscriptionPlaceholderName) || strings.Contains(aetherResp.Body.String(), secret) {
		t.Fatalf("aethersailor placeholder status=%d", aetherResp.Code)
	}

	// Shadowrocket plain node list.
	srNodesResp := getSubscription(t, s, "/sub/example-token?format=shadowrocket", "")
	if srNodesResp.Code != http.StatusOK || srNodesResp.Body.String() != string(wantPlain) || strings.Contains(srNodesResp.Body.String(), secret) {
		t.Fatalf("shadowrocket nodes placeholder status=%d body=%q", srNodesResp.Code, srNodesResp.Body.String())
	}

	// Shadowrocket Aethersailor .conf profile.
	srConfResp := getSubscription(t, s, "/sub/example-token?format=shadowrocket&profile=aethersailor", "")
	if srConfResp.Code != http.StatusOK || !strings.Contains(srConfResp.Body.String(), "[Proxy Group]") || !strings.Contains(srConfResp.Body.String(), glivela.EmptySubscriptionPlaceholderName) || strings.Contains(srConfResp.Body.String(), secret) {
		t.Fatalf("shadowrocket profile placeholder status=%d", srConfResp.Code)
	}

	// HEAD preserves metadata with empty body.
	head := httptest.NewRecorder()
	SubscriptionHandler(s).ServeHTTP(head, httptest.NewRequest(http.MethodHead, "/sub/example-token?format=mihomo", nil))
	if head.Code != http.StatusOK || head.Body.Len() != 0 || head.Header().Get("Content-Length") == "0" || head.Header().Get("Subscription-Userinfo") == "" {
		t.Fatalf("HEAD placeholder metadata invalid: code=%d len=%d cl=%q", head.Code, head.Body.Len(), head.Header().Get("Content-Length"))
	}

	// Admin subscription order must stay isolated from the placeholder.
	orderView, err := s.ChangeSubscriptionOrder(context.Background(), SubscriptionOrderChange{AccountID: "account-example"})
	if err != nil || orderView.Available || len(orderView.Items) != 0 {
		t.Fatalf("placeholder leaked into subscription order view: %+v err=%v", orderView, err)
	}
	rev := orderView.Revision
	fakeIDs := []string{"placeholder/empty"}
	if _, err := s.ChangeSubscriptionOrder(context.Background(), SubscriptionOrderChange{AccountID: "account-example", ExpectedRevision: &rev, Inventory: orderView.Inventory, IDs: &fakeIDs}); err == nil {
		t.Fatal("subscription order allowed saving placeholder item")
	}

	// Admin presentation edits must be refused while active accounts only render placeholders.
	if err := s.ChangeSubscriptionNames(context.Background(), map[string]string{"entry-example": ""}, map[string]string{"entry-example": "Renamed While Suspended"}); err == nil {
		t.Fatal("subscription names saved without validating real subscription output")
	}

	// Hidden-native route with suspended landing must emit placeholder and never expose the direct credential,
	// even when the account also retains an orphaned/disabled historical RouteCredential on the same entry.
	rs, rd, rEntryCert, rLandingCert := subscriptionFixture(t, true)
	reportRuntime(t, rs, rEntryCert, rd)
	reportRuntime(t, rs, rLandingCert, artifact(1))
	rs.business.material.Plan.Accounts[0].Grants[0].HideNative = true
	disabledRouteCred := rs.business.material.Plan.Accounts[0].Credentials[1]
	disabledRouteCred.ID = "retired-route-cred"
	disabledRouteCred.User = "retired-route-user"
	disabledRouteCred.Identity = glivela.Identity("33333333-3333-4333-8333-333333333333")
	rs.business.material.Plan.Accounts[0].Credentials = append(rs.business.material.Plan.Accounts[0].Credentials, disabledRouteCred)
	rs.business.material.Plan.Accounts[0].Usage = append(rs.business.material.Plan.Accounts[0].Usage, glivela.UsageMember{CredentialID: disabledRouteCred.ID, Active: true})
	rs.business.material.ProtocolSecrets[disabledRouteCred.ID] = "33333333-3333-4333-8333-333333333333"
	node := rs.nodes[rEntryCert]
	plan := *node.Desired.clone().Entry
	plan.Grants[0].HideNative = true
	disabledMat := glivela.CredentialMaterial{Credential: disabledRouteCred, ProtocolID: "33333333-3333-4333-8333-333333333333"}
	disabledMat.Credential.Enabled = false
	plan.Credentials = append(plan.Credentials, disabledMat)
	updated, err := NewEntryDesired(plan, *node.Desired.EntryNetwork)
	if err != nil {
		t.Fatal(err)
	}
	node.Desired = updated
	rs.nodes[rEntryCert] = node
	if err := rs.SetAvailability("landing-example", "maintenance", time.Time{}, rs.availability.Revision); err != nil {
		t.Fatal(err)
	}
	hiddenResp := getSubscription(t, rs, "/sub/example-token", "")
	if hiddenResp.Code != http.StatusOK {
		t.Fatalf("hidden-native suspended landing status=%d", hiddenResp.Code)
	}
	hiddenPlain, err := base64.StdEncoding.DecodeString(hiddenResp.Body.String())
	if err != nil || string(hiddenPlain) != string(wantPlain) || bytes.Contains(hiddenPlain, []byte(rd.Entry.Credentials[0].ProtocolID)) || bytes.Contains(hiddenPlain, []byte(rd.Entry.Credentials[1].ProtocolID)) {
		t.Fatalf("hidden-native fallback leaked real credential or missed placeholder: %q err=%v", string(hiddenPlain), err)
	}

	// Inactive native base credential on a routed account must emit placeholder instead of 503
	// even if the route credential usage flag remains active while its desired entry credential is disabled.
	rs2, rd2, rEntryCert2, rLandingCert2 := subscriptionFixture(t, true)
	reportRuntime(t, rs2, rEntryCert2, rd2)
	reportRuntime(t, rs2, rLandingCert2, artifact(1))
	rs2.business.material.Plan.Accounts[0].Usage[0].Active = false
	node2 := rs2.nodes[rEntryCert2]
	plan2 := *node2.Desired.clone().Entry
	plan2.Credentials[0].Credential.Enabled = false
	plan2.Credentials[1].Credential.Enabled = false
	plan2.Grants[0].Base.Enabled = false
	plan2.Grants[0].Route.Enabled = false
	updated2, err := NewEntryDesired(plan2, *node2.Desired.EntryNetwork)
	if err != nil {
		t.Fatal(err)
	}
	node2.Desired = updated2
	rs2.nodes[rEntryCert2] = node2
	inactiveRoutedResp := getSubscription(t, rs2, "/sub/example-token", "")
	if inactiveRoutedResp.Code != http.StatusOK {
		t.Fatalf("routed account with inactive base returned status=%d instead of placeholder", inactiveRoutedResp.Code)
	}
	inactiveRoutedPlain, err := base64.StdEncoding.DecodeString(inactiveRoutedResp.Body.String())
	if err != nil || string(inactiveRoutedPlain) != string(wantPlain) {
		t.Fatalf("routed inactive base placeholder mismatch: %q err=%v", string(inactiveRoutedPlain), err)
	}

	// Hysteria-only endpoint configuration drift must fail closed with 503 (never emit 200 placeholder).
	hs, hd, hCert, _ := subscriptionFixture(t, false)
	reportRuntime(t, hs, hCert, hd)
	hs.business.material.Endpoints[0].VLESSEnabled = false
	hs.business.material.Endpoints[0].HysteriaEnabled = true
	hs.business.material.Endpoints[0].Hysteria = nil
	hyDriftResp := getSubscription(t, hs, "/sub/example-token", "")
	if hyDriftResp.Code != http.StatusServiceUnavailable {
		t.Fatalf("Hysteria-only config drift returned status=%d instead of 503", hyDriftResp.Code)
	}
}
