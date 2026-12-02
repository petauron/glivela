package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"os"

	"github.com/petauron/glivela/control"
)

func initializeBusinessCommand(args []string, output io.Writer) error {
	flags := flag.NewFlagSet("initialize-business", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	configPath := flags.String("config", "", "installed private controller bootstrap")
	topologyPath := flags.String("topology", "", "private fresh topology JSON")
	if flags.Parse(args) != nil || flags.NArg() != 0 || *configPath == "" || *topologyPath == "" {
		return errors.New("controller configuration and topology required")
	}
	cfg, err := readMaintenanceConfiguration(*configPath)
	if err != nil || cfg.Mode != "controller" {
		return errors.New("installed controller configuration required")
	}
	info, err := os.Lstat(*topologyPath)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > 8<<20 {
		return errors.New("private regular input file required")
	}
	raw, err := os.ReadFile(*topologyPath)
	if err != nil {
		return err
	}
	defer clear(raw)
	var topology control.FreshBusiness
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var extra any
	if decoder.Decode(&topology) != nil || decoder.Decode(&extra) != io.EOF {
		return errors.New("invalid fresh topology")
	}
	if err := control.InitializeBusiness(cfg.Directory, topology); err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(struct {
		Status string `json:"status"`
	}{"initialized-activate-controller-and-enroll-nodes-required"})
}
