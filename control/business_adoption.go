package control

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"

	glivela "github.com/petauron/glivela"
)

// This durable intent prevents a lost owned file from being mistaken for a
// never-adopted directory. Presence alone cannot grant authority.
type businessAdoptionIntent struct {
	Version           int    `json:"version"`
	SnapshotID        string `json:"snapshotId"`
	SourceSHA256      string `json:"sourceSha256"`
	CaptureSHA256     string `json:"captureSha256"`
	NodesBeforeSHA256 string `json:"nodesBeforeSha256,omitempty"`
	NodesAfterSHA256  string `json:"nodesAfterSha256,omitempty"`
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
	if err != nil || decode(bytes.NewReader(raw), &intent) != nil || intent.Version != 1 || !glivela.ValidIdentifier(intent.SnapshotID) || !glivela.ValidIdentity(intent.SourceSHA256) || !glivela.ValidIdentity(intent.CaptureSHA256) || (intent.NodesBeforeSHA256 == "") != (intent.NodesAfterSHA256 == "") || intent.NodesBeforeSHA256 != "" && (!glivela.ValidIdentity(intent.NodesBeforeSHA256) || !glivela.ValidIdentity(intent.NodesAfterSHA256)) {
		return businessAdoptionIntent{}, errors.New("control: invalid business adoption intent")
	}
	return intent, nil
}

func businessAdoptionStarted(directory string) (bool, error) {
	for _, name := range []string{businessSQLiteFile, "business.adoption.json"} {
		if _, err := os.Lstat(filepath.Join(directory, name)); err == nil {
			return true, nil
		} else if !errors.Is(err, os.ErrNotExist) {
			return false, err
		}
	}
	return false, nil
}

func writeNewBusinessFile(directory, name string, raw []byte) error {
	file, err := os.OpenFile(filepath.Join(directory, name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	// Keep failed partial owned state for explicit inspection. Starting the
	// controller must refuse it, not silently restore old pending data.
	if n, err := file.Write(raw); err != nil || n != len(raw) {
		file.Close()
		return errors.New("control: business ownership write failed")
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
