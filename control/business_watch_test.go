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
