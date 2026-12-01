package control

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
	pb "github.com/petauron/glivela/internal/controlpb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

func TestBusinessWatchStreamsNodeReceiptToManagementIdentity(t *testing.T) {
	_, ca, key := identity(t, nil, nil, false)
	serverIdentity, _, _ := identity(t, ca, key, true)
	adminIdentity, adminCert, _ := identity(t, ca, key, false)
	nodeIdentity, nodeCert, _ := identity(t, ca, key, false)
	roots := x509.NewCertPool()
	roots.AddCert(ca)
	s := store(t)
	cert := CertificateID(nodeCert)
	d := artifact(1)
	if err := s.Put(Node{ID: "node-one", CertificateID: cert, Desired: d}); err != nil {
		t.Fatal(err)
	}
	server, err := NewServer("127.0.0.1:0", s, serverIdentity, roots, []string{CertificateID(adminCert)})
	if err != nil {
		t.Fatal(err)
	}
	listener := httptest.NewUnstartedServer(server.Handler)
	listener.EnableHTTP2 = true
	listener.TLS = server.TLSConfig.Clone()
	listener.Config.HTTP2 = server.HTTP2
	listener.StartTLS()
	defer listener.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	watch := func(identity tls.Certificate) pb.PanelEvents_WatchBusinessClient {
		t.Helper()
		conn, err := grpc.NewClient("passthrough:///"+strings.TrimPrefix(listener.URL, "https://"),
			grpc.WithTransportCredentials(credentials.NewTLS(&tls.Config{
				MinVersion: tls.VersionTLS13, RootCAs: roots, Certificates: []tls.Certificate{identity},
			})))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = conn.Close() })
		stream, err := pb.NewPanelEventsClient(conn).WatchBusiness(ctx, &emptypb.Empty{})
		if err != nil {
			t.Fatal(err)
		}
		return stream
	}
	if _, err := watch(nodeIdentity).Recv(); status.Code(err) != codes.PermissionDenied {
		t.Fatalf("node received management stream: %v", err)
	}
	stream := watch(adminIdentity)
	read := func() uint64 {
		t.Helper()
		frame, err := stream.Recv()
		if err != nil {
			t.Fatal(err)
		}
		var event struct {
			BusinessInventory
			BusinessEventStream bool `json:"businessEventStream"`
		}
		if err := json.Unmarshal(frame.Value, &event); err != nil || !event.BusinessEventStream || len(event.Runtimes) != 1 {
			t.Fatalf("unexpected inventory: %s (%v)", frame.Value, err)
		}
		return event.Runtimes[0].AppliedRevision
	}
	if got := read(); got != 0 {
		t.Fatalf("unexpected original receipt revision %d", got)
	}
	if _, err := s.Exchange(ctx, cert, &Observation{AppliedReceipt: glivela.AppliedReceipt{
		Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, RuntimeReady: true,
	}}); err != nil {
		t.Fatal(err)
	}
	if got := read(); got != d.Revision {
		t.Fatalf("receipt not delivered to the existing stream: %d", got)
	}
}

func TestBusinessEventKeepaliveDoesNotEndWait(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	keepalive := make(chan time.Time, 1)
	keepalive <- time.Now()
	sent := false
	err := waitForBusinessEvent(ctx, nil, time.Time{}, keepalive, func(frame []byte) error {
		sent = true
		if len(frame) != 0 {
			t.Fatal("keepalive included state")
		}
		cancel()
		return nil
	})
	if !sent || !errors.Is(err, context.Canceled) {
		t.Fatalf("keepalive ended state wait: sent=%t, error=%v", sent, err)
	}
}

