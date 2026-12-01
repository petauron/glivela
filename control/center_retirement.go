package control

import (
	"context"
	"errors"
	"time"

	glivela "github.com/petauron/glivela"
)

type CenterRetirementRequest struct {
	AgentID string                  `json:"agentId"`
	Target  *CenterRetirementTarget `json:"target,omitempty"`
}

type CenterRetirementTarget struct {
	ID            string `json:"id"`
	CertificateID string `json:"certificateId"`
	Revision      uint64 `json:"revision,string"`
	Entry         bool   `json:"entry"`
}

type CenterRetirementResult struct {
	Target  CenterRetirementTarget `json:"target"`
	Retired bool                   `json:"retired"`
}

// CenterRetirement reads or retires the single runtime with the reviewed
// Center host association. Replays require the identical persisted identity.
func (s *Store) CenterRetirement(ctx context.Context, request CenterRetirementRequest) (CenterRetirementResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	refused := errors.New("control: Center retirement refused")
	if ctx.Err() != nil || !glivela.ValidIdentifier(request.AgentID) || s.business == nil || s.business.faulted || s.business.material.Ownership == nil {
		return CenterRetirementResult{}, refused
	}
	var result CenterRetirementResult
	var hostID string
	for id, retired := range s.business.material.RetiredLandings {
		if retired.CenterAgentID != request.AgentID {
			continue
		}
		target := CenterRetirementTarget{id, retired.CertificateID, retired.Revision, retired.CenterEntry}
		if request.Target != nil && target != *request.Target {
			continue // A retired prior enrollment does not identify a new installation.
		}
		if result.Target.ID != "" {
			return CenterRetirementResult{}, refused
		}
		result.Target, result.Retired = target, true
	}
	for _, node := range s.nodes {
		if _, retired := s.business.material.RetiredLandings[node.ID]; retired {
			continue
		}
		host := runtimeHostID(s.business.material, node)
		if host == "" {
			host = node.ID
		}
		if s.hostBindings[host] != request.AgentID {
			continue
		}
		if result.Target.ID != "" || node.TransportTail != nil {
			return CenterRetirementResult{}, refused
		}
		pause, paused := s.availability.Nodes[node.ID]
		if !paused || pause.Reason != "maintenance" || !pause.ResumeAt.IsZero() ||
			time.Since(pause.ChangedAt) < 5*time.Minute ||
			!node.ReportedAt.IsZero() && time.Since(node.ReportedAt) < 5*time.Minute ||
			s.speedHub != nil && s.speedHub.online(node.CertificateID) {
			return CenterRetirementResult{}, refused
		}
		result.Target = CenterRetirementTarget{node.ID, node.CertificateID, node.Desired.Revision, node.Desired.Entry != nil}
		hostID = host
		for _, other := range s.nodes {
			if other.ID == node.ID {
				continue
			}
			otherHost := runtimeHostID(s.business.material, other)
			if otherHost == "" {
				otherHost = other.ID
			}
			if otherHost == host {
				return CenterRetirementResult{}, refused
			}
		}
	}
	target := result.Target
	if target.ID == "" || request.Target != nil && target != *request.Target {
		return CenterRetirementResult{}, refused
	}
	change := RetireLandingChange{
		centerAgentID: request.AgentID, hostID: hostID, ID: target.ID, CertificateID: target.CertificateID,
		ExpectedRevision: target.Revision, ExpectedAvailabilityRevision: s.availability.Revision,
		Confirmation: target.ID, ConfirmHostReturned: true,
	}
	if request.Target == nil {
		if !result.Retired {
			if _, _, err := retiredNodeMaterial(s.business.material, change, target.Entry); err != nil {
				return CenterRetirementResult{}, refused
			}
		}
		return result, nil
	}
	if err := s.retireReturnedNodeLocked(ctx, change, target.Entry); err != nil {
		return CenterRetirementResult{}, err
	}
	result.Retired = true
	return result, nil
}
