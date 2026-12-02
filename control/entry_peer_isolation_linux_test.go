//go:build linux

package control

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
	"github.com/petauron/glivela/landing"
)

func requireEntryPeerNamespace(t *testing.T) {
	t.Helper()
	if os.Getenv("GLIVELA_KERNEL_FIREWALL_TEST") != "1" {
		t.Skip("isolated Linux firewall namespace required")
	}
	current, err := os.Readlink("/proc/self/ns/net")
	initial, initialErr := os.Readlink("/proc/1/ns/net")
	if err != nil || initialErr != nil || current == initial || os.Geteuid() != 0 {
		t.Fatal("refusing test outside a separate root network namespace")
	}
}

func startupPeerLinks(desired Desired, wrongEntry bool, requests *int) func() *landing.LinkChecker {
	return func() *landing.LinkChecker {
		return &landing.LinkChecker{HTTPClient: &http.Client{Transport: startupStatusTransport(func(r *http.Request) (*http.Response, error) {
			*requests++
			var value any
			if r.URL.Path == "/localapi/v0/ping" {
				address := r.URL.Query().Get("ip")
				value = map[string]any{"IP": address, "NodeIP": address, "Endpoint": "203.0.113.8:41641"}
			} else {
				source := *desired.EntryNetwork.Source
				if wrongEntry {
					source.PublicKey = "nodekey:replacement"
				}
				peers := map[string]any{}
				for _, p := range desired.EntryNetwork.Peers {
					peers[p.EgressID] = map[string]any{"ID": p.Identity.ID, "PublicKey": p.Identity.PublicKey, "TailscaleIPs": []string{p.Identity.Address}, "Online": true}
				}
				value = map[string]any{"BackendState": "Running", "Self": map[string]any{"ID": source.ID, "PublicKey": source.PublicKey, "TailscaleIPs": []string{source.Address}}, "Peer": peers}
			}
			body, err := json.Marshal(value)
			if err != nil {
				return nil, err
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(body)), Header: make(http.Header)}, nil
		})}}
	}
}

func cleanupStartupGates(t *testing.T, gates []*landing.TrafficGate) {
	t.Helper()
	t.Cleanup(func() {
		for _, gate := range gates {
			if gate.Verify(context.Background()) == nil {
				if err := gate.Block(context.Background()); err != nil {
					t.Error(err)
				}
			}
			if err := gate.Remove(context.Background()); err != nil {
				t.Error(err)
			}
		}
	})
}

// Real nftables policies in an isolated namespace; only the enrolled identity
// service and HTTPS observations are fixtures. No production route is used.
func TestEntryStartupPeerIsolation(t *testing.T) {
	requireEntryPeerNamespace(t)
	for _, mode := range []string{"one-blocked", "all-blocked", "entry-identity", "entry-process"} {
		t.Run(mode, func(t *testing.T) {
			desired := routedEntryArtifact(t)
			plan, network := *desired.Entry, desired.EntryNetwork.clone()
			plan.Peers = append(plan.Peers, glivela.RoutePeer{EgressID: "landing-second", Address: "100.64.0.4", Port: 1080, ExitFamily: glivela.EgressIPv4Only})
			network.Peers = append(network.Peers, EntryPeer{EgressID: "landing-second", Identity: landing.PeerIdentity{ID: "landing-second-mesh", PublicKey: "nodekey:second", Address: "100.64.0.4"}, Target: "https://probe.example.test/exit", ExpectedExit: "1.1.1.1"})
			var err error
			desired, err = NewEntryDesired(plan, network)
			if err != nil {
				t.Fatal(err)
			}
			var gates []*landing.TrafficGate
			for _, p := range network.Peers {
				gate, err := landing.NewHostGate(p.Identity, 12346, desired.Revision)
				if err != nil {
					t.Fatal(err)
				}
				gates = append(gates, gate)
			}
			cleanupStartupGates(t, gates)
			requests, probes := 0, 0
			ready := func(context.Context, Desired) error {
				if mode == "entry-process" {
					return errors.New("entry process unavailable")
				}
				return nil
			}
			monitors := &entryMonitors{}
			err = monitors.start(context.Background(), desired, gates, "entry-example", ready, startupPeerLinks(desired, mode == "entry-identity", &requests), func(_ context.Context, p RouteProbe) (RouteProbeResult, error) {
				probes++
				if p.LandingID == "landing-example" || mode == "all-blocked" {
					return RouteProbeResult{}, errors.New("landing unavailable")
				}
				return RouteProbeResult{Passed: true, ObservedExit: p.ExpectedExit}, nil
			})
			if mode == "entry-identity" || mode == "entry-process" {
				if err == nil || monitors.verify(desired) == nil {
					t.Fatal("entry identity/process failure was accepted")
				}
				return
			}
			if err != nil || probes != 2 || monitors.verify(desired) != nil {
				t.Fatalf("landing failure rejected entry or skipped another peer: %v, probes=%d", err, probes)
			}
			health := monitors.health(desired)
			if validateEntryHealth(desired, health) != nil || health.Peers["landing-example"].Status.State != "blocked" || gates[0].Verify(context.Background()) != nil {
				t.Fatal("failed peer lost its closed policy or truthful observation")
			}
			if mode == "one-blocked" && (health.Peers["landing-second"].Status.State != "healthy" || gates[1].Verify(context.Background()) == nil) {
				t.Fatal("healthy peer was blocked by a different landing")
			}
			if mode == "all-blocked" && (health.Peers["landing-second"].Status.State != "blocked" || gates[1].Verify(context.Background()) != nil) {
				t.Fatal("unavailable landing was falsely accepted")
			}
		})
	}
}

