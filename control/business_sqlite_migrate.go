package control

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	glivela "github.com/petauron/glivela"
)

// MigrateBusinessSQLite verifies the stopped controller's authenticated state
// and writes a standalone candidate. The source never becomes a fallback for
// this candidate and is left available for matching-version recovery.
func MigrateBusinessSQLite(source, keyPath, destination string) error {
	return migrateBusinessSQLite(source, keyPath, destination, false)
}

// InstallBusinessSQLite publishes the validated database in a stopped
// controller's existing volume. It leaves the old files available for recovery
// up to the point when the replacement begins accepting writes.
func InstallBusinessSQLite(source, keyPath string) error {
	return migrateBusinessSQLite(source, keyPath, source, true)
}

func migrateBusinessSQLite(source, keyPath, destination string, inPlace bool) error {
	if filepath.Clean(source) != source {
		return errors.New("control: absolute, clean migration source required")
	}
	unlock, err := LockDirectory(source)
	if err != nil {
		return err
	}
	defer unlock()
	if !inPlace {
		if err := validateControllerDestination(destination); err != nil {
			return err
		}
	}
	if _, err := os.Lstat(filepath.Join(source, businessSQLiteFile)); !errors.Is(err, os.ErrNotExist) {
		return errors.New("control: legacy migration source already contains SQLite business state")
	}
	key, err := readBusinessKey(keyPath)
	if err != nil {
		return err
	}
	defer clear(key)
	material, snapshot, err := readOwnedBusiness(source, key)
	if err != nil {
		return err
	}
	store, err := OpenStore(filepath.Join(source, "nodes.json"))
	if err != nil {
		return err
	}
	for _, node := range store.nodes {
		if node.EntryQuota != nil {
			return errors.New("control: finish offline business adoption before SQLite migration")
		}
	}
	if err := validateSupportedForwarding(material, store.nodes); err != nil {
		return err
	}
	material.ServerTransportVersion = glivela.CurrentServerTransportVersion
	material, err = material.CompactSourceIdentity(snapshot)
	if err != nil {
		return err
	}
	presentation, err := loadSubscriptionPresentation(source, material)
	if err != nil {
		return err
	}
	if inPlace {
		return createBusinessSQLite(source, key, snapshot, material)
	}
	if err := os.Mkdir(destination, 0700); err != nil {
		return err
	}
	// Preserve exact projection identities, subscriptions, and ongoing cutover
	// intent without copying the old ledger, historical archives or key.
	for _, name := range []string{"business.adoption.json", "nodes.json", hostBindingsFile,
		"availability.json", "quality.json", "speed-tasks.json", "route-latency-history.json",
		subscriptionNamesFile, socketCutoversFile} {
		path := filepath.Join(source, name)
		if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) && name != "business.adoption.json" {
			continue
		}
		raw, err := privateBackupBytes(path)
		if err != nil {
			return err
		}
		if err := writeNewBusinessFile(destination, name, raw); err != nil {
			return err
		}
	}
	if err := createBusinessSQLite(destination, key, snapshot, material); err != nil {
		return err
	}
	database, reread, err := openBusinessSQLite(destination, key)
	if err != nil {
		return err
	}
	defer database.db.Close()
	before, err := json.Marshal(material)
	if err != nil {
		return err
	}
	after, err := json.Marshal(reread)
	if err != nil || !bytes.Equal(before, after) {
		return errors.New("control: migrated SQLite business differs from authenticated source")
	}
	names, err := loadSubscriptionPresentation(destination, reread)
	if err != nil {
		return err
	}
	beforeNames, err := json.Marshal(presentation)
	if err != nil {
		return err
	}
	afterNames, err := json.Marshal(names)
	if err != nil || !bytes.Equal(beforeNames, afterNames) {
		return errors.New("control: migrated subscription presentation differs")
	}
	return syncBusinessDirectory(destination)
}