func TestBusinessWatchSuppressesSteadyStateHeartbeatsAndPeriodicFlush(t *testing.T) {
	s := store(t)
	s.businessStateCoalesce = 15 * time.Millisecond
	s.nodesFlushInterval = 25 * time.Millisecond
	cert := glivela.Identity("steady-node-cert")
	d := artifact(1)
	if err := s.Put(Node{ID: "node-steady", CertificateID: cert, Desired: d}); err != nil {
		t.Fatal(err)
	}
	obs := &Observation{AppliedReceipt: glivela.AppliedReceipt{
		Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, RuntimeReady: true,
	}}
	if _, err := s.Exchange(context.Background(), cert, obs); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	frames := make(chan []byte, 8)
	done := make(chan error, 1)
	go func() {
		done <- s.watchBusinessWithScope(ctx, businessScopeState, func(payload []byte) error {
			if len(payload) == 0 {
				return nil
			}
			frames <- append([]byte(nil), payload...)
			return nil
		})
	}()

	select {
	case initial := <-frames:
		var parsed struct {
			BusinessEventStream bool     `json:"businessEventStream"`
			BusinessEventScopes []string `json:"businessEventScopes"`
		}
		if err := json.Unmarshal(initial, &parsed); err != nil || !parsed.BusinessEventStream || len(parsed.BusinessEventScopes) != 2 {
			t.Fatalf("unexpected initial event: %s (%v)", initial, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for initial snapshot")
	}

	// Repeated steady-state heartbeats across periodic disk flushes must not emit frames.
	for range 4 {
		time.Sleep(15 * time.Millisecond)
		if _, err := s.Exchange(context.Background(), cert, obs); err != nil {
			t.Fatal(err)
		}
	}
	select {
	case extra := <-frames:
		t.Fatalf("steady-state heartbeat emitted unexpected business frame: %s", extra)
	case <-time.After(80 * time.Millisecond):
	}
	cancel()
	<-done
}

func TestBusinessWatchLiveDeadlineReschedulesAndEmitsExpiry(t *testing.T) {
	s := store(t)
	s.businessStateCoalesce = 10 * time.Millisecond
	cert := glivela.Identity("deadline-node-cert")
	d := artifact(1)
	now := time.Now().UTC()
	s.mu.Lock()
	s.nodes[cert] = Node{
		ID:            "node-deadline",
		CertificateID: cert,
		Desired:       d,
		ReportedAt:    now.Add(-59850 * time.Millisecond),
		Receipt: &Observation{AppliedReceipt: glivela.AppliedReceipt{
			Revision: d.Revision, ConfigSHA256: d.ConfigSHA256, RuntimeReady: true,
		}},
	}
	s.mu.Unlock()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	frames := make(chan []byte, 8)
	done := make(chan error, 1)
	go func() {
		done <- s.watchBusinessWithScope(ctx, businessScopeState, func(payload []byte) error {
			if len(payload) == 0 {
				return nil
			}
			frames <- append([]byte(nil), payload...)
			return nil
		})
	}()

	var first BusinessInventory
	select {
	case raw := <-frames:
		if err := json.Unmarshal(raw, &first); err != nil || len(first.Runtimes) != 1 || !first.Runtimes[0].RuntimeReady {
			t.Fatalf("expected initial ready runtime, got %s (%v)", raw, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for initial snapshot")
	}

	// Advance heartbeat to ~59.65s ago before the first 1m deadline fires:
	// the first deadline must wake up, inspect live Store, emit 0 frames, and reschedule.
	s.mu.Lock()
	updated := s.nodes[cert]
	updated.ReportedAt = time.Now().UTC().Add(-59650 * time.Millisecond)
	s.nodes[cert] = updated
	s.mu.Unlock()

	// Wait past the original 150ms deadline; node is still fresh so no frame should arrive yet.
	select {
	case premature := <-frames:
		t.Fatalf("rescheduled deadline emitted premature frame: %s", premature)
	case <-time.After(220 * time.Millisecond):
	}

	// Once the rescheduled 1m deadline passes without another heartbeat, runtimeReady must flip false.
	select {
	case expiredRaw := <-frames:
		var expired BusinessInventory
		if err := json.Unmarshal(expiredRaw, &expired); err != nil || len(expired.Runtimes) != 1 || expired.Runtimes[0].RuntimeReady {
			t.Fatalf("expected runtimeReady=false after real expiry, got %s (%v)", expiredRaw, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for real expiry transition")
	}
	cancel()
	<-done
}

func TestBusinessWatchScopeParsing(t *testing.T) {
	if scope, ok := parseBusinessWatchQuery(""); !ok || scope != businessScopeLegacy {
		t.Fatalf("empty query = (%q, %t)", scope, ok)
	}
	if scope, ok := parseBusinessWatchQuery("scope=state"); !ok || scope != businessScopeState {
		t.Fatalf("scope=state = (%q, %t)", scope, ok)
	}
	if scope, ok := parseBusinessWatchQuery("scope=topology"); !ok || scope != businessScopeTopology {
		t.Fatalf("scope=topology = (%q, %t)", scope, ok)
	}
	for _, bad := range []string{"scope=", "scope=unknown", "scope=state&extra=1", "foo=bar"} {
		if _, ok := parseBusinessWatchQuery(bad); ok {
			t.Fatalf("expected invalid query %q to be rejected", bad)
		}
	}
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(businessScopeMetadataKey, "topology"))
	if scope, ok := parseBusinessWatchScopeMetadata(ctx); !ok || scope != businessScopeTopology {
		t.Fatalf("metadata topology = (%q, %t)", scope, ok)
	}
	badCtx := metadata.NewIncomingContext(context.Background(), metadata.Pairs(businessScopeMetadataKey, "invalid"))
	if _, ok := parseBusinessWatchScopeMetadata(badCtx); ok {
		t.Fatal("expected invalid metadata scope to be rejected")
	}
}

func TestBusinessWatchTopologyCompactTelemetryAndSettledIdle(t *testing.T) {
	d := routedEntryArtifact(t)
	base := d.Entry.Credentials[0]
	routeCred := d.Entry.Credentials[1]
	grant := d.Entry.Grants[0]
	endpoint := d.Entry.RealityEndpoints[0]

	now := time.Now().UTC()
	startedAt := now.Add(-10 * time.Minute).Format(time.RFC3339Nano)
	entryCert := glivela.Identity("entry-cert-topology-watch")

	s := store(t)
	s.businessStateCoalesce = 10 * time.Millisecond
	s.businessTelemetryInterval = 40 * time.Millisecond
	s.mu.Lock()
	s.nodes[entryCert] = Node{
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
				StartedAt: startedAt,
				SampledAt: now.Add(-2 * time.Second),
				Counters: map[string]TrafficCounter{
					base.Credential.ID:      {Upload: 10, Download: 20},
					routeCred.Credential.ID: {Upload: 100, Download: 200},
				},
			},
		},
	}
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
					Grants:      []glivela.RouteGrant{grant},
					Usage: []glivela.UsageMember{
						{CredentialID: base.Credential.ID, Active: true},
						{CredentialID: routeCred.Credential.ID, Active: true},
					},
				}},
			},
		},
	}
	s.mu.Unlock()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stateFrames := make(chan []byte, 8)
	topoFrames := make(chan []byte, 8)
	doneState := make(chan error, 1)
	doneTopo := make(chan error, 1)
	go func() {
		doneState <- s.watchBusinessWithScope(ctx, businessScopeState, func(p []byte) error {
			if len(p) > 0 {
				stateFrames <- append([]byte(nil), p...)
			}
			return nil
		})
	}()
	go func() {
		doneTopo <- s.watchBusinessWithScope(ctx, businessScopeTopology, func(p []byte) error {
			if len(p) > 0 {
				topoFrames <- append([]byte(nil), p...)
			}
			return nil
		})
	}()

	// Consume initial full snapshots on both streams.
	<-stateFrames
	<-topoFrames

	// Simulate pure traffic byte increment (telemetry-only signal).
	s.mu.Lock()
	node := s.nodes[entryCert]
	node.ReportedAt = time.Now().UTC()
	receipt := node.Receipt.clone()
	receipt.Traffic.SampledAt = time.Now().UTC()
	receipt.Traffic.Counters[routeCred.Credential.ID] = TrafficCounter{Upload: 500, Download: 900}
	node.Receipt = &receipt
	s.nodes[entryCert] = node
	s.signalBusinessTelemetryLocked()
	s.mu.Unlock()

	// Topology stream must receive a compact telemetry delta; state stream must stay silent.
	select {
	case raw := <-topoFrames:
		var evt businessTelemetryEvent
		if err := json.Unmarshal(raw, &evt); err != nil || evt.BusinessEventKind != "telemetry" || len(evt.Routes) != 1 || evt.Routes[0].ID != grant.ID || evt.Routes[0].TrafficSample == nil || evt.Routes[0].TrafficSample.UploadBytes != 500 || evt.Routes[0].SettledIdle {
			t.Fatalf("unexpected compact telemetry frame: %s (%v)", raw, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for compact telemetry frame")
	}
	select {
	case extra := <-stateFrames:
		t.Fatalf("state scope unexpectedly emitted telemetry frame: %s", extra)
	case <-time.After(80 * time.Millisecond):
	}

	// Next heartbeat advances SampledAt with unchanged counters (no signal emitted).
	s.mu.Lock()
	node = s.nodes[entryCert]
	node.ReportedAt = time.Now().UTC()
	settledReceipt := node.Receipt.clone()
	settledReceipt.Traffic.SampledAt = time.Now().UTC()
	node.Receipt = &settledReceipt
	s.nodes[entryCert] = node
	s.mu.Unlock()

	// Topology stream must emit ONE settledIdle frame, then remain silent.
	select {
	case raw := <-topoFrames:
		var evt businessTelemetryEvent
		if err := json.Unmarshal(raw, &evt); err != nil || evt.BusinessEventKind != "telemetry" || len(evt.Routes) != 1 || !evt.Routes[0].SettledIdle {
			t.Fatalf("expected settledIdle frame, got: %s (%v)", raw, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for settledIdle frame")
	}
	select {
	case extra := <-topoFrames:
		t.Fatalf("topology stream emitted unexpected frame after settling idle: %s", extra)
	case <-time.After(120 * time.Millisecond):
	}

	// Removing the settled route's sample via a state-only signal must emit cleared immediately.
	s.mu.Lock()
	node = s.nodes[entryCert]
	node.ReportedAt = time.Now().UTC()
	clearedReceipt := node.Receipt.clone()
	clearedReceipt.Traffic.SampledAt = time.Now().UTC()
	delete(clearedReceipt.Traffic.Counters, routeCred.Credential.ID)
	node.Receipt = &clearedReceipt
	s.nodes[entryCert] = node
	s.signalBusinessChangeLocked()
	s.mu.Unlock()

	select {
	case raw := <-topoFrames:
		var evt businessTelemetryEvent
		if err := json.Unmarshal(raw, &evt); err != nil || evt.BusinessEventKind != "telemetry" || len(evt.Routes) != 1 || evt.Routes[0].ID != grant.ID || !evt.Routes[0].Cleared {
			t.Fatalf("expected cleared telemetry frame after sample removal, got: %s (%v)", raw, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for cleared telemetry frame")
	}

	cancel()
	<-doneState
	<-doneTopo
}
