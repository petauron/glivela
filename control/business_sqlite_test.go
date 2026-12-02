package control

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
)

func TestSQLiteBusinessWriteBackupAndRestore(t *testing.T) {
	candidate, desired, certificate, _ := subscriptionFixture(t, false)
	reportRuntime(t, candidate, certificate, desired)
	directory := filepath.Dir(candidate.path)

	now := time.Now().UTC()
	first := quotaReceipt(candidate.nodes[certificate].Desired, now.Add(-time.Hour), now, 10)
	if err := candidate.observeBusinessTrafficLocked(candidate.nodes[certificate], first, now); err != nil {
		t.Fatal(err)
	}
	if err := candidate.observeBusinessTrafficLocked(candidate.nodes[certificate], first, now); err != nil {
		t.Fatal("duplicate sample failed", err)
	}
	later := now.Add(time.Second)
	second := quotaReceipt(candidate.nodes[certificate].Desired, now.Add(-time.Hour), later, 20)
	if err := candidate.observeBusinessTrafficLocked(candidate.nodes[certificate], second, later); err != nil {
		t.Fatal("separate counter increment failed", err)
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
	matches, err := filepath.Glob(filepath.Join(directory, "controller-backup-*.json"))
	if err != nil || len(matches) != 1 {
		t.Fatal("missing SQLite backup", err)
	}
	raw, err := privateBackupBytes(matches[0])
	if err != nil {
		t.Fatal(err)
	}
	value, err := openControllerBackup(raw)
	if err != nil || value.Version != controllerBackupVersion {
		t.Fatal("backup did not validate as plaintext SQLite v3", err)
	}
	if err := candidate.Close(); err != nil {
		t.Fatal(err)
	}
	restored := filepath.Join(directory, "sqlite-restored")
	if err := RestoreControllerBackup(matches[0], restored); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(filepath.Join(restored, "nodes.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if err := reopened.LoadBusiness(""); err != nil {
		t.Fatal(err)
	}
	got, err := json.Marshal(reopened.business.material)
	if err != nil || !bytes.Equal(want, got) {
		t.Fatal("restored plans, counters or watermarks changed", err)
	}
}

func TestEncryptedV1SQLiteAutoUpgradesToPlaintextV2(t *testing.T) {
	s := store(t)
	dir := filepath.Dir(s.path)
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	m := dataImportFixture(t)
	m.ServerTransportVersion = glivela.CurrentServerTransportVersion
	ownership := ownershipFixture(m)
	m.Ownership = &ownership
	snapshot := "snapshot-example"
	compact, err := m.CompactSourceIdentity(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	key := bytes.Repeat([]byte{42}, 32)
	keyPath := filepath.Join(dir, "business.key")
	if err := os.WriteFile(keyPath, key, 0600); err != nil {
		t.Fatal(err)
	}
	intentRaw, err := json.Marshal(businessAdoptionIntent{
		Version:       1,
		SnapshotID:    snapshot,
		SourceSHA256:  ownership.SourceSHA256,
		CaptureSHA256: ownership.CaptureSHA256,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := writeNewBusinessFile(dir, "business.adoption.json", intentRaw); err != nil {
		t.Fatal(err)
	}
	writeEncryptedV1Fixture(t, filepath.Join(dir, businessSQLiteFile), snapshot, key, compact)

	// Without key, v1 database refuses to open and stays intact.
	if err := s.LoadBusiness(""); err == nil {
		t.Fatal("encrypted v1 database opened without businessKey")
	}

	// With key, v1 database transparently upgrades to plaintext v2.
	if err := s.LoadBusiness(keyPath); err != nil {
		t.Fatalf("auto-upgrade from encrypted v1 to plaintext v2 failed: %v", err)
	}
	want, err := json.Marshal(s.business.material)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	// Verify on-disk schema is now v2 plaintext and business.adoption.json is removed.
	if _, err := os.Lstat(filepath.Join(dir, "business.adoption.json")); !os.IsNotExist(err) {
		t.Fatalf("expected business.adoption.json to be removed after v2 upgrade, err=%v", err)
	}
	db, err := connectBusinessSQLite(filepath.Join(dir, businessSQLiteFile))
	if err != nil {
		t.Fatal(err)
	}
	var userVersion int
	if err := db.QueryRow("PRAGMA user_version").Scan(&userVersion); err != nil || userVersion != businessSQLiteVersion {
		db.Close()
		t.Fatalf("expected user_version=%d, got %d (err=%v)", businessSQLiteVersion, userVersion, err)
	}
	var payload string
	if err := db.QueryRow("SELECT payload FROM business_records WHERE section='account' AND record_id='account-example'").Scan(&payload); err != nil || !bytes.Contains([]byte(payload), []byte(`"account-example"`)) {
		db.Close()
		t.Fatalf("expected plaintext JSON payload in business_records, got %q (err=%v)", payload, err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	// Delete business.key completely and reopen with empty keyPath.
	if err := os.Remove(keyPath); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if err := reopened.LoadBusiness(""); err != nil {
		t.Fatalf("reopening upgraded v2 database without business.key failed: %v", err)
	}
	got, err := json.Marshal(reopened.business.material)
	if err != nil || !bytes.Equal(want, got) {
		t.Fatal("upgraded v2 business material differed from original v1 data")
	}
}

func writeEncryptedV1Fixture(t *testing.T, path, snapshot string, key []byte, material glivela.ImportMaterial) {
	t.Helper()
	rows, err := encodeBusinessRows(material)
	if err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := connectBusinessSQLite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`
		PRAGMA user_version=1;
		CREATE TABLE business_manifest (
			id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL
		) STRICT;
		CREATE TABLE business_records (
			section TEXT NOT NULL, record_id TEXT NOT NULL,
			bucket INTEGER NOT NULL CHECK(bucket BETWEEN 0 AND 63), payload BLOB NOT NULL,
			PRIMARY KEY(section, record_id)
		) STRICT, WITHOUT ROWID;
		CREATE INDEX business_records_bucket ON business_records(bucket, section, record_id);
	`); err != nil {
		t.Fatal(err)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		t.Fatal(err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for id, raw := range rows {
		bucket := sqliteV1Bucket(id)
		sealed := aead.Seal(nil, nil, raw, sqliteV1AssociatedData(snapshot, id))
		if _, err := tx.Exec("INSERT INTO business_records (section, record_id, bucket, payload) VALUES (?, ?, ?, ?)", id.section, id.id, bucket, sealed); err != nil {
			t.Fatal(err)
		}
	}
	manifest := businessSQLiteV1Manifest{Version: 1, Sequence: 1}
	for bucket := 0; bucket < businessSQLiteV1Buckets; bucket++ {
		q, err := tx.Query("SELECT section, record_id, payload FROM business_records WHERE bucket=? ORDER BY section, record_id", bucket)
		if err != nil {
			t.Fatal(err)
		}
		h := sha256.New()
		for q.Next() {
			var sec, rec string
			var payload []byte
			if err := q.Scan(&sec, &rec, &payload); err != nil {
				q.Close()
				t.Fatal(err)
			}
			h.Write(sqliteV1Frame(sec, rec, string(payload)))
		}
		if err := q.Err(); err != nil {
			q.Close()
			t.Fatal(err)
		}
		q.Close()
		manifest.Sums[bucket] = [sha256.Size]byte(h.Sum(nil))
	}
	rawManifest, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	sealedManifest := aead.Seal(nil, nil, rawManifest, sqliteV1AssociatedData(snapshot, businessRowKey{"manifest", ""}))
	if _, err := tx.Exec("INSERT INTO business_manifest (id, payload) VALUES (1, ?)", sealedManifest); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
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
	paths, err := filepath.Glob(filepath.Join(filepath.Dir(s.path), "controller-backup-*.json"))
	if err != nil || len(paths) != 1 {
		t.Fatal("bounded snapshot missing", err)
	}
	raw, err := os.ReadFile(paths[0])
	if err != nil {
		t.Fatal("snapshot read failed", err)
	}
	parent, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(parent, 0700); err != nil {
		t.Fatal(err)
	}
	destination := filepath.Join(parent, "restored")
	if err := RestoreControllerBackup(paths[0], destination); err != nil {
		t.Fatal("restore failed", err)
	}
	loaded, err := OpenStore(filepath.Join(destination, "nodes.json"))
	if err != nil {
		t.Fatal("restored nodes cannot reload", err)
	}
	defer loaded.Close()
	if err := loaded.LoadBusiness(""); err != nil || !reflect.DeepEqual(loaded.business.material, s.business.material) {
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
	corrupt := filepath.Join(parent, "corrupt.json")
	if err := os.WriteFile(corrupt, raw, 0600); err != nil {
		t.Fatal(err)
	}
	refused := filepath.Join(parent, "refused")
	if RestoreControllerBackup(corrupt, refused) == nil {
		t.Fatal("corrupt snapshot accepted")
	}
	if _, err := os.Lstat(refused); !os.IsNotExist(err) {
		t.Fatal("corrupt snapshot created a destination")
	}
}
