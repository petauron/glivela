package control

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"

	glivela "github.com/petauron/glivela"
)

// One-time automatic migration from v1 encrypted business.sqlite (AES-256-GCM
// + 64-bucket manifest + business.adoption.json + business.key) to plaintext
// v2 SQLite. Delete this file once all live controllers have upgraded to v2.

const businessSQLiteV1Buckets = 64

type businessAdoptionIntent struct {
	Version           int    `json:"version"`
	SnapshotID        string `json:"snapshotId"`
	SourceSHA256      string `json:"sourceSha256"`
	CaptureSHA256     string `json:"captureSha256"`
	NodesBeforeSHA256 string `json:"nodesBeforeSha256,omitempty"`
	NodesAfterSHA256  string `json:"nodesAfterSha256,omitempty"`
}

type businessSQLiteV1Manifest struct {
	Version  int
	Sequence uint64
	Sums     [businessSQLiteV1Buckets][sha256.Size]byte
}

func readBusinessKey(path string) ([]byte, error) {
	invalid := errors.New("control: private 256-bit business storage key file required")
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return nil, invalid
	}
	for parent := filepath.Dir(path); parent != "/"; parent = filepath.Dir(parent) {
		info, err := os.Lstat(parent)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return nil, invalid
		}
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() != 32 {
		return nil, invalid
	}
	raw, err := os.ReadFile(path)
	if err != nil || len(raw) != 32 {
		return nil, invalid
	}
	return raw, nil
}