type unavailableEntryLink struct{}

func (unavailableEntryLink) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, errors.New("anonymous private link unavailable")
}

type entryKernelDriver struct {
	*driverFixture
	gid            uint32
	monitors       entryMonitors
	readiness      entryReadiness
	links          func() *landing.LinkChecker
	readinessProbe func(context.Context, Desired) error
}

func (d *entryKernelDriver) gates(desired Desired) ([]*landing.TrafficGate, error) {
	if desired.Entry == nil || desired.EntryNetwork == nil {
		return nil, errors.New("entry desired required")
	}
	var gates []*landing.TrafficGate
	for _, peer := range desired.EntryNetwork.Peers {
		transport := glivela.PrivateTransport{}
		for _, route := range desired.Entry.Peers {
			if route.PeerKey() == peer.PeerKey() {
				transport = route.Transport
			}
		}
		gate, err := landing.NewHostGate(peer.Identity, d.gid, desired.Revision, transport)
		if err != nil {
			return nil, err
		}
		gates = append(gates, gate)
	}
	return gates, nil
}

func (d *entryKernelDriver) warmup(ctx context.Context, desired Desired) error {
	return d.readiness.check(ctx, func() (string, error) {
		if !d.running {
			return "", errors.New("entry process unavailable")
		}
		return fmt.Sprintf("%d:%s:%d", d.starts, desired.ConfigSHA256, desired.Revision), nil
	}, func(ctx context.Context) error {
		gates, err := d.gates(desired)
		if err != nil {
			return err
		}
		if d.readinessProbe != nil {
			if err := d.readinessProbe(ctx, desired); err != nil {
				return err
			}
		}
		id, err := entryPlanIdentity(*desired.Entry)
		if err != nil {
			return err
		}
		ready := func(context.Context, Desired) error {
			if !d.running {
				return errors.New("entry process unavailable")
			}
			return nil
		}
		return d.monitors.start(ctx, desired, gates, id, ready, d.links)
	})
}

func (d *entryKernelDriver) Activate(ctx context.Context, desired Desired, previous *Desired) (result error) {
	resume := previous != nil && bytes.Equal(previous.Config, desired.Config) && sameEntryTransport(previous.EntryNetwork, desired.EntryNetwork) && d.running
	d.readiness.reset()
	if err := d.monitors.close(ctx); err != nil {
		return err
	}
	if !resume {
		if err := d.driverFixture.Stop(ctx, desired); err != nil {
			return err
		}
	}
	gates, err := d.gates(desired)
	if err != nil {
		return err
	}
	for _, gate := range gates {
		if err := gate.Install(ctx); err != nil {
			return err
		}
	}
	if !resume {
		if err := d.driverFixture.Activate(ctx, desired, previous); err != nil {
			return err
		}
	}
	defer func() {
		if result != nil {
			cleanup, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			result = errors.Join(result, d.Stop(cleanup, desired))
		}
	}()
	return d.warmup(ctx, desired)
}

func (d *entryKernelDriver) Stop(ctx context.Context, desired Desired) error {
	if err := d.monitors.close(ctx); err != nil {
		return err
	}
	gates, err := d.gates(desired)
	if err != nil {
		return err
	}
	for _, gate := range gates {
		if err := gate.Install(ctx); err != nil {
			return err
		}
	}
	return d.driverFixture.Stop(ctx, desired)
}

func (d *entryKernelDriver) Healthy(ctx context.Context, desired Desired) error {
	if err := d.driverFixture.Healthy(ctx, desired); err != nil {
		return err
	}
	if err := d.monitors.verify(desired); err != nil {
		return err
	}
	return d.warmup(ctx, desired)
}

