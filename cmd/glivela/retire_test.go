package main

import (
	"testing"

	"github.com/petauron/glivela/control"
)

func TestRetireTargetsSupportsSingleNodeAndNodePair(t *testing.T) {
	single := configuration{
		Mode:         "node",
		Directory:    "/private/node",
		Installation: "/private/installation.json",
		Service:      "node",
		Controller:   "https://100.64.0.1:19443",
		Certificate:  "/private/node.crt",
		Key:          "/private/node.key",
		CA:           "/private/ca.crt",
		Xray:         control.SystemdDriver{Role: "entry", Installation: "/private/installation.json", Service: "xray", Interface: "tailscale0"},
	}
	got, err := retireTargets(single)
	if err != nil || len(got) != 1 || got[0].Directory != single.Directory {
		t.Fatalf("single node retirement target rejected: %v %#v", err, got)
	}

	pair := pairedBootstrap()
	got, err = retireTargets(pair)
	if err != nil || len(got) != 2 || got[0].Xray.Role != "entry" || got[1].Xray.Role != "landing" {
		t.Fatalf("paired node retirement targets rejected: %v %#v", err, got)
	}

	for _, name := range []string{"node-host", "controller", "single-legacy", "pair-invalid"} {
		t.Run(name, func(t *testing.T) {
			var bad configuration
			switch name {
			case "node-host":
				bad = pairedBootstrap()
				bad.Mode = "node-host"
			case "controller":
				bad = configuration{Mode: "controller", Directory: "/private/controller"}
			case "single-legacy":
				bad = single
				bad.LegacyEntryCheckpoint = "/private/checkpoint.json"
			case "pair-invalid":
				bad = pairedBootstrap()
				bad.LandingNode.Xray.Service = bad.EntryNode.Xray.Service
			}
			if _, err := retireTargets(bad); err == nil {
				t.Fatalf("invalid retirement configuration %q was accepted", name)
			}
		})
	}
}
