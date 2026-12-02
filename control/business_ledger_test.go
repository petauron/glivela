package control

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	glivela "github.com/petauron/glivela"
)

func TestOwnedLedgerInMemoryArchiveMutationCannotReachDisk(t *testing.T) {
	s, _, _, _ := subscriptionFixture(t, false)
	before := businessBytes(t, s)
	// A caller must not make a shared-slice edit look like an unchanged archive.
	raw := s.business.material.RetainedSource
	for i, b := range raw {
		if b == 's' {
			raw[i] = 't'
			break
		}
	}
	next := s.business.material
	if err := s.saveOwnedBusinessLocked(next); err == nil || !s.business.faulted || !bytes.Equal(before, businessBytes(t, s)) {
		t.Fatal("shared archive mutation bypassed fingerprint fence", err)
	}
}

func TestFreshSingleHopTopologyEnrollsInitialEntry(t *testing.T) {
	raw, err := os.ReadFile("../docs/examples/first-entry-topology.json")
	if err != nil {
		t.Fatal(err)
	}
	var topology FreshBusiness
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err = decoder.Decode(&topology); err != nil || len(topology.Endpoints) != 1 {
		t.Fatal("invalid first entry example", err)
	}
	endpoint := &topology.Endpoints[0].Reality
	entryID := endpoint.EntryID
	fixture := entryArtifact(t, entryID, 1).Entry.RealityEndpoints[0]
	endpoint.ListenAddress = fixture.ListenAddress
	endpoint.ShortIDs = fixture.ShortIDs

	directory := filepath.Dir(store(t).path)
	if err = os.Chmod(directory, 0700); err != nil {
		t.Fatal(err)
	}
	key := bytes.Repeat([]byte{41}, 32)
	keyPath := filepath.Join(directory, "business.key")
	if err = os.WriteFile(keyPath, key, 0600); err != nil {
		t.Fatal(err)
	}
	if InitializeBusiness(directory, topology, key) == nil {
		t.Fatal("initialized an owned ledger with invalid REALITY keys")
	}
	endpoint.PrivateKey, endpoint.PublicKey = fixture.PrivateKey, fixture.PublicKey
	if err = InitializeBusiness(directory, topology, key); err != nil {
		t.Fatal("initialize example topology", err)
	}
	unlock, err := LockDirectory(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	s, err := OpenStore(filepath.Join(directory, "nodes.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err = s.LoadBusiness(keyPath); err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	certificate := glivela.Identity("initial entry certificate")
	if err = s.EnrollInitialEntry(entryID, certificate); err != nil {
		t.Fatal(err)
	}
	desired := s.nodes[certificate].Desired
	if desired.Entry == nil || desired.Validate() != nil || len(desired.Entry.Credentials) != 0 {
		t.Fatal("initial entry did not render without account credentials")
	}
	reportRuntime(t, s, certificate, desired)
	if err = s.EnrollInitialEntry(entryID, certificate); err != nil || s.nodes[certificate].Receipt == nil {
		t.Fatal("retry changed an already enrolled identity or cleared its receipt", err)
	}
	if s.EnrollInitialEntry(entryID, glivela.Identity("different entry certificate")) == nil {
		t.Fatal("initial enrollment replaced an existing certificate")
	}

	created, err := s.CreateAccount(context.Background(), "first-account", "First account", glivela.AccountPlan{Enabled: true}, []string{entryID})
	if err != nil || created.SubscriptionToken == "" {
		t.Fatal("create the first account", err)
	}
	reportRuntime(t, s, certificate, s.nodes[certificate].Desired)
	w := getSubscription(t, s, "/sub/"+created.SubscriptionToken, "")
	links, err := base64.StdEncoding.DecodeString(w.Body.String())
	if w.Code != 200 || err != nil || !bytes.HasPrefix(links, []byte("vless://")) {
		t.Fatal("the first account did not receive a single-hop VLESS node", w.Code, err)
	}
}