func (d *entryKernelDriver) EntryHealth(desired Desired) *EntryHealthReport {
	return d.monitors.health(desired)
}

func (d *entryKernelDriver) Close(ctx context.Context) error {
	return d.monitors.close(ctx)
}

func TestEntryDirectReadinessWithUnavailableLanding(t *testing.T) {
	requireEntryPeerNamespace(t)
	runtime, worker := nativeFixture(t)
	requests, directChecks := 0, 0
	desired := withRoutedEntry(t, entryArtifact(t, "entry-example", 1))
	driver := &entryKernelDriver{
		driverFixture:  worker,
		gid:            12346,
		links:          startupPeerLinks(desired, false, &requests),
		readinessProbe: func(context.Context, Desired) error { directChecks++; return nil },
	}
	runtime.Driver = driver
	defer driver.Close(context.Background())
	// There is no route to the synthetic landing in this fresh namespace, so
	// its actual SOCKS connect fails while direct entry readiness stays up.
	if err := runtime.Apply(context.Background(), desired); err != nil {
		t.Fatal("failed landing prevented direct activation", err)
	}
	gates, err := driver.gates(desired)
	if err != nil {
		t.Fatal(err)
	}
	cleanupStartupGates(t, gates)
	health := driver.EntryHealth(desired)
	if worker.starts != 1 || worker.stops != 1 || directChecks != 1 || validateEntryHealth(desired, health) != nil || health.Peers["landing-example"].Status.State != "blocked" {
		t.Fatal("entry did not retain a ready worker and blocked landing")
	}
	previousRequests := requests
	if err := driver.Healthy(context.Background(), desired); err != nil || directChecks != 1 || requests != previousRequests || gates[0].Verify(context.Background()) != nil {
		t.Fatal("runtime health repeated startup probes or opened the failed landing", err)
	}
}

// The nftables policy is real in an isolated namespace. Worker lifecycle and
// the private network API are simulated.
func TestKernelEntryBlockedPeerAndNodeResume(t *testing.T) {
	if os.Getenv("GLIVELA_ENTRY_RUNTIME_KERNEL_TEST") != "1" {
		t.Skip("isolated Linux namespace required")
	}
	current, err := os.Readlink("/proc/self/ns/net")
	initial, initialErr := os.Readlink("/proc/1/ns/net")
	if err != nil || initialErr != nil || current == initial || os.Geteuid() != 0 {
		t.Fatal("refusing test outside a separate root network namespace")
	}
	r, worker := nativeFixture(t)
	desired := withRoutedEntry(t, entryArtifact(t, "entry-example", 1))
	d := &entryKernelDriver{
		driverFixture: worker,
		gid:           12346,
		links: func() *landing.LinkChecker {
			return &landing.LinkChecker{HTTPClient: &http.Client{Transport: unavailableEntryLink{}}}
		},
		readinessProbe: func(context.Context, Desired) error { return nil },
	}
	r.Driver = d
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	defer d.Close(context.Background())
	gates, err := d.gates(desired)
	if err != nil {
		t.Fatal(err)
	}
	cleanupStartupGates(t, gates)
	if err := r.Apply(ctx, desired); err == nil {
		t.Fatal("startup succeeded without private route proof")
	}
	if worker.starts != 1 || worker.stops < 2 || worker.running {
		t.Fatal("failed startup left worker running")
	}
	for _, gate := range gates {
		if err := gate.Verify(ctx); err != nil {
			t.Fatal("failed startup lost closed fence", err)
		}
	}
	for range 3 {
		receipt, err := r.Inspect(ctx)
		if err == nil && receipt.RuntimeReady {
			t.Fatal("failed startup became ready")
		}
	}
	// Separately retain unchanged native worker resume coverage.
	native, running := nativeFixture(t)
	want := entryArtifact(t, "entry-example", 1)
	driver := &entryKernelDriver{
		driverFixture:  running,
		gid:            12346,
		readinessProbe: func(context.Context, Desired) error { return nil },
	}
	native.Driver = driver
	if err := native.Apply(ctx, want); err != nil {
		t.Fatal(err)
	}
	stopsBeforeResume := running.stops
	if err := driver.Close(ctx); err != nil {
		t.Fatal(err)
	}
	resumed := &entryKernelDriver{
		driverFixture:  running,
		gid:            12346,
		readinessProbe: driver.readinessProbe,
	}
	defer resumed.Close(context.Background())
	restarted := &NativeRuntime{Directory: native.Directory, Driver: resumed}
	if err := restarted.Recover(ctx); err != nil {
		t.Fatal(err)
	}
	if running.starts != 1 || running.stops != stopsBeforeResume {
		t.Fatal("unchanged native resume restarted worker")
	}
}
