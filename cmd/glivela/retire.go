package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"os"
	"time"

	"github.com/petauron/glivela/control"
)

func retireTargets(cfg configuration) ([]configuration, error) {
	switch cfg.Mode {
	case "node":
		if cfg.Installation == "" || cfg.Entry != nil || cfg.EntryProvision || cfg.LegacyEntryCheckpoint != "" {
			return nil, errors.New("native installed node required for retirement")
		}
		return []configuration{cfg}, nil
	case "node-pair":
		if err := validateNodePair(cfg); err != nil {
			return nil, errors.New("native installed node required for retirement")
		}
		return []configuration{*cfg.EntryNode, *cfg.LandingNode}, nil
	default:
		return nil, errors.New("native installed node required for retirement")
	}
}

func retireNodeCommand(parent context.Context, args []string, output io.Writer) error {
	flags := flag.NewFlagSet("retire-node", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	path := flags.String("config", "", "persistent owned node bootstrap")
	if flags.Parse(args) != nil || flags.NArg() != 0 || *path == "" || os.Geteuid() != 0 {
		return errors.New("native retirement requires root and persistent node bootstrap")
	}
	cfg, err := readMaintenanceConfiguration(*path)
	if err != nil {
		return err
	}
	targets, err := retireTargets(cfg)
	if err != nil {
		return err
	}
	unlock, err := control.LockDirectory(cfg.Directory)
	if err != nil {
		return err
	}
	defer unlock()
	if cfg.Mode == "node-pair" {
		for _, target := range targets {
			unlockChild, err := control.LockDirectory(target.Directory)
			if err != nil {
				return err
			}
			defer unlockChild()
		}
	}
	type retirement struct {
		directory string
		installed control.SystemdDriver
		driver    control.Driver
	}
	plan := make([]retirement, 0, len(targets))
	for _, target := range targets {
		installed, err := resolveNodeDriver(target.Xray)
		if err != nil {
			return err
		}
		var driver control.Driver = installed
		if installed.Role == "entry" {
			driver = &control.NativeEntryDriver{SystemdDriver: installed, Directory: target.Directory}
		}
		plan = append(plan, retirement{directory: target.Directory, installed: installed, driver: driver})
	}
	if len(plan) == 2 && (plan[0].installed.Unit == plan[1].installed.Unit || plan[0].installed.WorkerUID == plan[1].installed.WorkerUID || plan[0].installed.WorkerGID == plan[1].installed.WorkerGID) {
		return errors.New("paired roles must not share a worker identity")
	}
	ctx, cancel := context.WithTimeout(parent, time.Duration(len(plan))*30*time.Second)
	defer cancel()
	for _, item := range plan {
		if err := (&control.NativeRuntime{Directory: item.directory, Driver: item.driver}).Retire(ctx); err != nil {
			return err
		}
	}
	return json.NewEncoder(output).Encode(struct {
		Status string `json:"status"`
	}{Status: "native-retired-stop-and-firewall-cleanup-confirmed"})
}