func readBusinessAdoptionIntent(directory string) (businessAdoptionIntent, error) {
	var intent businessAdoptionIntent
	path := filepath.Join(directory, "business.adoption.json")
	info, err := os.Lstat(path)
	if err != nil {
		return intent, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > 4096 {
		return intent, errors.New("control: unsafe business adoption intent")
	}
	raw, err := os.ReadFile(path)
	if err != nil || decode(bytes.NewReader(raw), &intent) != nil || intent.Version != 1 ||
		!glivela.ValidIdentifier(intent.SnapshotID) || !glivela.ValidIdentity(intent.SourceSHA256) || !glivela.ValidIdentity(intent.CaptureSHA256) ||
		(intent.NodesBeforeSHA256 == "") != (intent.NodesAfterSHA256 == "") ||
		intent.NodesBeforeSHA256 != "" && (!glivela.ValidIdentity(intent.NodesBeforeSHA256) || !glivela.ValidIdentity(intent.NodesAfterSHA256)) {
		return businessAdoptionIntent{}, errors.New("control: invalid business adoption intent")
	}
	return intent, nil
}

func sqliteV1Frame(fields ...string) []byte {
	var framed []byte
	for _, field := range fields {
		framed = binary.BigEndian.AppendUint64(framed, uint64(len(field)))
		framed = append(framed, field...)
	}
	return framed
}

func sqliteV1Bucket(key businessRowKey) int {
	digest := sha256.Sum256(sqliteV1Frame(key.section, key.id))
	return int(digest[0]) % businessSQLiteV1Buckets
}

func sqliteV1AssociatedData(snapshot string, key businessRowKey) []byte {
	return sqliteV1Frame("glivela-business-sqlite-v1", snapshot, key.section, key.id)
}

func readEncryptedBusinessSQLiteV1(db *sql.DB, snapshot string, key []byte) (glivela.ImportMaterial, error) {
	var empty glivela.ImportMaterial
	block, err := aes.NewCipher(key)
	if err != nil {
		return empty, errInvalidBusinessSQLite
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return empty, errInvalidBusinessSQLite
	}
	tx, err := db.Begin()
	if err != nil {
		return empty, errInvalidBusinessSQLite
	}
	defer tx.Rollback()
	var sealed []byte
	if tx.QueryRow("SELECT payload FROM business_manifest WHERE id=1").Scan(&sealed) != nil {
		return empty, errInvalidBusinessSQLite
	}
	plainManifest, err := aead.Open(nil, nil, sealed, sqliteV1AssociatedData(snapshot, businessRowKey{"manifest", ""}))
	if err != nil {
		return empty, errInvalidBusinessSQLite
	}
	defer clear(plainManifest)
	var manifest businessSQLiteV1Manifest
	if decodeSQLiteRow(plainManifest, &manifest) != nil || manifest.Version != 1 || manifest.Sequence == 0 {
		return empty, errInvalidBusinessSQLite
	}
	records := make(businessRows)
	for bucket, expected := range manifest.Sums {
		rows, err := tx.Query("SELECT section, record_id, payload FROM business_records WHERE bucket=? ORDER BY section, record_id", bucket)
		if err != nil {
			return empty, errInvalidBusinessSQLite
		}
		digest := sha256.New()
		for rows.Next() {
			var rowKey businessRowKey
			var payload []byte
			if rows.Scan(&rowKey.section, &rowKey.id, &payload) != nil || sqliteV1Bucket(rowKey) != bucket {
				rows.Close()
				return empty, errInvalidBusinessSQLite
			}
			digest.Write(sqliteV1Frame(rowKey.section, rowKey.id, string(payload)))
			plain, err := aead.Open(nil, nil, payload, sqliteV1AssociatedData(snapshot, rowKey))
			if err != nil {
				rows.Close()
				return empty, errInvalidBusinessSQLite
			}
			records[rowKey] = plain
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return empty, errInvalidBusinessSQLite
		}
		rows.Close()
		if [sha256.Size]byte(digest.Sum(nil)) != expected {
			return empty, errInvalidBusinessSQLite
		}
	}
	material, err := decodeBusinessRows(records)
	if err != nil {
		return empty, err
	}
	header, err := material.CompactSourceIdentity(snapshot)
	if err != nil || !bytes.Equal(header.RetainedSource, material.RetainedSource) || tx.Commit() != nil {
		return empty, errInvalidBusinessSQLite
	}
	return material, nil
}

// upgradeEncryptedBusinessSQLiteV1 decrypts an existing v1 business.sqlite
// using the retained business.key and atomically replaces it with a verified
// plaintext v2 business.sqlite.
func upgradeEncryptedBusinessSQLiteV1(directory, keyPath string, db *sql.DB) error {
	if keyPath == "" {
		return errors.New("control: encrypted v1 business database requires businessKey for one-time decryption")
	}
	key, err := readBusinessKey(keyPath)
	if err != nil {
		return err
	}
	defer clear(key)
	intent, err := readBusinessAdoptionIntent(directory)
	if err != nil {
		return err
	}
	material, err := readEncryptedBusinessSQLiteV1(db, intent.SnapshotID, key)
	if err != nil {
		return err
	}
	if intent.SourceSHA256 != material.SourceSHA256 || material.Ownership == nil || intent.CaptureSHA256 != material.Ownership.CaptureSHA256 {
		return errInvalidBusinessSQLite
	}
	// Flush any WAL frames before replacing the v1 file so no stale WAL
	// sidecar can replay v1 pages onto the new plaintext v2 database.
	_, _ = db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
	if err := db.Close(); err != nil {
		return err
	}

	tempFile, err := os.CreateTemp(directory, ".business-sqlite-v2-")
	if err != nil {
		return err
	}
	tempPath := tempFile.Name()
	defer os.Remove(tempPath)
	if err := tempFile.Close(); err != nil {
		return err
	}
	if err := writePlainBusinessSQLiteFile(tempPath, intent.SnapshotID, material); err != nil {
		return err
	}
	dbPath := filepath.Join(directory, businessSQLiteFile)
	if err := os.Rename(tempPath, dbPath); err != nil {
		return err
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		_ = os.Remove(dbPath + suffix)
	}
	_ = os.Remove(filepath.Join(directory, "business.adoption.json"))
	return syncBusinessDirectory(directory)
}
