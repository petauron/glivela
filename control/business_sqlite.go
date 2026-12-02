package control

import (
	"bytes"
	"database/sql"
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
const businessSQLiteVersion = 2

var errInvalidBusinessSQLite = errors.New("control: invalid SQLite business storage")

type businessSQLite struct {
	db       *sql.DB
	path     string
	file     os.FileInfo
	snapshot string
	rows     businessRows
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

func writeNewBusinessFile(directory, name string, raw []byte) error {
	file, err := os.OpenFile(filepath.Join(directory, name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if n, err := file.Write(raw); err != nil || n != len(raw) {
		file.Close()
		return errors.New("control: business file write failed")
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return syncBusinessDirectory(directory)
}

func syncBusinessDirectory(directory string) error {
	file, err := os.Open(directory)
	if err != nil {
		return err
	}
	defer file.Close()
	return file.Sync()
}

func connectBusinessSQLite(path string) (*sql.DB, error) {
	if _, err := sqliteBusinessFile(path); err != nil {
		return nil, err
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err := sqliteBusinessFile(path + suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, errInvalidBusinessSQLite
		}
	}
	address := url.URL{Scheme: "file", Path: path, RawQuery: "mode=rw&_txlock=immediate&_pragma=trusted_schema(OFF)&_pragma=synchronous(FULL)&_pragma=temp_store(MEMORY)&_pragma=busy_timeout(5000)"}
	db, err := sql.Open("sqlite", address.String())
	if err != nil {
		return nil, errInvalidBusinessSQLite
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

func enableBusinessSQLiteWAL(db *sql.DB) error {
	var mode string
	if err := db.QueryRow("PRAGMA journal_mode=WAL").Scan(&mode); err != nil || mode != "wal" {
		return errInvalidBusinessSQLite
	}
	return nil
}

func openBusinessSQLite(directory, keyPath string) (*businessSQLite, glivela.ImportMaterial, error) {
	var empty glivela.ImportMaterial
	dbPath := filepath.Join(directory, businessSQLiteFile)
	db, err := connectBusinessSQLite(dbPath)
	if err != nil {
		return nil, empty, err
	}
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		db.Close()
		return nil, empty, errInvalidBusinessSQLite
	}
	if version == 1 {
		if err := upgradeEncryptedBusinessSQLiteV1(directory, keyPath, db); err != nil {
			db.Close()
			return nil, empty, err
		}
		db, err = connectBusinessSQLite(dbPath)
		if err != nil {
			return nil, empty, err
		}
		if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != businessSQLiteVersion {
			db.Close()
			return nil, empty, errInvalidBusinessSQLite
		}
	}
	if version != businessSQLiteVersion {
		db.Close()
		return nil, empty, errInvalidBusinessSQLite
	}
	info, err := sqliteBusinessFile(dbPath)
	if err != nil {
		db.Close()
		return nil, empty, err
	}
	b := &businessSQLite{db: db, path: dbPath, file: info}
	material, err := b.load()
	if err != nil {
		db.Close()
		return nil, empty, err
	}
	if err := enableBusinessSQLiteWAL(db); err != nil {
		db.Close()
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
	if err := tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != businessSQLiteVersion {
		return empty, errInvalidBusinessSQLite
	}
	rows, err := tx.Query("SELECT section, record_id, payload FROM business_records")
	if err != nil {
		return empty, errInvalidBusinessSQLite
	}
	records := make(businessRows)
	for rows.Next() {
		var key businessRowKey
		var payload string
		if rows.Scan(&key.section, &key.id, &payload) != nil {
			rows.Close()
			return empty, errInvalidBusinessSQLite
		}
		records[key] = []byte(payload)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return empty, errInvalidBusinessSQLite
	}
	rows.Close()
	material, err := decodeBusinessRows(records)
	if err != nil {
		return empty, err
	}
	snapshot, err := material.SourceSnapshot()
	if err != nil || material.Ownership == nil {
		return empty, errInvalidBusinessSQLite
	}
	header, err := material.CompactSourceIdentity(snapshot)
	if err != nil || !bytes.Equal(header.RetainedSource, material.RetainedSource) || tx.Commit() != nil {
		return empty, errInvalidBusinessSQLite
	}
	b.snapshot, b.rows = snapshot, records
	return material, nil
}

func (b *businessSQLite) save(next businessRows, accountingOnly bool) (bool, error) {
	if b.file != nil {
		if current, err := sqliteBusinessFile(b.path); err != nil || !os.SameFile(b.file, current) {
			return false, errors.New("control: SQLite business file changed on disk")
		}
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
	if len(changed) == 0 {
		return false, nil
	}
	tx, err := b.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	for id, raw := range changed {
		if raw == nil {
			_, err = tx.Exec("DELETE FROM business_records WHERE section=? AND record_id=?", id.section, id.id)
		} else {
			_, err = tx.Exec(`INSERT INTO business_records (section, record_id, payload) VALUES (?, ?, ?)
				ON CONFLICT(section, record_id) DO UPDATE SET payload=excluded.payload`, id.section, id.id, string(raw))
		}
		if err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	for id, row := range changed {
		if row == nil {
			delete(b.rows, id)
		} else {
			b.rows[id] = row
		}
	}
	return true, nil
}

func writePlainBusinessSQLiteFile(path, snapshot string, material glivela.ImportMaterial) error {
	material, err := material.CompactSourceIdentity(snapshot)
	if err != nil || material.Ownership == nil || material.Validate() != nil {
		return errInvalidBusinessSQLite
	}
	rows, err := encodeBusinessRows(material)
	if err != nil {
		return err
	}
	db, err := connectBusinessSQLite(path)
	if err != nil {
		return err
	}
	defer db.Close()
	if _, err := db.Exec(`
		PRAGMA user_version=2;
		CREATE TABLE business_records (
			section TEXT NOT NULL, record_id TEXT NOT NULL, payload TEXT NOT NULL,
			PRIMARY KEY(section, record_id)
		) STRICT, WITHOUT ROWID;
	`); err != nil {
		return err
	}
	b := &businessSQLite{db: db, path: path, snapshot: snapshot, rows: make(businessRows)}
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
		return errors.New("control: SQLite business round-trip mismatch")
	}
	return db.Close()
}

// Initialize under the caller's directory lease. Publish a closed, complete
// database atomically so a crash cannot expose a partially initialized store.
func createBusinessSQLite(directory, snapshot string, material glivela.ImportMaterial) error {
	file, err := os.CreateTemp(directory, ".business-sqlite-")
	if err != nil {
		return err
	}
	path := file.Name()
	defer os.Remove(path)
	if err := file.Close(); err != nil {
		return err
	}
	if err := writePlainBusinessSQLiteFile(path, snapshot, material); err != nil {
		return err
	}
	if err := os.Link(path, filepath.Join(directory, businessSQLiteFile)); err != nil {
		return err
	}
	return syncBusinessDirectory(directory)
}

func (b *businessSQLite) backup() ([]byte, error) {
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
	db, err := connectBusinessSQLite(path)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	candidate := &businessSQLite{db: db, path: path}
	if _, err := candidate.load(); err != nil {
		return nil, err
	}
	if err := db.Close(); err != nil {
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
