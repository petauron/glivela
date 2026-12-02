package control

import (
	"bytes"
	"context"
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
const controllerBackupVersion = 3

// controllerBackup holds a consistent plaintext controller snapshot.
// Two rotating slots (controller-backup-0.json / controller-backup-1.json)
// bound disk growth while keeping private 0600 permissions.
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

func openControllerBackup(raw []byte) (controllerBackup, error) {
	var value controllerBackup
	if len(raw) > controllerBackupLimit {
		return value, errors.New("control: invalid controller backup")
	}
	if decode(bytes.NewReader(raw), &value) != nil || value.Version != controllerBackupVersion || value.CreatedAt.IsZero() || value.CreatedAt.After(time.Now().Add(5*time.Minute)) || len(value.Files) < 2 || len(value.Files) > 8 {
		return controllerBackup{}, errors.New("control: invalid controller backup contents")
	}
	if !json.Valid(value.Files["nodes.json"]) {
		return controllerBackup{}, errors.New("control: incomplete controller backup")
	}
	if _, ok := value.Files["availability.json"]; ok {
		var availability availabilityState
		if decode(bytes.NewReader(value.Files["availability.json"]), &availability) != nil || availability.validate() != nil {
			return controllerBackup{}, errors.New("control: invalid availability backup")
		}
	}
	var database []byte
	if json.Unmarshal(value.Files[businessSQLiteFile], &database) != nil || !bytes.HasPrefix(database, []byte("SQLite format 3\x00")) {
		return controllerBackup{}, errors.New("control: missing SQLite backup")
	}
	for name := range value.Files {
		switch name {
		case "nodes.json", "availability.json", "quality.json", subscriptionNamesFile, hostBindingsFile, businessSQLiteFile, socketCutoversFile:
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
	}
	if s.business.faulted || s.business.sqlite == nil || s.business.material.Ownership == nil {
		return errors.New("control: business state requires recovery before backup")
	}
	directory := filepath.Dir(s.path)
	material := s.business.material
	databaseBytes, err := s.business.sqlite.backup()
	if err != nil {
		return err
	}
	encodedDatabase, err := json.Marshal(databaseBytes)
	if err != nil {
		return err
	}
	value := controllerBackup{
		Version:   controllerBackupVersion,
		CreatedAt: now.UTC(),
		Files:     map[string]json.RawMessage{businessSQLiteFile: encodedDatabase},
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
	if len(s.nodes) == 0 {
		if _, err := os.Lstat(s.path); errors.Is(err, os.ErrNotExist) {
			value.Files["nodes.json"] = json.RawMessage("[]")
		} else {
			raw, err := privateBackupBytes(s.path)
			if err != nil {
				return err
			}
			value.Files["nodes.json"] = raw
		}
	} else {
		raw, err := privateBackupBytes(s.path)
		if err != nil {
			return err
		}
		value.Files["nodes.json"] = raw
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
		normalized, normalizeErr := normalizeStoredRouteChecks(node)
		normalizedRaw, marshalErr := json.Marshal(normalized)
		if normalizeErr != nil || marshalErr != nil || !bytes.Equal(expectedRaw, normalizedRaw) {
			return errors.New("control: controller node snapshot differs")
		}
	}
	plain, err := json.Marshal(value)
	if err != nil || len(plain) > controllerBackupLimit {
		return errors.New("control: controller backup size limit")
	}
	name := "controller-backup-" + strconv.FormatInt(now.UTC().Unix()/3600%2, 10) + ".json"
	path := filepath.Join(directory, name)
	if _, err := os.Lstat(path); err == nil {
		previous, err := privateBackupBytes(path)
		if err != nil {
			return err
		}
		if _, err := openControllerBackup(previous); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := replacePrivate(directory, name, plain); err != nil {
		return err
	}
	readback, err := privateBackupBytes(path)
	if err != nil || !bytes.Equal(readback, plain) {
		return errors.New("control: controller backup readback differs")
	}
	if _, err := openControllerBackup(readback); err != nil {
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

// RestoreControllerBackup never overwrites a running controller or changes
// its configured directory. Partial destinations remain private evidence for
// operator review. Activation is a separate, stopped-controller operation.
func RestoreControllerBackup(source, destination string) error {
	if err := validateControllerDestination(destination); err != nil {
		return err
	}
	raw, err := privateBackupBytes(source)
	if err != nil {
		return err
	}
	value, err := openControllerBackup(raw)
	if err != nil {
		return err
	}
	var database []byte
	if err := json.Unmarshal(value.Files[businessSQLiteFile], &database); err != nil {
		return err
	}
	material, err := inspectSQLiteBackup(filepath.Dir(destination), database)
	if err != nil {
		return err
	}
	// Runtime observations are caches, not restored proof of a live process.
	// Require fresh authenticated node/route observations before publishing
	// restored routes.
	var nodes []Node
	if json.Unmarshal(value.Files["nodes.json"], &nodes) != nil {
		return errors.New("control: invalid restored node inventory")
	}
	byCertificate := make(map[string]Node, len(nodes))
	for _, node := range nodes {
		if err := validateSupportedEntry(node.Desired); err != nil {
			return err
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
	if err := writeNewBusinessFile(destination, businessSQLiteFile, database); err != nil {
		return err
	}
	names := []string{"nodes.json"}
	for _, optional := range []string{socketCutoversFile, "availability.json", "quality.json", subscriptionNamesFile, hostBindingsFile} {
		if _, ok := value.Files[optional]; ok {
			names = append(names, optional)
		}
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
	return store.LoadBusiness("")
}

// Inspect a known-consistent copy without opening a second live DB connection.
func inspectSQLiteBackup(parent string, database []byte) (glivela.ImportMaterial, error) {
	var empty glivela.ImportMaterial
	directory, err := os.MkdirTemp(parent, ".business-sqlite-validate-")
	if err != nil {
		return empty, err
	}
	defer os.RemoveAll(directory)
	if err := writeNewBusinessFile(directory, businessSQLiteFile, database); err != nil {
		return empty, err
	}
	db, material, err := openBusinessSQLite(directory, "")
	if err != nil {
		return empty, err
	}
	return material, db.db.Close()
}
