package control

import (
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"
	glivela "github.com/petauron/glivela"
	"github.com/petauron/glivela/ipquality"
)

const (
	qualityBatchLimit       = 256
	qualityBatchParallelism = 4
	qualityQueueLifetime    = 24 * time.Hour
)

type qualityBatchTarget struct {
	NodeID    string `json:"nodeId"`
	RuntimeID string `json:"runtimeId"`
	Address   string `json:"address"`
}

func (t qualityBatchTarget) valid() bool {
	return glivela.ValidIdentifier(t.NodeID) && glivela.ValidIdentifier(t.RuntimeID) && qualityPublic(t.Address)
}

func (t qualityBatchTarget) key() string { return t.NodeID + "/" + t.Address }

type qualityBatchRequest struct {
	ID         string               `json:"id"`
	PreviousID string               `json:"previousId,omitempty"`
	Targets    []qualityBatchTarget `json:"targets"`
	OnlyDue    bool                 `json:"onlyDue,omitempty"`
}

func (r qualityBatchRequest) valid() bool {
	if !speedID(r.ID) || r.PreviousID != "" && !speedID(r.PreviousID) || len(r.Targets) == 0 || len(r.Targets) > qualityBatchLimit {
		return false
	}
	seen := make(map[string]bool, len(r.Targets))
	for _, t := range r.Targets {
		if !t.valid() || seen[t.key()] {
			return false
		}
		seen[t.key()] = true
	}
	return true
}

type qualityBatchResult struct {
	qualityBatchTarget
	State string `json:"state"`
	Error string `json:"error,omitempty"`
}

type qualityBatchItem struct {
	qualityBatchResult
	Certificate string `json:"certificate,omitempty"`
	Revision    uint64 `json:"revision,omitempty"`
	CheckID     string `json:"checkId,omitempty"`
}

type qualityBatch struct {
	ID        string             `json:"id"`
	CreatedAt time.Time          `json:"createdAt"`
	Items     []qualityBatchItem `json:"items"`
}

type qualityBatchView struct {
	ID        string               `json:"id"`
	CreatedAt time.Time            `json:"createdAt"`
	Items     []qualityBatchResult `json:"items"`
}

func (b *qualityBatch) view() *qualityBatchView {
	if b == nil {
		return nil
	}
	view := &qualityBatchView{ID: b.ID, CreatedAt: b.CreatedAt, Items: make([]qualityBatchResult, 0, len(b.Items))}
	for _, item := range b.Items {
		view.Items = append(view.Items, item.qualityBatchResult)
	}
	return view
}

func (b *qualityBatch) clone() *qualityBatch {
	if b == nil {
		return nil
	}
	copy := *b
	copy.Items = slices.Clone(b.Items)
	return &copy
}

func (h *QualityHistory) removeRetiredBatchItems(id string) bool {
	if h.Batch == nil {
		return false
	}
	before := len(h.Batch.Items)
	h.Batch.Items = slices.DeleteFunc(h.Batch.Items, func(item qualityBatchItem) bool {
		return item.NodeID == id || item.RuntimeID == id
	})
	if len(h.Batch.Items) == 0 {
		h.Batch = nil
		return true
	}
	return len(h.Batch.Items) != before
}

func (b *qualityBatch) valid() bool {
	if b == nil {
		return true
	}
	if !speedID(b.ID) || b.CreatedAt.IsZero() || len(b.Items) == 0 || len(b.Items) > qualityBatchLimit {
		return false
	}
	seen := make(map[string]bool, len(b.Items))
	for _, item := range b.Items {
		if !item.valid() || seen[item.key()] || len(item.Error) > 64 {
			return false
		}
		seen[item.key()] = true
		switch item.State {
		case "queued", "running":
			if !glivela.ValidIdentity(item.Certificate) || item.Revision == 0 ||
				(item.State == "queued" && item.CheckID != "") || (item.State == "running" && !speedID(item.CheckID)) {
				return false
			}
		case "skipped", "failed", "succeeded":
		default:
			return false
		}
	}
	return true
}

func (b *qualityBatch) active() bool {
	return b != nil && slices.ContainsFunc(b.Items, func(item qualityBatchItem) bool { return item.active() })
}

func (item qualityBatchItem) active() bool {
	return item.State == "queued" || item.State == "running"
}

func (item *qualityBatchItem) finish(state, reason string) {
	item.State, item.Error = state, reason
	item.Certificate, item.Revision, item.CheckID = "", 0, ""
}

func (s *Store) prepareQualityBatch(request qualityBatchRequest, targets map[string]QualityTarget, history QualityHistory, now time.Time) *qualityBatch {
	nodes := make(map[string]Node, len(s.nodes))
	for _, node := range s.nodes {
		nodes[node.ID] = node
	}
	byKey := make(map[string]QualityCheck, len(history.Checks))
	for _, check := range history.Checks {
		byKey[check.NodeID+"/"+check.Address] = check
	}
	failedRuntimes := make(map[string]string)
	var previousStart time.Time
	if request.OnlyDue && history.Batch != nil {
		previousStart = history.Batch.CreatedAt
		for _, item := range history.Batch.Items {
			if item.State == "failed" {
				failedRuntimes[item.key()] = item.RuntimeID
			}
		}
	}
	batch := &qualityBatch{ID: request.ID, CreatedAt: now, Items: make([]qualityBatchItem, 0, len(request.Targets))}
	for _, selection := range request.Targets {
		item := qualityBatchItem{qualityBatchResult: qualityBatchResult{qualityBatchTarget: selection, State: "queued"}}
		target := targets[selection.key()]
		node := nodes[selection.RuntimeID]
		check := byKey[selection.key()]
		switch {
		case target.RuntimeID != selection.RuntimeID:
			item.finish("skipped", "target_changed")
		case !target.Available || node.CertificateID == "" || node.Desired.Revision == 0 || s.entryRetiredLocked(node.ID):
			item.finish("skipped", "target_unavailable")
		case qualityCheckInFlight(check, now):
			item.finish("skipped", "already_checking")
		case request.OnlyDue && !qualityCheckDue(check, failedRuntimes[selection.key()] == selection.RuntimeID, previousStart, now):
			item.finish("skipped", "already_current")
		default:
			item.Certificate, item.Revision = node.CertificateID, node.Desired.Revision
		}
		batch.Items = append(batch.Items, item)
	}
	return batch
}

