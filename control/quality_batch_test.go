package control

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
	"github.com/petauron/glivela/ipquality"
	"github.com/petauron/glivela/landing"
)

func TestQualityBatchWaitsForSiblingLease(t *testing.T) {
	cert := strings.Repeat("a", 64)
	now := time.Now()
	first := qualityBatchTarget{NodeID: "host", RuntimeID: "runtime", Address: "192.0.2.2"}
	second := qualityBatchTarget{NodeID: "host", RuntimeID: "runtime", Address: "2001:db8::2"}
	node := Node{ID: "runtime", CertificateID: cert, ReportedAt: now}
	node.Desired.Revision = 2
	s := &Store{
		nodes:        map[string]Node{cert: node},
		qualityPolls: map[string]time.Time{cert: now.Add(-2 * time.Minute)},
	}
	check := QualityCheck{ID: "check", Certificate: cert, State: "running", ExpiresAt: now.Add(time.Minute)}
	h := QualityHistory{
		Checks: []QualityCheck{check},
		Batch: &qualityBatch{CreatedAt: now.Add(-3 * time.Minute), Items: []qualityBatchItem{
			{qualityBatchResult: qualityBatchResult{qualityBatchTarget: first, State: "running"}, Certificate: cert, Revision: 2, CheckID: "check"},
			{qualityBatchResult: qualityBatchResult{qualityBatchTarget: second, State: "queued"}, Certificate: cert, Revision: 2},
		}},
	}
	if s.reconcileQualityBatch(&h, now) || h.Batch.Items[1].State != "queued" {
		t.Fatal("a worker that is busy executing its first probe must keep the sibling queued")
	}
	s.qualityPolls[cert] = now
	h.Checks[0].State = "failed"
	h.Checks[0].Error = "detector_error"
	if !s.reconcileQualityBatch(&h, now) || h.Batch.Items[0].State != "failed" ||
		h.Batch.Items[0].Error != "detector_error" || h.Batch.Items[1].State != "queued" {
		t.Fatal("each outlet must retain its own outcome")
	}
	raw, err := json.Marshal(h.Batch.view())
	if err != nil || !strings.Contains(string(raw), second.Address) || strings.Contains(string(raw), cert) {
		t.Fatal("operator progress must expose the outlet without exposing the worker certificate")
	}
}

func TestQualityBatchRetainsPreviousReportOnRecheck(t *testing.T) {
	const address = "192.0.2.2"
	report := &ipquality.Report{Address: address}
	h := QualityHistory{Checks: []QualityCheck{{NodeID: "host", Address: address, ID: "old-check", Report: report, CheckedAt: "2026-01-01T00:00:00Z", State: "succeeded"}}}
	node := Node{}
	node.Desired.Revision = 1
	record := newQualityCheck("host", address, node, "running", time.Now())
	if err := h.replaceQualityCheck(record); err != nil {
		t.Fatal(err)
	}
	if len(h.Checks) != 1 || h.Checks[0].ID != record.ID || h.Checks[0].Report != report || h.Checks[0].CheckedAt != "2026-01-01T00:00:00Z" {
		t.Fatal("a new check must retain the existing report time for the exact outlet")
	}
}

func TestQualityTargetKeepsSameRuntimeOnDualRoleHost(t *testing.T) {
	const address = "192.0.2.2"
	now := time.Now()
	entry := Node{ID: "entry", Desired: Desired{Entry: &glivela.XrayPlan{}}, ReportedAt: now}
	exit := Node{ID: "host", Desired: Desired{Landing: &landing.Plan{EgressIP: address}}, ReportedAt: now}
	s := &Store{
		nodes: map[string]Node{"entry-cert": entry, "landing-cert": exit},
		business: &businessState{material: glivela.ImportMaterial{
			Endpoints: []glivela.ImportEndpoint{{
				Reality: glivela.RealityEndpoint{EntryID: entry.ID, AdvertiseHost: address}, ServiceID: "service",
			}},
			References: glivela.ImportReferences{
				Nodes:        map[string]glivela.ImportNode{exit.ID: {ServiceAddress: address}},
				Services:     map[string]glivela.ImportService{"service": {ApplicationID: "app"}},
				Applications: map[string]glivela.ImportApplication{"app": {NodeID: exit.ID}},
			},
		}},
	}
	for range 30 {
		targets := s.qualityCandidatesLocked(nil, now)
		if len(targets) != 1 || targets[0].RuntimeID != exit.ID || targets[0].Address != address {
			t.Fatalf("exact landing outlet must have a stable runtime: %+v", targets)
		}
	}
}

func TestQualityBatchQueuesFailedOutletWithOlderFreshReport(t *testing.T) {
	now := time.Now().UTC()
	target := qualityBatchTarget{NodeID: "host", RuntimeID: "runtime", Address: "192.0.2.2"}
	node := Node{ID: target.RuntimeID, CertificateID: strings.Repeat("a", 64)}
	node.Desired.Revision = 1
	s := &Store{nodes: map[string]Node{node.CertificateID: node}}
	history := QualityHistory{
		Checks: []QualityCheck{{
			NodeID: target.NodeID, Address: target.Address, State: "succeeded",
			Report:    &ipquality.Report{Address: target.Address},
			CheckedAt: now.Add(-2 * time.Minute).Format(time.RFC3339Nano),
			UpdatedAt: now.Add(-2 * time.Minute).Format(time.RFC3339Nano),
		}},
		Batch: &qualityBatch{CreatedAt: now.Add(-time.Minute), Items: []qualityBatchItem{{
			qualityBatchResult: qualityBatchResult{qualityBatchTarget: target, State: "failed", Error: "target_unavailable"},
		}}},
	}
	targets := map[string]QualityTarget{target.key(): {NodeID: target.NodeID, RuntimeID: target.RuntimeID, Address: target.Address, Available: true}}
	request := qualityBatchRequest{OnlyDue: true, Targets: []qualityBatchTarget{target}}
	if item := s.prepareQualityBatch(request, targets, history, now).Items[0]; item.State != "queued" {
		t.Fatalf("failed before claiming must remain due even with a fresh older report: %+v", item)
	}
	history.Checks[0].UpdatedAt = now.Format(time.RFC3339Nano)
	if item := s.prepareQualityBatch(request, targets, history, now).Items[0]; item.Error != "already_current" {
		t.Fatalf("a newer success must supersede the failed attempt: %+v", item)
	}
}

func TestPermanentRetirementRemovesOnlyItsQualityBatchItems(t *testing.T) {
	const retired = "retired-entry"
	now := time.Now()
	history := QualityHistory{Version: 1, Batch: &qualityBatch{
		ID: "11111111-1111-4111-8111-111111111111", CreatedAt: now,
		Items: []qualityBatchItem{
			{qualityBatchResult: qualityBatchResult{qualityBatchTarget: qualityBatchTarget{NodeID: "retired-host", RuntimeID: retired, Address: "192.0.2.2"}, State: "failed"}},
			{qualityBatchResult: qualityBatchResult{qualityBatchTarget: qualityBatchTarget{NodeID: "surviving-host", RuntimeID: "surviving-runtime", Address: "192.0.2.3"}, State: "succeeded"}},
		},
	}}
	survivor := history.Batch.Items[1]
	if !history.removeRetiredBatchItems(retired) || history.Batch == nil || len(history.Batch.Items) != 1 || history.Batch.Items[0] != survivor {
		t.Fatalf("retirement must remove only the former runtime's result: %+v", history.Batch)
	}
	if !history.removeRetiredBatchItems(survivor.NodeID) || history.Batch != nil {
		t.Fatal("the batch must be cleared when its last host is removed")
	}
}
