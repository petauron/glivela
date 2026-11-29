package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"time"

	"github.com/petauron/glivela/control"
)

// An installed host owns both worker slots. Each role's independent enrollment
// is published as one private PEM file only after the controller admits it.
func nodeHostRoles(cfg configuration) ([]configuration, error) {
	if cfg.Mode != "node-host" || cfg.EntryNode == nil || cfg.LandingNode == nil {
		return nil, errors.New("managed node host bootstrap required")
	}
	entry, landing := *cfg.EntryNode, *cfg.LandingNode
	for _, role := range []*configuration{&entry, &landing} {
		if role.Certificate != "" || role.Key != "" {
			return nil, errors.New("node host bootstrap must leave role identities to enrollment")
		}
		role.Certificate = filepath.Join(role.Directory, "identity.pem")
		role.Key = role.Certificate
	}
	pair := cfg
	pair.Mode, pair.EntryNode, pair.LandingNode = "node-pair", &entry, &landing
	if err := validateNodePair(pair); err != nil {
		return nil, err
	}
	return []configuration{entry, landing}, nil
}

func runNodeHost(ctx context.Context, cfg configuration) error {
	roles, err := nodeHostRoles(cfg)
	if err != nil {
		return err
	}
	for _, directory := range []string{cfg.Directory, roles[0].Directory, roles[1].Directory} {
		if err := rootPairDirectory(directory); err != nil {
			return err
		}
	}
	unlock, err := control.LockDirectory(cfg.Directory)
	if err != nil {
		return err
	}
	defer unlock()
	var workers sync.WaitGroup
	for _, role := range roles {
		workers.Add(1)
		go func() {
			defer workers.Done()
			runNodeHostRole(ctx, role)
		}()
	}
	workers.Wait()
	return ctx.Err()
}

func runNodeHostRole(ctx context.Context, role configuration) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		identity, err := privatePairFile(role.Certificate)
		clear(identity)
		if err == nil {
			err = runConfiguration(ctx, role)
		}
		if err != nil && ctx.Err() == nil {
			if _, statErr := os.Lstat(role.Certificate); !errors.Is(statErr, os.ErrNotExist) {
				log.Printf("Glivela %s role unavailable; retrying independently", role.Xray.Role)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func activateNodeRoleCommand(ctx context.Context, args []string, output io.Writer) error {
	flags := flag.NewFlagSet("activate-node-role", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	bootstrap := flags.String("config", "", "installed persistent node host bootstrap")
	roleName := flags.String("role", "", "entry or landing")
	identityPath := flags.String("identity", "", "private PEM file containing one enrolled certificate and its key")
	if flags.Parse(args) != nil || flags.NArg() != 0 || !filepath.IsAbs(*bootstrap) || !filepath.IsAbs(*identityPath) ||
		(*roleName != "entry" && *roleName != "landing") || os.Geteuid() != 0 {
		return errors.New("root, installed bootstrap, role and private enrolled identity required")
	}
	cfg, err := readMaintenanceConfiguration(*bootstrap)
	if err != nil {
		return err
	}
	roles, err := nodeHostRoles(cfg)
	if err != nil {
		return err
	}
	role, other := roles[0], roles[1]
	if *roleName == "landing" {
		role, other = other, role
	}
	source, credentials, prefix, err := control.InstalledMaintenanceFiles(cfg.Installation, cfg.Service)
	caFile, isCredential := credentials[strings.TrimPrefix(role.CA, prefix)]
	if err != nil || source != *bootstrap || !strings.HasPrefix(role.CA, prefix) || !isCredential {
		return errors.New("installed bootstrap or trusted CA ownership not confirmed")
	}
	if err := rootPairDirectory(role.Directory); err != nil {
		return err
	}
	if err := rootPairDirectory(cfg.Directory); err != nil {
		return err
	}
	enrollment := filepath.Join(cfg.Directory, "enrollment")
	if err := os.Mkdir(enrollment, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return errors.New("could not create private enrollment directory")
	}
	unlock, err := control.LockDirectory(enrollment)
	if err != nil {
		return errors.New("could not lock node role activation")
	}
	defer unlock()
	identity, err := privatePairFile(*identityPath)
	if err != nil {
		return err
	}
	defer clear(identity)
	if _, err := os.Lstat(role.Certificate); !errors.Is(err, os.ErrNotExist) {
		return reportNodeRoleActivation(output, role, identity)
	}
	certificate, err := tls.X509KeyPair(identity, identity)
	if err != nil {
		return errors.New("invalid enrolled certificate or key")
	}
	if _, statErr := os.Lstat(other.Certificate); !errors.Is(statErr, os.ErrNotExist) {
		existing, readErr := privatePairFile(other.Certificate)
		defer clear(existing)
		otherCert, certErr := tls.X509KeyPair(existing, existing)
		if readErr != nil || certErr != nil {
			return errors.New("other role has an unreadable identity")
		}
		leaf, leafErr := x509.ParseCertificate(certificate.Certificate[0])
		otherLeaf, otherErr := x509.ParseCertificate(otherCert.Certificate[0])
		if leafErr != nil || otherErr != nil || reflect.DeepEqual(leaf.PublicKey, otherLeaf.PublicKey) {
			return errors.New("active roles require separate owned identities")
		}
	}
	ca, err := privatePairFile(caFile)
	if err != nil {
		return err
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(ca) {
		return errors.New("invalid installed controller CA")
	}
	client, err := control.NewClient(role.Controller, certificate, roots)
	if err != nil {
		return errors.New("invalid installed controller address or role identity")
	}
	defer client.Close()
	desired, err := client.Exchange(ctx, nil)
	if err != nil || (*roleName == "entry") != (desired.Entry != nil) {
		return errors.New("controller did not confirm enrollment for the selected role")
	}
	file, err := os.CreateTemp(role.Directory, ".identity-*")
	if err != nil {
		return errors.New("could not stage enrolled identity")
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if _, err := file.Write(identity); err != nil {
		return errors.New("could not write enrolled identity")
	}
	if err := file.Sync(); err != nil {
		return errors.New("could not synchronize enrolled identity")
	}
	if err := file.Close(); err != nil {
		return errors.New("could not close staged enrolled identity")
	}
	if err := os.Link(file.Name(), role.Certificate); err != nil && !errors.Is(err, os.ErrExist) {
		return errors.New("could not publish enrolled identity")
	}
	return reportNodeRoleActivation(output, role, identity)
}

func reportNodeRoleActivation(output io.Writer, role configuration, identity []byte) error {
	current, err := privatePairFile(role.Certificate)
	defer clear(current)
	if err != nil || !bytes.Equal(current, identity) {
		return errors.New("role already has a different identity or activation could not be confirmed")
	}
	parent, err := os.Open(role.Directory)
	if err != nil {
		return errors.New("could not open role state directory")
	}
	defer parent.Close()
	if err := parent.Sync(); err != nil {
		return errors.New("could not synchronize role state directory")
	}
	_, err = fmt.Fprintf(output, "Glivela %s identity saved; check the controller for an applied runtime receipt.\n", role.Xray.Role)
	return err
}