// Reconcile terminal items before publishing the batch or issuing another lease.
// A queued item has no node-side lease until its authenticated worker claims it.
func (s *Store) reconcileQualityBatch(h *QualityHistory, now time.Time) bool {
	if !h.Batch.active() {
		return false
	}
	checks := make(map[string]QualityCheck, len(h.Checks))
	leases := make(map[string]bool)
	for _, check := range h.Checks {
		checks[check.ID] = check
		if qualityCheckInFlight(check, now) {
			leases[check.Certificate] = true
		}
	}
	changed := false
	for i := range h.Batch.Items {
		item := &h.Batch.Items[i]
		if !item.active() {
			continue
		}
		node, enrolled := s.nodes[item.Certificate]
		switch {
		case item.State == "running":
			check := checks[item.CheckID]
			switch {
			case check.State == "succeeded" || check.State == "failed":
				item.finish(check.State, check.Error)
			case check.ID == "" || !enrolled || node.ID != item.RuntimeID || node.Desired.Revision != item.Revision:
				item.finish("failed", "target_changed")
			case !now.Before(check.ExpiresAt):
				item.finish("failed", "timeout")
			default:
				continue
			}
		case !enrolled || node.ID != item.RuntimeID || node.Desired.Revision != item.Revision || s.entryRetiredLocked(node.ID):
			item.finish("failed", "target_changed")
		case now.Sub(node.ReportedAt) > time.Minute || now.Sub(h.Batch.CreatedAt) > qualityQueueLifetime:
			item.finish("failed", "target_unavailable")
		default:
			last := s.qualityPolls[item.Certificate]
			if leases[item.Certificate] || last.IsZero() || now.Sub(last) <= time.Minute {
				continue
			}
			item.finish("failed", "target_unavailable")
		}
		changed = true
	}
	return changed
}

func (s *Store) claimQualityBatch(h *QualityHistory, node Node, now time.Time) (*QualityAssignment, bool) {
	if !h.Batch.active() || now.Sub(node.ReportedAt) > time.Minute {
		return nil, false
	}
	running := 0
	var item *qualityBatchItem
	for i := range h.Batch.Items {
		candidate := &h.Batch.Items[i]
		if candidate.State == "running" {
			running++
		}
		if item == nil && candidate.State == "queued" && candidate.Certificate == node.CertificateID {
			item = candidate
		}
	}
	if item == nil || running >= qualityBatchParallelism || h.hasQualityLease(node.CertificateID, now) {
		return nil, false
	}
	targets := s.qualityTargetsLocked(h.Checks, now)
	if !slices.ContainsFunc(targets, func(t QualityTarget) bool {
		return t.NodeID == item.NodeID && t.Address == item.Address && t.RuntimeID == item.RuntimeID && t.Available
	}) {
		item.finish("failed", "target_changed")
		return nil, true
	}
	record := newQualityCheck(item.NodeID, item.Address, node, "running", now)
	if err := h.replaceQualityCheck(record); err != nil {
		item.finish("failed", "quality_limit")
		return nil, true
	}
	item.State, item.CheckID = "running", record.ID
	return &QualityAssignment{record.ID, record.Address, record.Revision, record.ExpiresAt}, true
}

func (h QualityHistory) hasQualityLease(cert string, now time.Time) bool {
	return slices.ContainsFunc(h.Checks, func(check QualityCheck) bool {
		return check.Certificate == cert && qualityCheckInFlight(check, now)
	})
}

func qualityCheckInFlight(check QualityCheck, now time.Time) bool {
	return (check.State == "pending" || check.State == "running") && now.Before(check.ExpiresAt)
}

func qualityCheckDue(check QualityCheck, batchFailed bool, batchStart, now time.Time) bool {
	if check.State != "succeeded" {
		return !qualityCheckInFlight(check, now)
	}
	if batchFailed {
		updatedAt, err := time.Parse(time.RFC3339Nano, check.UpdatedAt)
		if err != nil || updatedAt.Before(batchStart) {
			return true
		}
	}
	assessment := ipquality.Assess(check.Report, check.CheckedAt, false, now, ipquality.DefaultPreferences())
	return assessment.Status == "expired" || assessment.Status == "ip_changed"
}

func newQualityCheck(nodeID, address string, node Node, state string, now time.Time) QualityCheck {
	return QualityCheck{NodeID: nodeID, Address: address, ID: uuid.NewString(), State: state, UpdatedAt: now.Format(time.RFC3339Nano), Certificate: node.CertificateID, Revision: node.Desired.Revision, ExpiresAt: now.Add(5 * time.Minute)}
}

func (h *QualityHistory) replaceQualityCheck(record QualityCheck) error {
	for i, check := range h.Checks {
		if check.NodeID == record.NodeID && check.Address == record.Address {
			record.Report, record.CheckedAt = check.Report, check.CheckedAt
			h.Checks[i] = record
			return nil
		}
	}
	if len(h.Checks) >= maxQualityChecks {
		return errors.New("quality history limit")
	}
	h.Checks = append(h.Checks, record)
	return nil
}
