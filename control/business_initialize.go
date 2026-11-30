package control

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/google/uuid"
	glivela "github.com/petauron/glivela"
)

// FreshBusiness contains only newly configured topology. Accounts and credentials
// are created through the ordinary management APIs after initialization.
type FreshBusiness struct {
	Endpoints  []glivela.ImportEndpoint `json:"endpoints"`
	References glivela.ImportReferences `json:"references"`
}

// InitializeBusiness is an offline, one-time operation. It never imports a
// legacy archive and never recreates a missing live ledger after an intent exists.
func InitializeBusiness(directory string, topology FreshBusiness, storageKey []byte) error {
	unlock, err := LockDirectory(directory)
	if err != nil {
		return err
	}
	defer unlock()
	if len(storageKey) != 32 {
		return errors.New("control: 256-bit storage key required")
	}
	if started, checkErr := businessAdoptionStarted(directory); checkErr != nil || started {
		return errors.New("control: initialization requires a fresh business directory; existing state retained")
	}
	for _, name := range []string{"business.json", "business.pending.json", "business.adoption.json", "business.nodes.applied.json"} {
		if _, err := os.Lstat(filepath.Join(directory, name)); !errors.Is(err, os.ErrNotExist) {
			return errors.New("control: initialization requires a fresh business directory; existing state retained")
		}
	}
	store, err := OpenStore(filepath.Join(directory, "nodes.json"))
	if err != nil {
		return err
	}
	if len(store.nodes) != 0 {
		return errors.New("control: initialize business before enrolling nodes")
	}
	// An initialized topology has no applied observations, consumed traffic or
	// migration binding. Those values must come from actual runtime reporting.
	for _, e := range topology.Endpoints {
		if e.UsedBytes != 0 || e.AppliedRevision != 0 || e.HistoricalHealthy || e.Retired || e.LegacyRetired || e.RuntimeCertificateID != "" || e.RuntimeConfigSHA256 != "" || e.PreviousStatus != "pending" || e.DesiredRevision != 1 {
			return errors.New("control: fresh endpoints must not contain imported runtime state")
		}
		if e.VLESSEnabled {
			if _, err := entryPlanIdentity(glivela.XrayPlan{RealityEndpoints: []glivela.RealityEndpoint{e.Reality}}); err != nil {
				return errors.New("control: fresh VLESS endpoint requires matching REALITY keys")
			}
			if !validFreshEndpointTarget(e) {
				return errors.New("control: fresh VLESS endpoint requires a valid REALITY target")
			}
		}
	}
	raw, err := json.Marshal(topology)
	if err != nil {
		return err
	}
	defer clear(raw)
	origin := nodeStateHash(raw)
	id, err := uuid.NewRandom()
	if err != nil {
		return err
	}
	snapshot := id.String()
	header, err := json.Marshal(struct {
		Version      int    `json:"version"`
		Origin       string `json:"origin"`
		SnapshotID   string `json:"snapshotId"`
		SourceSHA256 string `json:"sourceSha256"`
	}{1, "native", snapshot, origin})
	if err != nil {
		return err
	}
	plan, err := glivela.PlanImport(nil)
	if err != nil {
		return err
	}
	material := glivela.ImportMaterial{
		ServerTransportVersion: glivela.CurrentServerTransportVersion,
		SourceSHA256:           origin, RetainedSource: header, Endpoints: topology.Endpoints,
		References: topology.References, Plan: plan,
		SubscriptionTokens: map[string]string{}, ProtocolSecrets: map[string]string{}, HysteriaSecrets: map[string]string{},
		ResetSchedules: map[string]glivela.ImportResetSchedule{}, TrafficCounters: map[string]glivela.ImportTrafficCounters{},
		Ownership: &glivela.BusinessOwnership{Origin: "native", SourceSHA256: origin, CaptureSHA256: origin, CapturedAt: time.Now().UTC().Format(time.RFC3339Nano)},
	}
	sealed, err := glivela.SealImportMaterial(material, storageKey, snapshot)
	if err != nil {
		return err
	}
	checkpoint, err := json.Marshal(stagedImport{Version: 1, SnapshotID: snapshot, Sealed: sealed})
	if err != nil {
		return err
	}
	intent, err := json.Marshal(businessAdoptionIntent{Version: 1, SnapshotID: snapshot, SourceSHA256: origin, CaptureSHA256: origin})
	if err != nil {
		return err
	}
	if err := writeNewBusinessFile(directory, "business.adoption.json", intent); err != nil {
		return err
	}
	return writeNewBusinessFile(directory, "business.json", checkpoint)
}

// EnrollInitialEntry builds a credential-free single-hop plan from the owned
// topology. The caller must hold the offline controller directory lease.
func (s *Store) EnrollInitialEntry(entryID, certificateID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !glivela.ValidIdentifier(entryID) || !glivela.ValidIdentity(certificateID) {
		return errors.New("control: invalid initial entry identity")
	}
	if s.business == nil || s.business.faulted || s.business.material.Ownership == nil || s.business.material.Ownership.Origin != "native" {
		return errors.New("control: initialize and activate a fresh controller before enrolling its initial entry")
	}
	if s.entryRetiredLocked(entryID) {
		return errors.New("control: initial entry is retired")
	}
	for _, node := range s.nodes {
		if node.ID == entryID {
			if node.CertificateID == certificateID && node.Desired.Entry != nil {
				return nil
			}
			return errors.New("control: initial entry cannot replace an enrolled node identity")
		}
	}
	material := s.business.material
	if len(material.Plan.Accounts) != 0 {
		return errors.New("control: initial entry enrollment must precede account creation")
	}
	for _, endpoint := range material.Endpoints {
		if endpoint.Reality.EntryID != entryID {
			continue
		}
		if !endpoint.VLESSEnabled || endpoint.HysteriaEnabled || !endpoint.QuotaAppliedEnabled || !validFreshEndpointTarget(endpoint) {
			return errors.New("control: initial entry requires an enabled VLESS endpoint with a valid REALITY target")
		}
		desired, err := NewEntryDesired(glivela.XrayPlan{
			Revision:         1,
			NativeEgress:     glivela.EgressAuto,
			RealityEndpoints: []glivela.RealityEndpoint{pinnedImportedReality(endpoint)},
		}, EntryNetwork{})
		if err != nil {
			return err
		}
		return s.putLocked(Node{ID: entryID, CertificateID: certificateID, Desired: desired}, "")
	}
	return errors.New("control: initial entry ID not found in the initialized topology")
}
