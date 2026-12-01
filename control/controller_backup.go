package control

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"time"

	glivela "github.com/petauron/glivela"
)

const controllerBackupLimit = 192 << 20
const controllerBackupContext = "glivela-controller-backup-v1"

// Only controller data is included. The independently held business key and
// installation TLS credentials must remain in their private managed storage.
// The two owned slots bound disk growth; migration/upgrade backups are untouched.
type controllerBackup struct {
	Version   int                        `json:"version"`
	CreatedAt time.Time                  `json:"createdAt"`
	Files     map[string]json.RawMessage `json:"files"`
}

func privateBackupBytes(path string) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > controllerBackupLimit {
		return nil, errors.New("control: unsafe controller backup file")
	}
	return os.ReadFile(path)
}

func controllerBackupCipher(key []byte) (cipher.AEAD, error) {
	if len(key) != 32 {
		return nil, errors.New("control: controller backup key required")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func openControllerBackup(raw, key []byte) (controllerBackup, error) {
	var value controllerBackup
	aead, err := controllerBackupCipher(key)
	if err != nil || len(raw) > controllerBackupLimit {
		return value, errors.New("control: invalid controller backup")
	}
	plain, err := aead.Open(nil, nil, raw, []byte(controllerBackupContext))
	if err != nil {
		return value, errors.New("control: controller backup authentication failed")
	}
	defer clear(plain)
	if decode(bytes.NewReader(plain), &value) != nil || (value.Version != 1 && value.Version != 2) || value.CreatedAt.IsZero() || value.CreatedAt.After(time.Now().Add(5*time.Minute)) || len(value.Files) < 3 || len(value.Files) > 9 {
		return controllerBackup{}, errors.New("control: invalid controller backup contents")
	}
	for _, name := range []string{"nodes.json", "business.adoption.json"} {
		if !json.Valid(value.Files[name]) {
			return controllerBackup{}, errors.New("control: incomplete controller backup")
		}
	}
	if _, ok := value.Files["availability.json"]; ok {
		var availability availabilityState
		if decode(bytes.NewReader(value.Files["availability.json"]), &availability) != nil || availability.validate() != nil {
			return controllerBackup{}, errors.New("control: invalid availability backup")
		}
	}
	if value.Version == 1 {
		var ledger stagedImport
		if decode(bytes.NewReader(value.Files["business.json"]), &ledger) != nil {
			return controllerBackup{}, errors.New("control: invalid backup ledger")
		}
		if ledger.Version == 2 && !json.Valid(value.Files[businessArchiveFile]) {
			return controllerBackup{}, errors.New("control: missing backup archive")
		}
	} else {
		var database []byte
		if json.Unmarshal(value.Files[businessSQLiteFile], &database) != nil || !bytes.HasPrefix(database, []byte("SQLite format 3\x00")) {
			return controllerBackup{}, errors.New("control: missing SQLite backup")
		}
	}
	for name := range value.Files {
		switch name {
		case "nodes.json", "business.adoption.json", "availability.json", "quality.json", subscriptionNamesFile, hostBindingsFile:
		case "business.json", businessArchiveFile:
			if value.Version == 1 {
				continue
			}
			return controllerBackup{}, errors.New("control: legacy file in SQLite backup")
		case businessSQLiteFile, socketCutoversFile:
			if value.Version == 2 {
				continue
			}
			return controllerBackup{}, errors.New("control: SQLite file in legacy backup")
		default:
			return controllerBackup{}, errors.New("control: unknown backup file")
		}
	}
	if raw, ok := value.Files[hostBindingsFile]; ok {
		var state hostBindingState
		if decode(bytes.NewReader(raw), &state) != nil || state.validate() != nil {
			return controllerBackup{}, errors.New("control: invalid host binding backup")
		}
	}
	if raw, ok := value.Files[subscriptionNamesFile]; ok {
		if _, err := parseSubscriptionPresentation(raw); err != nil {
			return controllerBackup{}, err
		}
	}
	if raw, ok := value.Files["quality.json"]; ok {
		var h QualityHistory
		if json.Unmarshal(raw, &h) != nil || h.validate() != nil {
			return controllerBackup{}, errors.New("control: invalid quality backup")
		}
	}
	return value, nil
}

func (s *Store) BackupController(now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.business == nil {
		return nil
	} // Transport-only installations have no owned business data.
	if s.business.faulted || s.business.material.Ownership == nil {
		return errors.New("control: business state requires recovery before backup")
	}
	key, err := readBusinessKey(s.business.keyPath)
	if err != nil {
		return err
	}
	defer clear(key)
	directory := filepath.Dir(s.path)
	material := s.business.material
	value := controllerBackup{Version: 1, CreatedAt: now.UTC(), Files: map[string]json.RawMessage{}}
	if database := s.business.sqlite; database != nil {
		intent, err := readBusinessAdoptionIntent(directory)
		if err != nil || !database.matchesIntent(intent, material) || sha256.Sum256(key) != s.business.keySHA256 {
			return errors.New("control: SQLite backup source changed")
		}
		raw, err := database.backup(key)
		if err != nil {
			return err
		}
		value.Version = 2
		value.Files[businessSQLiteFile], err = json.Marshal(raw)
		if err != nil {
			return err
		}
		socketPath := filepath.Join(directory, socketCutoversFile)
		if _, err := os.Lstat(socketPath); err == nil {
			raw, err := privateBackupBytes(socketPath)
			if err != nil {
				return err
			}
			value.Files[socketCutoversFile] = raw
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	} else {
		observed, snapshot, err := readOwnedBusiness(directory, key)
		observedMaterial, observedErr := json.Marshal(observed)
		expectedMaterial, expectedErr := json.Marshal(material)
		if err != nil || observedErr != nil || expectedErr != nil || snapshot != s.business.snapshotID || !bytes.Equal(observedMaterial, expectedMaterial) {
			return errors.New("control: controller backup source changed")
		}
	}
	if len(s.hostBindings) > 0 {
		var bindings hostBindingState
		path := filepath.Join(directory, hostBindingsFile)
		if readControlState(path, &bindings) != nil || bindings.validate() != nil || !reflect.DeepEqual(bindings.Bindings, s.hostBindings) {
			return errors.New("control: host bindings changed before backup")
		}
		raw, err := privateBackupBytes(path)
		if err != nil {
			return err
		}
		value.Files[hostBindingsFile] = raw
	}
	names, err := loadSubscriptionPresentation(directory, material)
	if err != nil || !reflect.DeepEqual(names.Names, s.subscriptionNames) || !reflect.DeepEqual(names.Landings, s.subscriptionLandings) {
		return errors.New("control: issued names changed before backup")
	}
	if len(names.Names)+len(names.Landings) > 0 {
		raw, err := privateBackupBytes(filepath.Join(directory, subscriptionNamesFile))
		if err != nil {
			return err
		}
		observed, err := parseSubscriptionPresentation(raw)
		if err != nil || !reflect.DeepEqual(observed, names) {
			return errors.New("control: issued names changed during backup")
		}
		value.Files[subscriptionNamesFile] = raw
	}
	if s.nodesDirty {
		if err := s.commit(s.nodes); err != nil {
			return err
		}
	}
	availabilityRaw, err := json.Marshal(s.availability)
	if err != nil || s.availability.validate() != nil {
		return errors.New("control: invalid availability backup source")
	}
	value.Files["availability.json"] = availabilityRaw
	quality, err := s.qualityLocked()
	if err != nil {
		return err
	}
	qualityRaw, err := json.Marshal(quality)
	if err != nil {
		return err
	}
	value.Files["quality.json"] = qualityRaw
	for _, name := range []string{"nodes.json", "business.adoption.json"} {
		path := filepath.Join(directory, name)
		if name == "nodes.json" {
			path = s.path
		}
		if name == "nodes.json" && len(s.nodes) == 0 {
			if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
				value.Files[name] = json.RawMessage("[]")
				continue
			}
		}
		raw, err := privateBackupBytes(path)
		if err != nil {
			return err
		}
		value.Files[name] = raw
	}
	if value.Version == 1 {
		raw, err := privateBackupBytes(filepath.Join(directory, "business.json"))
		if err != nil {
			return err
		}
		value.Files["business.json"] = raw
		var liveEnvelope stagedImport
		if decode(bytes.NewReader(value.Files["business.json"]), &liveEnvelope) != nil {
			return errors.New("control: invalid live ledger backup")
		}
		if liveEnvelope.Version == 2 {
			archiveRaw, archiveErr := readLedgerArchive(directory, liveEnvelope.ArchiveSHA256)
			if archiveErr != nil {
				return archiveErr
			}
			value.Files[businessArchiveFile] = archiveRaw
		}
		if _, _, err := decodeDetachedBusinessCheckpoint(value.Files["business.json"], value.Files[businessArchiveFile], key); err != nil {
			return err
		}
	}
	var nodes []Node
	if json.Unmarshal(value.Files["nodes.json"], &nodes) != nil {
		return errors.New("control: invalid controller node snapshot")
	}
	observed := map[string]Node{}
	for _, node := range nodes {
		observed[node.CertificateID] = node
	}
	if len(observed) != len(nodes) || len(observed) != len(s.nodes) {
		return errors.New("control: controller node snapshot differs")
	}
	for certificate, node := range observed {
		expected, exists := s.nodes[certificate]
		expectedRaw, expectedErr := json.Marshal(expected)
		observedRaw, observedErr := json.Marshal(node)
		if !exists || expectedErr != nil || observedErr != nil {
			return errors.New("control: controller node snapshot differs")
		}
		if bytes.Equal(expectedRaw, observedRaw) {
			continue
		}
		// Startup discards invalidated probe caches without changing the saved
		// authoritative node. Accept only that same validated transformation;
		// the backup retains the original bytes as historical evidence.
		normalized, normalizeErr := normalizeStoredRouteChecks(node)
		normalizedRaw, marshalErr := json.Marshal(normalized)
		if normalizeErr != nil || marshalErr != nil || !bytes.Equal(expectedRaw, normalizedRaw) {
			return errors.New("control: controller node snapshot differs")
		}
	}
	plain, err := json.Marshal(value)
	if err != nil || len(plain) > controllerBackupLimit-64 {
		return errors.New("control: controller backup size limit")
	}
	defer clear(plain)
	aead, err := controllerBackupCipher(key)
	if err != nil {
		return err
	}
	sealed := aead.Seal(nil, nil, plain, []byte(controllerBackupContext))
	name := "controller-backup-" + strconv.FormatInt(now.UTC().Unix()/3600%2, 10) + ".gcm"
	path := filepath.Join(directory, name)
	if _, err := os.Lstat(path); err == nil {
		previous, err := privateBackupBytes(path)
		if err != nil {
			return err
		}
		if _, err := openControllerBackup(previous, key); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := replacePrivate(directory, name, sealed); err != nil {
		return err
	}
	readback, err := privateBackupBytes(path)
	if err != nil || !bytes.Equal(readback, sealed) {
		return errors.New("control: controller backup readback differs")
	}
	if _, err := openControllerBackup(readback, key); err != nil {
		return err
	}
	return nil
}

func (s *Store) RunControllerBackups(ctx context.Context, report func(error)) {
	timer := time.NewTicker(time.Hour)
	defer timer.Stop()
	for {
		if ctx.Err() != nil {
			return
		}
		if err := s.BackupController(time.Now()); err != nil && report != nil {
			report(err)
		}
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
	}
}

// RestoreControllerBackup never overwrites a running controller or changes
// its configured directory. Partial destinations remain private evidence for
// operator review. Activation is a separate, stopped-controller operation.
func RestoreControllerBackup(source, keyPath, destination string) error {
	return restoreControllerBackup(source, keyPath, destination, false)
}

func validateControllerDestination(destination string) error {
	if !filepath.IsAbs(destination) || filepath.Clean(destination) != destination {
		return errors.New("control: new absolute restore directory required")
	}
	parent, err := os.Lstat(filepath.Dir(destination))
	if err != nil || !parent.IsDir() || parent.Mode()&os.ModeSymlink != 0 || parent.Mode().Perm()&0077 != 0 {
		return errors.New("control: private restore parent required")
	}
	for directory := filepath.Dir(destination); directory != "/"; directory = filepath.Dir(directory) {
		info, err := os.Lstat(directory)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return errors.New("control: unsafe restore directory")
		}
	}
	return nil
}

func restoreControllerBackup(source, keyPath, destination string, allowLegacy bool) error {
	if err := validateControllerDestination(destination); err != nil {
		return err
	}
	key, err := readBusinessKey(keyPath)
	if err != nil {
		return err
	}
	defer clear(key)
	raw, err := privateBackupBytes(source)
	if err != nil {
		return err
	}
	value, err := openControllerBackup(raw, key)
	if err != nil {
		return err
	}
	var staged stagedImport
	var material glivela.ImportMaterial
	var database []byte
	if value.Version == 1 {
		if !allowLegacy {
			return errors.New("control: restore the legacy backup using its matching release before migrating to SQLite")
		}
		if decode(bytes.NewReader(value.Files["business.json"]), &staged) != nil || !glivela.ValidIdentifier(staged.SnapshotID) {
			return errors.New("control: invalid backup business identity")
		}
		material, _, err = decodeDetachedBusinessCheckpoint(value.Files["business.json"], value.Files[businessArchiveFile], key)
	} else {
		err = json.Unmarshal(value.Files[businessSQLiteFile], &database)
		if err == nil {
			material, err = inspectSQLiteBackup(filepath.Dir(destination), value.Files["business.adoption.json"], database, key)
		}
	}
	if err != nil {
		return err
	}
	// Runtime observations are caches, not restored proof of a live process.
	// Retain original evidence in the encrypted snapshot, but require fresh
	// authenticated node/route observations before publishing restored routes.
	var nodes []Node
	if json.Unmarshal(value.Files["nodes.json"], &nodes) != nil {
		return errors.New("control: invalid restored node inventory")
	}
	byCertificate := make(map[string]Node, len(nodes))
	for _, node := range nodes {
		if err := validateSupportedEntry(node.Desired); err != nil {
			return err
		}
		if node.TransportPrevious != nil {
			if err := validateSupportedEntry(*node.TransportPrevious); err != nil {
				return err
			}
		}
		byCertificate[node.CertificateID] = node
	}
	if err := validateSupportedForwarding(material, byCertificate); err != nil {
		return err
	}
	now := time.Now().UTC()
	for i := range nodes {
		nodes[i].Receipt = nil
		nodes[i].ReportedAt = time.Time{}
		advanceEntryHealthBarrier(&nodes[i].EntryHealthBarrierAt, now)
		// Checks are issued runtime challenges, not configuration or history.
		// An unissued zero timestamp is invalid persisted state; discard the
		// cached challenges so reconciliation issues fresh ones after recovery.
		nodes[i].Checks = nil
	}
	value.Files["nodes.json"], err = json.Marshal(nodes)
	if err != nil {
		return err
	}
	if err := os.Mkdir(destination, 0700); err != nil {
		return err
	}
	if raw, ok := value.Files["quality.json"]; ok {
		var h QualityHistory
		if json.Unmarshal(raw, &h) != nil || h.validate() != nil {
			return errors.New("control: invalid quality restore")
		}
		for i := range h.Checks {
			v := &h.Checks[i]
			if v.State == "pending" || v.State == "running" {
				v.State = "failed"
				v.Error = "interrupted"
				v.Certificate = ""
				v.Revision = 0
				v.ExpiresAt = time.Time{}
			}
		}
		if h.Batch != nil {
			for i := range h.Batch.Items {
				if item := &h.Batch.Items[i]; item.active() {
					item.finish("failed", "interrupted")
				}
			}
		}
		raw, err = json.Marshal(h)
		if err != nil {
			return err
		}
		value.Files["quality.json"] = raw
	}
	names := []string{"business.adoption.json", "nodes.json"}
	if value.Version == 1 {
		names = append(names, "business.json")
	} else {
		if err := writeNewBusinessFile(destination, businessSQLiteFile, database); err != nil {
			return err
		}
		if _, ok := value.Files[socketCutoversFile]; ok {
			names = append(names, socketCutoversFile)
		}
	}
	if archive, ok := value.Files[businessArchiveFile]; ok {
		// The logical backup slot restores to the digest-selected live name.
		name := businessArchiveName(staged.ArchiveSHA256)
		if !glivela.ValidIdentity(staged.ArchiveSHA256) {
			return errors.New("control: invalid restored archive reference")
		}
		value.Files[name] = archive
		names = append([]string{name}, names...)
	}
	if _, ok := value.Files["availability.json"]; ok {
		names = append(names, "availability.json")
	}
	if _, ok := value.Files["quality.json"]; ok {
		names = append(names, "quality.json")
	}
	if _, ok := value.Files[subscriptionNamesFile]; ok {
		names = append(names, subscriptionNamesFile)
	}
	if _, ok := value.Files[hostBindingsFile]; ok {
		names = append(names, hostBindingsFile)
	}
	for _, name := range names {
		if err := writeNewBusinessFile(destination, name, value.Files[name]); err != nil {
			return err
		}
	}
	store, err := OpenStore(filepath.Join(destination, "nodes.json"))
	if err != nil {
		return err
	}
	defer store.Close()
	return store.loadBusiness(keyPath, allowLegacy)
}

// Inspect a known-consistent copy without opening a second live DB connection.
func inspectSQLiteBackup(parent string, intent, database, key []byte) (glivela.ImportMaterial, error) {
	var empty glivela.ImportMaterial
	directory, err := os.MkdirTemp(parent, ".business-sqlite-validate-")
	if err != nil {
		return empty, err
	}
	defer os.RemoveAll(directory)
	if err := writeNewBusinessFile(directory, "business.adoption.json", intent); err != nil {
		return empty, err
	}
	if err := writeNewBusinessFile(directory, businessSQLiteFile, database); err != nil {
		return empty, err
	}
	db, material, err := openBusinessSQLite(directory, key)
	if err != nil {
		return empty, err
	}
	return material, db.db.Close()
}
