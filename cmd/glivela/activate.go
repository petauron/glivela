package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"github.com/petauron/glivela/control"
)

// The installer may stage a transport-only controller before the old writer
// is frozen. After offline adoption, Glivela itself enables owned business and
// the separate subscription origin. This is not a platform configure task.
func activateControllerCommand(args []string, output io.Writer) error {
	flags := flag.NewFlagSet("activate-controller", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	path := flags.String("config", "", "private installed controller bootstrap")
	key := flags.String("storage-key", "", "independent private adopted storage key file")
	subscriptions := flags.String("subscriptions-listen", "", "private subscription origin address")
	publicOrigin := flags.String("public-subscription-origin", "", "existing published HTTPS subscription origin")
	if flags.Parse(args) != nil || flags.NArg() != 0 || *path == "" || *key == "" || *subscriptions == "" || *publicOrigin == "" {
		return errors.New("controller configuration, storage key file and private subscription origin required")
	}
	cfg, err := readMaintenanceConfiguration(*path)
	if err != nil || cfg.Mode != "controller" || cfg.Listen == *subscriptions {
		return errors.New("installed controller configuration required")
	}
	original, err := os.ReadFile(*path)
	if err != nil {
		return err
	}
	unlock, err := control.LockDirectory(cfg.Directory)
	if err != nil {
		return err
	}
	defer unlock()
	store, err := control.OpenStore(filepath.Join(cfg.Directory, "nodes.json"))
	if err != nil {
		return err
	}
	defer store.Close()
	if err := store.LoadBusiness(*key); err != nil {
		return err
	}
	if store.Business().State != "owned" {
		return errors.New("control: complete offline business adoption before activation")
	}
	if err := store.ConfigureSubscriptionOrigin(*publicOrigin); err != nil {
		return err
	}
	address, err := privateControllerAddress(*subscriptions)
	if err != nil {
		return err
	}
	if _, err := control.NewSubscriptionServer(address, store); err != nil {
		return err
	}
	cfg.BusinessKey, cfg.SubscriptionsListen = *key, *subscriptions
	cfg.ManagementUI = true
	cfg.PublicSubscriptionOrigin = *publicOrigin
	if err := savePrivateConfiguration(*path, original, cfg); err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(struct {
		Status string `json:"status"`
	}{"controller-configured-start-and-route-verification-required"})
}

// Application-owned initialization is explicit and atomic. The host's normal
// upgrade never rewrites these post-install settings.
func savePrivateConfiguration(path string, original []byte, cfg configuration) error {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return errors.New("private regular application bootstrap required")
	}
	owner, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return errors.New("application bootstrap ownership unavailable")
	}
	replacement, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	current, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(current, original) {
		return errors.New("application bootstrap changed during maintenance; existing state retained")
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".glivela-bootstrap-")
	if err != nil {
		return err
	}
	defer file.Close()
	defer os.Remove(file.Name())
	created, err := file.Stat()
	if err != nil {
		return err
	}
	createdOwner, ok := created.Sys().(*syscall.Stat_t)
	if !ok {
		return errors.New("replacement bootstrap ownership unavailable")
	}
	if createdOwner.Uid != owner.Uid || createdOwner.Gid != owner.Gid {
		if err := file.Chown(int(owner.Uid), int(owner.Gid)); err != nil {
			return err
		}
	}
	if _, err := file.Write(replacement); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	latest, err := os.Lstat(path)
	if err != nil || !os.SameFile(info, latest) {
		return errors.New("application bootstrap replaced during maintenance; existing state retained")
	}
	current, err = os.ReadFile(path)
	if err != nil || !bytes.Equal(current, original) {
		return errors.New("application bootstrap changed during maintenance; existing state retained")
	}
	if err := os.Rename(file.Name(), path); err != nil {
		return err
	}
	directory, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer directory.Close()
	if err := directory.Sync(); err != nil {
		return err
	}
	return nil
}
