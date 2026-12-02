package control

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
)

func businessBytes(t *testing.T, s *Store) []byte {
	t.Helper()
	rows, err := s.business.sqlite.db.Query("SELECT section, record_id, payload FROM business_records ORDER BY section, record_id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var buf bytes.Buffer
	for rows.Next() {
		var section, id, payload string
		if err := rows.Scan(&section, &id, &payload); err != nil {
			t.Fatal(err)
		}
		buf.WriteString(section)
		buf.WriteByte(0)
		buf.WriteString(id)
		buf.WriteByte(0)
		buf.WriteString(payload)
		buf.WriteByte('\n')
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestOwnedResetCatchupRetainsSiteTimezoneAndDoesNotReplayCounters(t *testing.T) {
	source, d, _, _ := subscriptionFixture(t, false)
	m := source.business.material
	m.Ownership = nil
	service := m.References.Services["service-example"]
	service.Timezone = "America/Los_Angeles"
	m.References.Services["service-example"] = service
	m.Endpoints[0].ResetDay = 1
	m.Endpoints[0].UsedBytes = 999
	m.Endpoints[0].ResetSchedule.NextResetAt = "2026-10-01T00:00:00-07:00"
	m.Plan.Accounts[0].Account.Plan.ResetDays = 30
	m.ResetSchedules["account-example"] = glivela.ImportResetSchedule{NextResetAt: "2026-10-01T00:00:00Z"}
	s, _, certificate, _ := ownedSubscriptionFixture(t, m, d, false)
	now := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	sourceIdentity := bytes.Clone(s.business.material.RetainedSource)
	oldRaw := s.business.material.TrafficCounters["credential-example"]
	if err := s.observeBusinessTrafficLocked(s.nodes[certificate], nil, now); err != nil {
		t.Fatal(err)
	}
	after := s.business.material
	if after.Endpoints[0].UsedBytes != 0 || after.Endpoints[0].ResetSchedule.NextResetAt != "2027-01-01T00:00:00-08:00" || after.Endpoints[0].ResetSchedule.LastResetAt != "2026-12-01T00:00:00-08:00" || after.ResetSchedules["account-example"].NextResetAt != "2026-12-30T00:00:00Z" {
		t.Fatal("offline cycle catchup lost its recorded boundary or site timezone")
	}
	counter := after.TrafficCounters["credential-example"]
	if counter.UploadBytes != 0 || counter.DownloadBytes != 0 || counter.RawUploadBytes != oldRaw.RawUploadBytes || counter.RawDownloadBytes != oldRaw.RawDownloadBytes || !bytes.Equal(after.RetainedSource, sourceIdentity) || !reflect.DeepEqual(after.References, m.References) {
		t.Fatal("reset changed raw watermarks, names or history")
	}
	written := businessBytes(t, s)
	if err := s.observeBusinessTrafficLocked(s.nodes[certificate], nil, now); err != nil || !bytes.Equal(written, businessBytes(t, s)) {
		t.Fatal("retry repeated the reset or rewrote unchanged state", err)
	}
}

func TestOwnedAccountPlanUpdatePreservesDataAndReconcilesOnlyAffectedEntry(t *testing.T) {
	s, d, cert, _ := subscriptionFixture(t, true)
	reportRuntime(t, s, cert, d)
	before := s.business.material
	beforeBytes := businessBytes(t, s)
	plan := before.Plan.Accounts[0].Account.Plan
	plan.Enabled = false
	status, err := s.UpdateAccountPlan(context.Background(), "account-example", 7, plan)
	if err != nil || status.DesiredRevision != 8 || status.AppliedRevision != 6 || status.State != "reconciling" || !reflect.DeepEqual(status.PendingEntries, []string{"entry-example"}) {
		t.Fatal("saved update was not reported as pending runtime application", status, err)
	}
	node := s.nodes[cert]
	if node.Desired.Revision != d.Revision+1 || node.Receipt != nil {
		t.Fatal("old runtime receipt survived credential projection")
	}
	for _, material := range node.Desired.Entry.Credentials {
		if material.Credential.AccountID == "account-example" && (material.Credential.Enabled || bytes.Contains(node.Desired.Config, []byte(material.ProtocolID))) {
			t.Fatal("disabled credential remained in generated client authentication")
		}
		if material.Credential.AccountID == "account-other" && !material.Credential.Enabled {
			t.Fatal("one account disabled a different account sharing the entry")
		}
	}
	if len(node.Desired.Entry.Grants) != 1 || node.Desired.Entry.Grants[0].Deployable() || len(node.Desired.EntryNetwork.Peers) != 1 {
		t.Fatal("disabled grant lost its configuration or remained deployable")
	}
	if w := getSubscription(t, s, "/sub/example-token", ""); w.Code != 404 {
		t.Fatal("disabled account still downloaded credentials")
	}
	after := s.business.material
	unchanged := after
	accounts := append([]glivela.ImportAccount{}, after.Plan.Accounts...)
	accounts[0].Account = before.Plan.Accounts[0].Account
	unchanged.Plan, err = glivela.PlanImport(accounts)
	if err != nil || !reflect.DeepEqual(unchanged, before) {
		t.Fatal("plan edit changed credentials, ownership, ledger, reset cycles or history", err)
	}
	if bytes.Equal(beforeBytes, businessBytes(t, s)) {
		t.Fatal("edited owned plan was not persisted")
	}
	written := businessBytes(t, s)
	if _, err := s.UpdateAccountPlan(context.Background(), "account-example", 7, plan); err != nil || !bytes.Equal(written, businessBytes(t, s)) || s.nodes[cert].Desired.Revision != node.Desired.Revision {
		t.Fatal("lost-response retry resealed data or advanced runtime twice", err)
	}
	// A real node would independently inspect Xray. This synthetic receipt
	// proves the reconciliation/status contract only, not actual auth denial.
	reportRuntime(t, s, cert, node.Desired)
	status, err = s.UpdateAccountPlan(context.Background(), "account-example", 8, plan)
	if err != nil || status.State != "entry-runtime-verified" || status.AppliedRevision != 6 {
		t.Fatal("runtime status masqueraded as final business/route acceptance", status, err)
	}
	plan.Enabled = true
	if _, err := s.UpdateAccountPlan(context.Background(), "account-example", 8, plan); err != nil {
		t.Fatal(err)
	}
	reenabled := s.nodes[cert].Desired
	if reenabled.Revision != d.Revision+2 || reenabled.Entry.Credentials[0].ProtocolID != d.Entry.Credentials[0].ProtocolID || !reenabled.Entry.Grants[0].Deployable() {
		t.Fatal("reenabling regenerated or lost original route/credential identity")
	}
	loaded, err := OpenStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	if err := loaded.LoadBusiness(""); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(loaded.business.material, s.business.material) || loaded.nodes[cert].Desired.Revision != reenabled.Revision {
		t.Fatal("restart replayed old import or repeatedly projected same account update")
	}
}

func TestAccountSaveSurvivesNodeProjectionWriteFailureWithoutSnapshotReplay(t *testing.T) {
	s, d, cert, _ := subscriptionFixture(t, false)
	reportRuntime(t, s, cert, d)
	plan := s.business.material.Plan.Accounts[0].Account.Plan
	plan.TotalBytes = 400
	// Refuse nodes.json replacement after the encrypted authoritative save.
	saved := s.path + ".fixture-saved"
	if err := os.Rename(s.path, saved); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(s.path, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpdateAccountPlan(context.Background(), "account-example", 7, plan); err == nil {
		t.Fatal("projection storage failure reported successful update")
	}
	if s.business.material.Plan.Accounts[0].Account.DesiredRevision != 8 || s.nodes[cert].Desired.Revision != d.Revision {
		t.Fatal("saved source was rolled back or unpersisted projection became authoritative")
	}
	committed := businessBytes(t, s)
	if w := getSubscription(t, s, "/sub/example-token", ""); w.Code != 404 {
		t.Fatal("newly exhausted quota ignored while projection pending")
	}
	if _, err := s.Exchange(context.Background(), cert, nil); err == nil {
		t.Fatal("unpersisted new desired policy delivered")
	}
	if err := os.Remove(s.path); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(saved, s.path); err != nil {
		t.Fatal(err)
	}
	loaded, err := OpenStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	if err := loaded.LoadBusiness(""); err != nil {
		t.Fatal(err)
	}
	if loaded.nodes[cert].Desired.Revision != d.Revision+1 || loaded.nodes[cert].Desired.Entry.Credentials[0].Credential.Enabled {
		t.Fatal("restart failed to derive latest saved quota gate")
	}
	if _, err := loaded.UpdateAccountPlan(context.Background(), "account-example", 7, plan); err != nil || !bytes.Equal(committed, businessBytes(t, loaded)) {
		t.Fatal("retry overwrote ledger or replayed a stale checkpoint", err)
	}
}

func TestAccountPlanUpdateRejectsStaleConcurrentAndUnownedWrites(t *testing.T) {
	s, _, _, _ := subscriptionFixture(t, false)
	plan := s.business.material.Plan.Accounts[0].Account.Plan
	before := businessBytes(t, s)
	conflicting := plan
	conflicting.TotalBytes++
	for _, expected := range []uint64{0, 6, 9} {
		if _, err := s.UpdateAccountPlan(context.Background(), "account-example", expected, conflicting); err == nil {
			t.Fatal("stale/future revision accepted", expected)
		}
	}
	bad := plan
	bad.TotalBytes = -1
	if _, err := s.UpdateAccountPlan(context.Background(), "account-example", 7, bad); err == nil {
		t.Fatal("invalid quota accepted")
	}
	if !bytes.Equal(before, businessBytes(t, s)) {
		t.Fatal("refused update changed owned file")
	}
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for _, limit := range []int64{12000, 13000} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			next := plan
			next.TotalBytes = limit
			_, err := s.UpdateAccountPlan(context.Background(), "account-example", 7, next)
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	success := 0
	for err := range results {
		if err == nil {
			success++
		}
	}
	if success != 1 {
		t.Fatal("concurrent stale plans both committed", success)
	}
	uninitialized := store(t)
	if _, err := uninitialized.UpdateAccountPlan(context.Background(), "account-example", 7, plan); err == nil {
		t.Fatal("uninitialized controller granted live mutation authority")
	}
}

func TestChangedOwnedStorageFencesBusinessAndDoesNotOverwrite(t *testing.T) {
	s, d, cert, _ := subscriptionFixture(t, false)
	reportRuntime(t, s, cert, d)
	path := filepath.Join(filepath.Dir(s.path), businessSQLiteFile)
	if err := os.Rename(path, path+".saved"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("corrupt anonymous fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	plan := s.business.material.Plan.Accounts[0].Account.Plan
	plan.Enabled = false
	if _, err := s.UpdateAccountPlan(context.Background(), "account-example", 7, plan); err == nil {
		t.Fatal("changed authoritative file was overwritten")
	}
	if s.Business().State != "storage-unverified" {
		t.Fatal("storage uncertainty was hidden")
	}
	if w := getSubscription(t, s, "/sub/example-token", ""); w.Code != 503 {
		t.Fatal("uncertain storage still published accounts")
	}
	if _, err := s.Exchange(context.Background(), cert, nil); err == nil {
		t.Fatal("uncertain storage still issued desired configuration")
	}
	raw, err := os.ReadFile(path)
	if err != nil || string(raw) != "corrupt anonymous fixture" {
		t.Fatal("unknown owned state silently repaired from old memory/staging")
	}
}

func TestAccountPlanHTTPRequiresAdministratorAndExactCompleteValues(t *testing.T) {
	s, _, _, _ := subscriptionFixture(t, false)
	_, ca, key := identity(t, nil, nil, false)
	serverID, _, _ := identity(t, ca, key, true)
	adminID, adminCert, _ := identity(t, ca, key, false)
	nodeID, _, _ := identity(t, ca, key, false)
	roots := x509.NewCertPool()
	roots.AddCert(ca)
	server, err := NewServer("127.0.0.1:0", s, serverID, roots, []string{CertificateID(adminCert)})
	if err != nil {
		t.Fatal(err)
	}
	listener := httptest.NewUnstartedServer(server.Handler)
	listener.TLS = server.TLSConfig
	listener.StartTLS()
	defer listener.Close()
	client := func(cert tls.Certificate) *http.Client {
		transport := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS13}}
		t.Cleanup(transport.CloseIdleConnections)
		return &http.Client{Transport: transport, Timeout: 5 * time.Second}
	}
	admin, node := client(adminID), client(nodeID)
	post := func(client *http.Client, body string, want int) []byte {
		t.Helper()
		response, err := client.Post(listener.URL+"/v1/admin/account-plan", "application/json", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		raw, err := io.ReadAll(response.Body)
		if err != nil || response.StatusCode != want || response.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("unexpected account update response", response.StatusCode, want, err)
		}
		return raw
	}
	body := `{"accountId":"account-example","expectedRevision":"7","plan":{"totalBytes":"9007199254740993","expiryTime":"0","resetDays":30,"enabled":true}}`
	post(node, body, 403)
	for _, bad := range []string{`{"accountId":"account-example","expectedRevision":"7","plan":{}}`, strings.Replace(body, `"9007199254740993"`, `9007199254740993`, 1), strings.Replace(body, `"enabled":true`, `"enabled":true,"protocolSecret":"forbidden"`, 1), strings.Replace(body, `"resetDays":30,`, ``, 1)} {
		post(admin, bad, 400)
	}
	raw := post(admin, body, 202)
	var status AccountChangeResult
	if json.Unmarshal(raw, &status) != nil || status.DesiredRevision != 8 || s.business.material.Plan.Accounts[0].Account.Plan.TotalBytes != 9007199254740993 {
		t.Fatal("64-bit plan changed or save confused with apply")
	}
	for _, secret := range []string{"example-token", "protocolId", "privateKey", "businessKey"} {
		if bytes.Contains(raw, []byte(secret)) {
			t.Fatal("account update response disclosed private data")
		}
	}
}

func TestAccountExpiryProjectsOnAuthenticatedPollWithoutRepeatedRestart(t *testing.T) {
	s, d, cert, _ := subscriptionFixture(t, false)
	reportRuntime(t, s, cert, d)
	plan := s.business.material.Plan.Accounts[0].Account.Plan
	plan.ExpiryTime = time.Now().Add(200 * time.Millisecond).UnixMilli()
	if _, err := s.UpdateAccountPlan(context.Background(), "account-example", 7, plan); err != nil {
		t.Fatal(err)
	}
	before := s.nodes[cert].Desired.Revision
	if wait := time.Until(time.UnixMilli(plan.ExpiryTime)); wait > 0 {
		time.Sleep(wait + time.Millisecond)
	}
	if _, err := s.Exchange(context.Background(), strings.Repeat("e", 64), nil); err == nil || s.nodes[cert].Desired.Revision != before {
		t.Fatal("unknown certificate triggered a state mutation")
	}
	desired, err := s.Exchange(context.Background(), cert, nil)
	if err != nil || desired.Revision != before+1 || desired.Entry.Credentials[0].Credential.Enabled {
		t.Fatal("expiry did not close this account's authentication gate", err)
	}
	for range 3 {
		next, err := s.Exchange(context.Background(), cert, nil)
		if err != nil || next.Revision != desired.Revision {
			t.Fatal("expired unchanged account caused repeated activation", err)
		}
	}
}

func TestMissingOwnedCredentialCannotClaimAccountRuntimeVerified(t *testing.T) {
	s, d, cert, _ := subscriptionFixture(t, false)
	plan := *d.clone().Entry
	plan.Credentials = plan.Credentials[1:]
	plan.Revision++
	desired, err := NewEntryDesired(plan, EntryNetwork{})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Put(Node{ID: "entry-example", CertificateID: cert, Desired: desired}); err != nil {
		t.Fatal(err)
	}
	reportRuntime(t, s, cert, desired)
	accountPlan := s.business.material.Plan.Accounts[0].Account.Plan
	accountPlan.TotalBytes++
	result, err := s.UpdateAccountPlan(context.Background(), "account-example", 7, accountPlan)
	if err != nil || result.State != "reconciling" || len(result.PendingEntries) != 1 {
		t.Fatal("incomplete account inventory was reported verified", result, err)
	}
}

func TestImportedPilotProcessBaselineDoesNotReplayLifetimeTotals(t *testing.T) {
	source, d, _, _ := subscriptionFixture(t, false)
	m := source.business.material
	m.Ownership = nil
	started := time.Date(2026, 10, 19, 1, 0, 0, 0, time.UTC)
	sampled := started.Add(time.Hour)
	credentialID := m.Plan.Accounts[0].Credentials[0].ID
	counter := m.TrafficCounters[credentialID]
	// The offline importer has translated lifetime pilot totals into this
	// physical process baseline, without altering the account's observed ledger.
	counter.RawUploadBytes, counter.RawDownloadBytes = 12, 23
	counter.StartedAt = started.Format(time.RFC3339Nano)
	counter.ObservedAt = sampled.Format(time.RFC3339Nano)
	m.TrafficCounters[credentialID] = counter
	m.Endpoints[0].ResetDay = 0
	m.Plan.Accounts[0].Account.Plan.ResetDays = 0
	s, _, cert, _ := ownedSubscriptionFixture(t, m, d, false)
	before := s.business.material
	observation := quotaReceipt(s.nodes[cert].Desired, started, sampled.Add(time.Second), 19)
	observation.Traffic.Counters[credentialID] = TrafficCounter{Upload: 19, Download: 34}
	if err := s.observeBusinessTrafficLocked(s.nodes[cert], observation, sampled.Add(2*time.Second)); err != nil {
		t.Fatal(err)
	}
	after := s.business.material
	got := after.TrafficCounters[credentialID]
	if got.UploadBytes != counter.UploadBytes+7 || got.DownloadBytes != counter.DownloadBytes+11 || after.Plan.Accounts[0].Usage[0].Observed != before.Plan.Accounts[0].Usage[0].Observed+18 || after.Endpoints[0].UsedBytes != before.Endpoints[0].UsedBytes+18 {
		t.Fatal("first sample replayed historical traffic or lost its delta")
	}
	written := businessBytes(t, s)
	if err := s.observeBusinessTrafficLocked(s.nodes[cert], observation, sampled.Add(3*time.Second)); err != nil || !bytes.Equal(written, businessBytes(t, s)) {
		t.Fatal("repeated sample charged twice", err)
	}
	// A later idle heartbeat carries no new accounting state. Readiness uses
	// the independent fresh runtime receipt, not this durable traffic watermark.
	observation.Traffic.SampledAt = sampled.Add(4 * time.Second)
	if err := s.observeBusinessTrafficLocked(s.nodes[cert], observation, sampled.Add(5*time.Second)); err != nil || !bytes.Equal(written, businessBytes(t, s)) {
		t.Fatal("idle heartbeat rewrote unchanged accounting state", err)
	}
	observation.Traffic.SampledAt = sampled.Add(6 * time.Second)
	observation.Traffic.Counters[credentialID] = TrafficCounter{Upload: 21, Download: 37}
	if err := s.observeBusinessTrafficLocked(s.nodes[cert], observation, sampled.Add(7*time.Second)); err != nil {
		t.Fatal(err)
	}
	got = s.business.material.TrafficCounters[credentialID]
	if got.UploadBytes != counter.UploadBytes+9 || got.DownloadBytes != counter.DownloadBytes+14 {
		t.Fatal("idle deduplication lost the next real traffic delta")
	}
}

func TestImportedRealityPreservesNativeDNSTargetAndLegacyPin(t *testing.T) {
	endpoint := glivela.ImportEndpoint{Reality: glivela.RealityEndpoint{Target: "www.example.com:443"}}
	if pinnedImportedReality(endpoint).Target != endpoint.Reality.Target {
		t.Fatal("native target rewritten without a pin")
	}
	endpoint.TargetIP = "203.0.113.20"
	if pinnedImportedReality(endpoint).Target != "203.0.113.20:443" {
		t.Fatal("legacy fixed target changed")
	}
}

func TestOwnedRouteToClientManagedLanding(t *testing.T) {
	s, entryCert, targetCert, change := managedServerLandingFixture(t)
	revision := func() uint64 {
		for _, a := range s.business.material.Plan.Accounts {
			if a.Account.ID == change.AccountID {
				return a.Account.DesiredRevision
			}
		}
		t.Fatal("missing account")
		return 0
	}
	exit := "8.8.8.8"
	key := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 16))
	listenerID, port, sourceIPv6, serverIPv6 := "existing-server-transport", 24001, "2001:4860:4860::8888", "2606:4700:4700::1111"
	entry := s.nodes[entryCert]
	plan := *entry.Desired.clone().Entry
	plan.Revision++
	plan.Peers[0].Transport = glivela.PrivateTransport{Protocol: "ss2022", Key: key, PublicAddress: serverIPv6, Port: port, ClientListenerID: listenerID}
	plan.Peers[0].Port = port
	var err error
	entry.Desired, err = NewEntryDesired(plan, *entry.Desired.EntryNetwork)
	if err != nil {
		t.Fatal(err)
	}
	resource := glivela.ServerTransport{
		ID:                   listenerID,
		Name:                 "Example server transport",
		AccountID:            change.AccountID,
		EntryID:              change.EntryID,
		EgressID:             change.EgressID,
		EntryCertificateID:   entryCert,
		LandingCertificateID: targetCert,
		Peer:                 plan.Peers[0],
		ExpectedExit:         entry.Desired.EntryNetwork.Peers[0].ExpectedExit,
		Listener:             glivela.TransportListener{ID: listenerID, Port: port, Key: key, Source: sourceIPv6, Transport: "ipv6-ss2022", Address: serverIPv6, EgressIP: exit},
	}
	enrollFixtureServerTransport(t, s, entry, resource)
	target := s.nodes[targetCert]
	identity := entry.Desired.EntryNetwork.Peers[0].Identity
	if _, err = s.Exchange(context.Background(), targetCert, &Observation{AppliedReceipt: glivela.AppliedReceipt{Revision: target.Desired.Revision, ConfigSHA256: target.Desired.ConfigSHA256, RuntimeReady: true}, ManagementIdentity: &identity}); err != nil {
		t.Fatal(err)
	}
	change.ID, change.ExpectedRevision = "new-server-route", revision()
	if _, err := s.ChangeRoute(context.Background(), change); err != nil {
		t.Fatal("enrolled client-managed landing refused server grant:", err)
	}
	before := businessBytes(t, s)
	other := change
	other.ID, other.AccountID = "foreign-server-route", "account-other"
	for _, account := range s.business.material.Plan.Accounts {
		if account.Account.ID == other.AccountID {
			other.ExpectedRevision = account.Account.DesiredRevision
		}
	}
	if _, err := s.ChangeRoute(context.Background(), other); err == nil || !bytes.Equal(before, businessBytes(t, s)) {
		t.Fatal("shared landing granted to another account or changed its ledger")
	}
	reloaded, err := OpenStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	if err := reloaded.LoadBusiness(""); err != nil {
		t.Fatal("new grant did not survive controller reload:", err)
	}
}
