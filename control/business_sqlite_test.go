package control

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func TestSQLiteBusinessMigrationWriteAndRestoreWithoutArchive(t *testing.T) {
	source, desired, certificate, _ := legacySubscriptionFixture(t)
	reportRuntime(t, source, certificate, desired)
	directory := filepath.Dir(source.path)
	if err := source.commit(source.nodes); err != nil {
		t.Fatal(err)
	}
	legacy := legacyBusinessBytes(t, source)
	archivePath := businessArchivePathForTest(t, directory)
	archive, err := os.ReadFile(archivePath)
	if err != nil {
		t.Fatal(err)
	}
	keyPath := source.business.keyPath
	candidateDirectory := filepath.Join(directory, "sqlite-candidate")
	unlock, err := LockDirectory(directory)
	if err != nil {
		t.Fatal(err)
	}
	if err := MigrateBusinessSQLite(directory, keyPath, candidateDirectory); err == nil {
		unlock()
		t.Fatal("migration accepted an active directory lease")
	}
	unlock()
	if err := MigrateBusinessSQLite(directory, keyPath, candidateDirectory); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(legacy, legacyBusinessBytes(t, source)) {
		t.Fatal("migration changed the source")
	}
	archiveAfter, err := os.ReadFile(archivePath)
	if err != nil || !bytes.Equal(archive, archiveAfter) {
		t.Fatal("migration changed the recovery archive", err)
	}
	for _, name := range []string{"business.json", filepath.Base(archivePath), "business.pending.json"} {
		if _, err := os.Lstat(filepath.Join(candidateDirectory, name)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("unexpected historical input in candidate: %s", name)
		}
	}

	path := filepath.Join(candidateDirectory, "nodes.json")
	candidate, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer candidate.Close()
	if err := candidate.LoadBusiness(keyPath); err != nil {
		t.Fatal(err)
	}
	// Readback retains original runtime identity. Compare against the source
	// before introducing any new accounting samples or business revisions.
	for _, query := range []string{"format=links", "format=mihomo", "format=shadowrocket", "profile=aethersailor", "profile=aethersailor&format=shadowrocket"} {
		url := "/sub/example-token?" + query
		before, after := getSubscription(t, source, url, ""), getSubscription(t, candidate, url, "")
		if before.Code != 200 || after.Code != before.Code || !bytes.Equal(before.Body.Bytes(), after.Body.Bytes()) {
			t.Fatalf("migration changed subscription output for %s: status %d → %d, body length %d → %d, node revision %d → %d, same node config %v",
				query, before.Code, after.Code, before.Body.Len(), after.Body.Len(),
				source.nodes[certificate].Desired.Revision, candidate.nodes[certificate].Desired.Revision,
				source.nodes[certificate].Desired.ConfigSHA256 == candidate.nodes[certificate].Desired.ConfigSHA256)
		}
	}

	db := candidate.business.sqlite
	now := time.Now().UTC()
	first := quotaReceipt(candidate.nodes[certificate].Desired, now.Add(-time.Hour), now, 10)
	if err := candidate.observeBusinessTrafficLocked(candidate.nodes[certificate], first, now); err != nil {
		t.Fatal(err)
	}
	sequence := db.manifest.Sequence
	if err := candidate.observeBusinessTrafficLocked(candidate.nodes[certificate], first, now); err != nil || db.manifest.Sequence != sequence {
		t.Fatal("duplicate sample changed the transaction sequence", err)
	}
	later := now.Add(time.Second)
	second := quotaReceipt(candidate.nodes[certificate].Desired, now.Add(-time.Hour), later, 20)
	if err := candidate.observeBusinessTrafficLocked(candidate.nodes[certificate], second, later); err != nil || db.manifest.Sequence != sequence+1 {
		t.Fatal("separate counter increment was not persisted once", err)
	}
	plan := candidate.business.material.Plan.Accounts[0].Account.Plan
	plan.TotalBytes++
	if _, err := candidate.UpdateAccountPlan(context.Background(), "account-example", 7, plan); err != nil {
		t.Fatal(err)
	}
	want, err := json.Marshal(candidate.business.material)
	if err != nil {
		t.Fatal(err)
	}
	// The old slot must authenticate before it can be replaced, even though
	// the current controller cannot restore a legacy backup directly.
	legacyFiles := map[string]json.RawMessage{
		"business.json": legacy, businessArchiveFile: archive,
	}
	for _, name := range []string{"nodes.json", "business.adoption.json"} {
		raw, err := os.ReadFile(filepath.Join(directory, name))
		if err != nil {
			t.Fatal(err)
		}
		legacyFiles[name] = raw
	}
	legacyBackup, err := json.Marshal(controllerBackup{Version: 1, CreatedAt: now, Files: legacyFiles})
	if err != nil {
		t.Fatal(err)
	}
	key, err := readBusinessKey(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	cipher, err := controllerBackupCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	sealed := cipher.Seal(nil, nil, legacyBackup, []byte(controllerBackupContext))
	legacySlot := filepath.Join(candidateDirectory, "controller-backup-"+strconv.FormatInt(later.UTC().Unix()/3600%2, 10)+".gcm")
	if err := os.WriteFile(legacySlot, sealed, 0600); err != nil {
		t.Fatal(err)
	}
	if err := RestoreControllerBackup(legacySlot, keyPath, filepath.Join(directory, "legacy-restore")); err == nil {
		t.Fatal("runtime restored a legacy backup")
	}
	if err := candidate.BackupController(later); err != nil {
		t.Fatal(err)
	}
	matches, err := filepath.Glob(filepath.Join(candidateDirectory, "controller-backup-*.gcm"))
	if err != nil || len(matches) != 1 {
		t.Fatal("missing SQLite backup", err)
	}
	raw, err := privateBackupBytes(matches[0])
	if err != nil {
		t.Fatal(err)
	}
	value, err := openControllerBackup(raw, key)
	clear(key)
	if err != nil || value.Version != 2 || len(value.Files[businessArchiveFile]) != 0 {
		t.Fatal("backup retained a legacy archive dependency", err)
	}
	if err := candidate.Close(); err != nil {
		t.Fatal(err)
	}
	restored := filepath.Join(directory, "sqlite-restored")
	if err := RestoreControllerBackup(matches[0], keyPath, restored); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(filepath.Join(restored, "nodes.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if err := reopened.LoadBusiness(keyPath); err != nil {
		t.Fatal(err)
	}
	got, err := json.Marshal(reopened.business.material)
	if err != nil || !bytes.Equal(want, got) {
		t.Fatal("restored plans, counters or watermarks changed", err)
	}
}

func TestSQLiteBusinessRejectsMissingAndModifiedRecords(t *testing.T) {
	source, _, _, _ := legacySubscriptionFixture(t)
	directory := filepath.Dir(source.path)
	target := filepath.Join(directory, "sqlite-tampered")
	keyPath := source.business.keyPath
	if err := MigrateBusinessSQLite(directory, keyPath, target); err != nil {
		t.Fatal(err)
	}
	key, err := readBusinessKey(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	defer clear(key)
	database, _, err := openBusinessSQLite(target, key)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.db.Exec("DELETE FROM business_records WHERE section = 'traffic'"); err != nil {
		t.Fatal(err)
	}
	if err := database.db.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(filepath.Join(target, "nodes.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := store.LoadBusiness(keyPath); err == nil {
		store.Close()
		t.Fatal("accepted the deletion of authenticated accounting records")
	}
	if err := os.Remove(filepath.Join(target, businessSQLiteFile)); err != nil {
		t.Fatal(err)
	}
	if err := store.LoadBusiness(keyPath); err == nil {
		t.Fatal("missing database silently became a new or staged controller")
	}
}
