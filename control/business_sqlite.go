package control

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"

	glivela "github.com/petauron/glivela"
	_ "modernc.org/sqlite"
)

const businessSQLiteFile = "business.sqlite"
const businessSQLiteBuckets = 64

var errInvalidBusinessSQLite = errors.New("control: invalid SQLite business storage")

type businessSQLiteManifest struct {
	Version  int
	Sequence uint64
	Sums     [businessSQLiteBuckets][sha256.Size]byte
}

type businessSQLite struct {
	db          *sql.DB
	path        string
	file        os.FileInfo
	dataVersion int64
	snapshot    string
	aead        cipher.AEAD
	manifest    businessSQLiteManifest
	rows        businessRows
}

func decodeSQLiteRow(raw []byte, value any) error {
	return decode(bytes.NewReader(raw), value)
}

func sqliteBusinessFile(path string) (os.FileInfo, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return nil, errInvalidBusinessSQLite
	}
	return info, nil
}

func connectBusinessSQLite(path, snapshot string, key []byte) (*businessSQLite, error) {
	info, err := sqliteBusinessFile(path)
	if err != nil {
		return nil, err
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err := sqliteBusinessFile(path + suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, errInvalidBusinessSQLite
		}
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, errInvalidBusinessSQLite
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, errInvalidBusinessSQLite
	}
	address := url.URL{Scheme: "file", Path: path, RawQuery: "mode=rw&_txlock=immediate&_pragma=trusted_schema(OFF)&_pragma=synchronous(FULL)&_pragma=temp_store(MEMORY)&_pragma=busy_timeout(5000)"}
	db, err := sql.Open("sqlite", address.String())
	if err != nil {
		return nil, errInvalidBusinessSQLite
	}
	db.SetMaxOpenConns(1)
	var version int64
	if err := db.QueryRow("PRAGMA data_version").Scan(&version); err != nil {
		db.Close()
		return nil, errInvalidBusinessSQLite
	}
	return &businessSQLite{db: db, path: path, file: info, dataVersion: version, snapshot: snapshot, aead: aead}, nil
}

func (b *businessSQLite) enableWAL() error {
	var mode string
	if err := b.db.QueryRow("PRAGMA journal_mode=WAL").Scan(&mode); err != nil || mode != "wal" {
		return errInvalidBusinessSQLite
	}
	// Entering WAL changes SQLite's view of data_version even on the
	// connection that requested it. Establish the live fence afterward.
	if err := b.db.QueryRow("PRAGMA data_version").Scan(&b.dataVersion); err != nil {
		return errInvalidBusinessSQLite
	}
	return nil
}

func (b *businessSQLite) associatedData(key businessRowKey) []byte {
	// All fields are length framed, including the domain string used to avoid
	// cross-use with the old ledger and backup encryption formats.
	return sqliteFrame("glivela-business-sqlite-v1", b.snapshot, key.section, key.id)
}

func sqliteFrame(fields ...string) []byte {
	var framed []byte
	for _, field := range fields {
		framed = binary.BigEndian.AppendUint64(framed, uint64(len(field)))
		framed = append(framed, field...)
	}
	return framed
}

func sqliteBucket(key businessRowKey) int {
	digest := sha256.Sum256(sqliteFrame(key.section, key.id))
	return int(digest[0]) % businessSQLiteBuckets
}

func (b *businessSQLite) fence() error {
	current, err := sqliteBusinessFile(b.path)
	var dataVersion int64
	if err != nil || !os.SameFile(b.file, current) || b.db.QueryRow("PRAGMA data_version").Scan(&dataVersion) != nil || dataVersion != b.dataVersion {
		return errors.New("control: SQLite business storage changed; explicit recovery required")
	}
	return nil
}

func (b *businessSQLite) matchesIntent(intent businessAdoptionIntent, material glivela.ImportMaterial) bool {
	return intent.SnapshotID == b.snapshot && intent.SourceSHA256 == material.SourceSHA256 &&
		material.Ownership != nil && intent.CaptureSHA256 == material.Ownership.CaptureSHA256
}

