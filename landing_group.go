package glivela

import (
	"errors"
	"strings"
	"unicode"
)

const MaxLandingGroupMembers = 16

// LandingGroup is an ordered list of authorized managed landing identities.
// A certificate is part of membership so replacing a node with the same ID
// cannot silently enroll a different endpoint.
type LandingGroup struct {
	ID       string               `json:"id"`
	Name     string               `json:"name"`
	Revision uint64               `json:"revision,string"`
	Members  []LandingGroupMember `json:"members"`
}

type LandingGroupMember struct {
	NodeID        string `json:"nodeId"`
	CertificateID string `json:"certificateId"`
}

// LandingGroupBinding selects group-backed exit legs for an existing grant.
// A staged binding renders probe-only candidates while the fixed route serves.
// Keeping the fixed grant identity also preserves its credential and ledger key.
type LandingGroupBinding struct {
	Revision              uint64       `json:"revision,string"`
	PrimaryGroupID        string       `json:"primaryGroupId,omitempty"`
	IPv4GroupID           string       `json:"ipv4GroupId,omitempty"`
	PrimaryExitIP         string       `json:"primaryExitIp,omitempty"`
	PrimaryFamily         EgressPolicy `json:"primaryFamily,omitempty"`
	IPv4ExitIP            string       `json:"ipv4ExitIp,omitempty"`
	PrimaryRegion         string       `json:"primaryRegion,omitempty"`
	PrimarySuffix         string       `json:"primarySuffix,omitempty"`
	IPv4Region            string       `json:"ipv4Region,omitempty"`
	Active                bool         `json:"active,omitempty"`
	FixedTransportRetired bool         `json:"fixedTransportRetired,omitempty"`
}

// Replaces reports that the runtime no longer uses the grant's fixed leg.
func (b LandingGroupBinding) Replaces(g RouteGrant, landingID string) bool {
	return b.Active && landingID != "" &&
		(g.EgressID == landingID && b.PrimaryGroupID != "" ||
			g.IPv4EgressID == landingID && b.IPv4GroupID != "")
}

// Retires reports whether the original transport for a replaced leg may be withdrawn.
func (b LandingGroupBinding) Retires(g RouteGrant, landingID string) bool {
	return b.FixedTransportRetired && b.Replaces(g, landingID)
}

func (m ImportMaterial) validateLandingGroups() error {
	bad := errors.New("glivela: invalid landing group inventory")
	if len(m.LandingGroups) > 1000 || len(m.LandingGroupBindings) > 10000 {
		return bad
	}
	for id, group := range m.LandingGroups {
		if id != group.ID || group.Validate() != nil {
			return bad
		}
		for _, member := range group.Members {
			if _, retired := m.RetiredLandings[member.NodeID]; retired {
				return bad
			}
		}
	}
	if len(m.LandingGroupBindings) == 0 {
		return nil
	}
	valid := 0
	for _, account := range m.Plan.Accounts {
		for _, grant := range account.Grants {
			binding, ok := m.LandingGroupBindings[grant.ID]
			if !ok {
				continue
			}
			if binding.Revision == 0 || grant.ClientChainID != "" || binding.FixedTransportRetired && !binding.Active ||
				binding.PrimaryGroupID == "" && binding.IPv4GroupID == "" ||
				binding.IPv4GroupID != "" && (grant.IPv4EgressID == "" || binding.IPv4GroupID == binding.PrimaryGroupID) ||
				binding.PrimaryGroupID != "" && !m.DeletedRoutes[grant.ID] && m.LandingGroups[binding.PrimaryGroupID].ID == "" ||
				binding.IPv4GroupID != "" && !m.DeletedRoutes[grant.ID] && m.LandingGroups[binding.IPv4GroupID].ID == "" ||
				binding.PrimaryFamily.Validate() != nil || binding.PrimaryFamily != "" && binding.PrimaryGroupID == "" ||
				binding.PrimaryExitIP != "" && (binding.PrimaryGroupID == "" ||
					!PublicTransportIPv6(binding.PrimaryExitIP) && (grant.IPv4EgressID != "" || !PublicTransportIPv4(binding.PrimaryExitIP))) ||
				binding.IPv4ExitIP != "" && (binding.IPv4GroupID == "" || !PublicTransportIPv4(binding.IPv4ExitIP)) {
				return bad
			}
			valid++
		}
	}
	if valid != len(m.LandingGroupBindings) {
		return bad
	}
	return nil
}

func (g LandingGroup) Validate() error {
	invalid := errors.New("glivela: invalid landing group")
	if !ValidIdentifier(g.ID) || !strings.HasPrefix(g.ID, "landing-group-") ||
		g.Revision == 0 || len(g.Members) == 0 || len(g.Members) > MaxLandingGroupMembers ||
		g.Name == "" || strings.TrimSpace(g.Name) != g.Name ||
		len([]rune(g.Name)) > MaxDisplayNameLength || strings.ContainsFunc(g.Name, unicode.IsControl) {
		return invalid
	}
	nodes, certificates := map[string]bool{}, map[string]bool{}
	for _, member := range g.Members {
		if !ValidIdentifier(member.NodeID) || !ValidIdentity(member.CertificateID) ||
			nodes[member.NodeID] || certificates[member.CertificateID] {
			return invalid
		}
		nodes[member.NodeID], certificates[member.CertificateID] = true, true
	}
	return nil
}
