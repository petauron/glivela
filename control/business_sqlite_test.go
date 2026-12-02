package control

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestSQLiteBusinessWriteBackupAndRestore(t *testing.T) {
	candidate, desired, certificate, _ := subscriptionFixture(t, false)
	reportRuntime(t, candidate, certificate, desired)
	directory := filepath.Dir(candidate.path)
	keyPath := candidate.business.keyPath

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

	if err := candidate.BackupController(later); err != nil {
		t.Fatal(err)
	}
	matches, err := filepath.Glob(filepath.Join(directory, "controller-backup-*.gcm"))
	if err != nil || len(matches) != 1 {
		t.Fatal("missing SQLite backup", err)
	}
	key, err := readBusinessKey(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := privateBackupBytes(matches[0])
	if err != nil {
		t.Fatal(err)
	}
	value, err := openControllerBackup(raw, key)
	clear(key)
	if err != nil || value.Version != 2 {
		t.Fatal("backup did not authenticate as SQLite v2", err)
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
	source, _, _, _ := subscriptionFixture(t, false)
	directory := filepath.Dir(source.path)
	keyPath := source.business.keyPath
	if err := source.Close(); err != nil {
		t.Fatal(err)
	}
	key, err := readBusinessKey(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	defer clear(key)
	database, _, err := openBusinessSQLite(directory, key)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.db.Exec("DELETE FROM business_records WHERE section = 'traffic'"); err != nil {
		t.Fatal(err)
	}
	if err := database.db.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(filepath.Join(directory, "nodes.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := reopened.LoadBusiness(keyPath); err == nil {
		reopened.Close()
		t.Fatal("accepted the deletion of authenticated accounting records")
	}
	if err := os.Remove(filepath.Join(directory, businessSQLiteFile)); err != nil {
		t.Fatal(err)
	}
	if err := reopened.LoadBusiness(keyPath); err == nil {
		t.Fatal("missing database silently became a new controller")
	}
}

// Anonymous, existing fixtures only; no service or production access.
func TestControllerBackupRestoreRetainsDataAndRequiresFreshHealth(t *testing.T) {
	s, d, entry, landing := subscriptionFixture(t, true)
	good := healthyEntryObservation(d, time.Now())
	if _, err := s.Exchange(context.Background(), entry, &good); err != nil {
		t.Fatal(err)
	}
	reportRuntime(t, s, landing, artifact(1))
	if s.nodes[entry].Receipt == nil || len(s.nodes[landing].Checks) == 0 {
		t.Fatal("fixture did not establish cached runtime/challenge state")
	}
	before := businessBytes(t, s)
	if err := s.BackupController(time.Now().UTC()); err != nil {
		t.Fatal("snapshot failed", err)
	}
	paths, err := filepath.Glob(filepath.Join(filepath.Dir(s.path), "controller-backup-*.gcm"))
	if err != nil || len(paths) != 1 {
		t.Fatal("bounded snapshot missing", err)
	}
	raw, err := os.ReadFile(paths[0])
	if err != nil || bytes.Contains(raw, []byte("example-token")) {
		t.Fatal("snapshot read or confidentiality failed", err)
	}
	parent, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(parent, 0700); err != nil {
		t.Fatal(err)
	}
	destination := filepath.Join(parent, "restored")
	if err := RestoreControllerBackup(paths[0], s.business.keyPath, destination); err != nil {
		t.Fatal("restore failed", err)
	}
	loaded, err := OpenStore(filepath.Join(destination, "nodes.json"))
	if err != nil {
		t.Fatal("restored nodes cannot reload", err)
	}
	defer loaded.Close()
	if err := loaded.LoadBusiness(s.business.keyPath); err != nil || !reflect.DeepEqual(loaded.business.material, s.business.material) {
		t.Fatal("restored identity/configuration/counters/history changed", err)
	}
	for certificate, node := range loaded.nodes {
		original := s.nodes[certificate]
		if node.ID != original.ID || !reflect.DeepEqual(node.Desired, original.Desired) || !reflect.DeepEqual(node.RouteEntries, original.RouteEntries) || node.Receipt != nil || !node.ReportedAt.IsZero() || len(node.Checks) != 0 {
			t.Fatal("restore changed configuration or retained live proof")
		}
	}
	if w := getSubscription(t, loaded, "/sub/example-token", ""); w.Code != 200 {
		t.Fatal("restore lost an authorized subscription without health receipts", w.Code)
	}
	if !bytes.Equal(before, businessBytes(t, s)) {
		t.Fatal("backup/restore modified active business state")
	}
	raw[len(raw)-1] ^= 1
	corrupt := filepath.Join(parent, "corrupt.gcm")
	if err := os.WriteFile(corrupt, raw, 0600); err != nil {
		t.Fatal(err)
	}
	refused := filepath.Join(parent, "refused")
	if RestoreControllerBackup(corrupt, s.business.keyPath, refused) == nil {
		t.Fatal("corrupt snapshot accepted")
	}
	if _, err := os.Lstat(refused); !os.IsNotExist(err) {
		t.Fatal("corrupt snapshot created a destination")
	}
}