func openBusinessSQLite(directory string, key []byte) (*businessSQLite, glivela.ImportMaterial, error) {
	var empty glivela.ImportMaterial
	intent, err := readBusinessAdoptionIntent(directory)
	if err != nil {
		return nil, empty, err
	}
	b, err := connectBusinessSQLite(filepath.Join(directory, businessSQLiteFile), intent.SnapshotID, key)
	if err != nil {
		return nil, empty, err
	}
	material, err := b.load()
	if err != nil || !b.matchesIntent(intent, material) || b.fence() != nil {
		b.db.Close()
		return nil, empty, errInvalidBusinessSQLite
	}
	if err := b.enableWAL(); err != nil {
		b.db.Close()
		return nil, empty, err
	}
	return b, material, nil
}

func (b *businessSQLite) load() (glivela.ImportMaterial, error) {
	var empty glivela.ImportMaterial
	tx, err := b.db.Begin()
	if err != nil {
		return empty, errInvalidBusinessSQLite
	}
	defer tx.Rollback()
	var version int
	if err := tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 1 {
		return empty, errInvalidBusinessSQLite
	}
	var sealed []byte
	if tx.QueryRow("SELECT payload FROM business_manifest WHERE id=1").Scan(&sealed) != nil {
		return empty, errInvalidBusinessSQLite
	}
	plain, err := b.aead.Open(nil, nil, sealed, b.associatedData(businessRowKey{"manifest", ""}))
	if err != nil {
		return empty, errInvalidBusinessSQLite
	}
	defer clear(plain)
	var manifest businessSQLiteManifest
	if decodeSQLiteRow(plain, &manifest) != nil || manifest.Version != 1 || manifest.Sequence == 0 {
		return empty, errInvalidBusinessSQLite
	}

	records := make(businessRows)
	for bucket, expected := range manifest.Sums {
		actual, err := readBusinessSQLiteBucket(tx, bucket, func(key businessRowKey, sealed []byte) error {
			plain, err := b.aead.Open(nil, nil, sealed, b.associatedData(key))
			if err != nil {
				return errInvalidBusinessSQLite
			}
			records[key] = plain
			return nil
		})
		if err != nil || actual != expected {
			return empty, errInvalidBusinessSQLite
		}
	}
	material, err := decodeBusinessRows(records)
	if err != nil {
		return empty, err
	}
	header, err := material.CompactSourceIdentity(b.snapshot)
	if err != nil || !bytes.Equal(header.RetainedSource, material.RetainedSource) || tx.Commit() != nil {
		return empty, errInvalidBusinessSQLite
	}
	b.manifest, b.rows = manifest, records
	return material, nil
}

func readBusinessSQLiteBucket(tx *sql.Tx, bucket int, visit func(businessRowKey, []byte) error) ([sha256.Size]byte, error) {
	var zero [sha256.Size]byte
	rows, err := tx.Query("SELECT section, record_id, payload FROM business_records WHERE bucket=? ORDER BY section, record_id", bucket)
	if err != nil {
		return zero, err
	}
	defer rows.Close()
	digest := sha256.New()
	for rows.Next() {
		var key businessRowKey
		var payload []byte
		if rows.Scan(&key.section, &key.id, &payload) != nil || sqliteBucket(key) != bucket {
			return zero, errInvalidBusinessSQLite
		}
		digest.Write(sqliteFrame(key.section, key.id, string(payload)))
		if visit != nil {
			if err := visit(key, payload); err != nil {
				return zero, err
			}
		}
	}
	if err := rows.Err(); err != nil {
		return zero, err
	}
	return [sha256.Size]byte(digest.Sum(nil)), nil
}

