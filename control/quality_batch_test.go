package control

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/petauron/glivela/ipquality"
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