func (b *businessSQLite) save(next businessRows, accountingOnly bool) (bool, error) {
	if err := b.fence(); err != nil {
		return false, err
	}
	changed := make(businessRows)
	for id, raw := range next {
		if !bytes.Equal(raw, b.rows[id]) {
			changed[id] = raw
		}
	}
	for id := range b.rows {
		if _, exists := next[id]; !exists && (!accountingOnly || isBusinessAccountingRow(id.section)) {
			changed[id] = nil
		}
	}
	creating := b.manifest.Sequence == 0
	if !creating && len(changed) == 0 {
		return false, nil
	}
	manifest := b.manifest
	manifest.Version = 1
	manifest.Sequence++
	if manifest.Sequence == 0 {
		return false, errInvalidBusinessSQLite
	}

	tx, err := b.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var dataVersion int64
	if err := tx.QueryRow("PRAGMA data_version").Scan(&dataVersion); err != nil || dataVersion != b.dataVersion {
		return false, errInvalidBusinessSQLite
	}
	var dirty [businessSQLiteBuckets]bool
	for id, raw := range changed {
		bucket := sqliteBucket(id)
		dirty[bucket] = true
		if raw == nil {
			_, err = tx.Exec("DELETE FROM business_records WHERE section=? AND record_id=?", id.section, id.id)
		} else {
			sealed := b.aead.Seal(nil, nil, raw, b.associatedData(id))
			_, err = tx.Exec(`INSERT INTO business_records (section, record_id, bucket, payload) VALUES (?, ?, ?, ?)
				ON CONFLICT(section, record_id) DO UPDATE SET payload=excluded.payload`, id.section, id.id, bucket, sealed)
		}
		if err != nil {
			return false, err
		}
	}
	for bucket, update := range dirty {
		if creating || update {
			manifest.Sums[bucket], err = readBusinessSQLiteBucket(tx, bucket, nil)
			if err != nil {
				return false, err
			}
		}
	}
	raw, err := json.Marshal(manifest)
	if err != nil {
		return false, err
	}
	sealed := b.aead.Seal(nil, nil, raw, b.associatedData(businessRowKey{"manifest", ""}))
	if _, err := tx.Exec(`INSERT INTO business_manifest (id, payload) VALUES (1, ?)
		ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`, sealed); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	b.manifest = manifest
	for id, row := range changed {
		if row == nil {
			delete(b.rows, id)
		} else {
			b.rows[id] = row
		}
	}
	return true, nil
}

// Initialize under the caller's directory lease. Publish a closed, complete
// database atomically so a crash cannot expose a partially imported store.
func createBusinessSQLite(directory string, key []byte, snapshot string, material glivela.ImportMaterial) error {
	material, err := material.CompactSourceIdentity(snapshot)
	if err != nil || material.Ownership == nil || material.Validate() != nil {
		return errInvalidBusinessSQLite
	}
	rows, err := encodeBusinessRows(material)
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(directory, ".business-sqlite-")
	if err != nil {
		return err
	}
	path := file.Name()
	defer os.Remove(path)
	if err := file.Close(); err != nil {
		return err
	}
	b, err := connectBusinessSQLite(path, snapshot, key)
	if err != nil {
		return err
	}
	defer b.db.Close()
	if _, err := b.db.Exec(`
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
		return err
	}
	b.rows = make(businessRows)
	if _, err := b.save(rows, false); err != nil {
		return err
	}
	reread, err := b.load()
	if err != nil {
		return err
	}
	before, err := json.Marshal(material)
	if err != nil {
		return err
	}
	after, err := json.Marshal(reread)
	if err != nil || !bytes.Equal(before, after) {
		return errors.New("control: migrated SQLite business differs from authenticated source")
	}
	if err := b.db.Close(); err != nil {
		return err
	}
	if err := os.Link(path, filepath.Join(directory, businessSQLiteFile)); err != nil {
		return err
	}
	return syncBusinessDirectory(directory)
}

func (b *businessSQLite) backup(key []byte) ([]byte, error) {
	if err := b.fence(); err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp(filepath.Dir(b.path), ".business-sqlite-backup-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, businessSQLiteFile)
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return nil, err
	}
	if err := file.Close(); err != nil {
		return nil, err
	}
	if _, err := b.db.Exec("VACUUM INTO ?", path); err != nil {
		return nil, fmt.Errorf("control: snapshot SQLite business: %w", err)
	}
	candidate, err := connectBusinessSQLite(path, b.snapshot, key)
	if err != nil {
		return nil, err
	}
	defer candidate.db.Close()
	if _, err := candidate.load(); err != nil || candidate.manifest != b.manifest {
		return nil, errors.New("control: SQLite backup differs from current database")
	}
	if err := candidate.db.Close(); err != nil {
		return nil, err
	}
	return privateBackupBytes(path)
}

func (b *businessSQLite) persist(next glivela.ImportMaterial, accountingOnly bool) (bool, error) {
	var rows businessRows
	var err error
	if accountingOnly {
		rows, err = businessAccountingRows(next)
	} else {
		if err := next.Validate(); err != nil {
			return false, err
		}
		rows, err = encodeBusinessRows(next)
	}
	if err != nil {
		return false, err
	}
	return b.save(rows, accountingOnly)
}
