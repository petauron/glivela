package control

import (
	"reflect"
	"slices"
	"time"

	glivela "github.com/petauron/glivela"
	"github.com/petauron/glivela/landing"
)

type groupPathPlan struct {
	landingID, landingCertificate, address, source, exitIP string
	relayID, relayCertificate, relayIngress, entrySource   string
	relayEgress, landingCredential, relayCredential        string
}

type groupExit struct {
	id, fixedIP string
	family      glivela.EgressPolicy
}

func landingGroupExits(g glivela.RouteGrant, binding glivela.LandingGroupBinding) [2]groupExit {
	primary := groupExit{binding.PrimaryGroupID, binding.PrimaryExitIP, binding.PrimaryFamily}
	if g.IPv4EgressID != "" {
		primary.family = glivela.EgressIPv6Only
	}
	return [2]groupExit{primary, {binding.IPv4GroupID, binding.IPv4ExitIP, glivela.EgressIPv4Only}}
}

func groupedPathPlans(byID map[string]Node, m glivela.ImportMaterial, grant glivela.RouteGrant,
	exit groupExit, now time.Time, suspended func(string) bool,
	cutovers map[string]SocketCutover,
) []groupPathPlan {
	if exit.id == "" {
		return nil
	}
	entry := byID[grant.EntryID]
	if entry.Desired.Entry == nil || entryRetired(m, grant.EntryID) {
		return nil
	}
	config := entryEffectiveRelayConfig(entry, m)
	entryHost := runtimeHostID(m, entry)
	pr := m.PooledRoutes[grant.ID]
	configured := now.IsZero()
	previous := landingGroupRoute(entry.Desired.Entry, grant.ID)
	previousLeg := previous.Primary
	if previous.IPv4.GroupID == exit.id {
		previousLeg = previous.IPv4
	}
	if previousLeg.GroupID != exit.id {
		previousLeg.Candidates = nil
	}
	var plans []groupPathPlan
	for _, member := range m.LandingGroups[exit.id].Members {
		node := byID[member.NodeID]
		target := node.Desired.Landing
		if target == nil || node.CertificateID != member.CertificateID || member.NodeID == grant.EntryID ||
			entryHost != "" && runtimeHostID(m, node) == entryHost ||
			entryRetired(m, node.ID) || !configured && (node.MaxLandingRenderVersion < landing.RenderVersion ||
			suspended(node.ID) || node.TransportTail != nil) {
			continue
		}
		exitIP := target.EgressIP
		if exit.fixedIP != "" {
			exitIP = exit.fixedIP
			// A fixed public exit must be explicitly configured on the member.
			if target.EgressIP != exitIP {
				continue
			}
		}
		if !glivela.PublicTransportIPv4(exitIP) && !glivela.PublicTransportIPv6(exitIP) ||
			exit.family == glivela.EgressIPv4Only && !glivela.PublicTransportIPv4(exitIP) ||
			exit.family == glivela.EgressIPv6Only && !glivela.PublicTransportIPv6(exitIP) {
			continue
		}
		relayMembers := m.RelayPools[grant.RelayPoolID].Members
		var memberPaths []groupPathPlan
		for _, address := range groupLandingAddresses(node, m, pr, previousLeg.Candidates) {
			if target.PublicSSH.RequireHost(address) != nil ||
				!configured && (socketOccupiedBySingleUser(*target, address) || activeListenerCutoverBlocked(cutovers, node.ID, address)) {
				continue
			}
			path := groupPathPlan{landingID: node.ID, landingCertificate: node.CertificateID, address: address, exitIP: exitIP}
			if grant.RelayPoolID == "" {
				source := config.SourceIPv6
				if glivela.PublicTransportIPv4(address) {
					if entry.Desired.Entry.NativeEgress == glivela.EgressIPv6Only {
						continue
					}
					source = config.SourceIPv4
				} else if entry.Desired.Entry.NativeEgress == glivela.EgressIPv4Only {
					continue
				}
				if source == "" || source == address {
					continue
				}
				path.source = source
				path.landingCredential = landingHopCredentialID(grant.EntryID, grant.AccountID, "", source, node.ID, address, exitIP, grant.UDP)
				memberPaths = append(memberPaths, path)
				continue
			}
			route := pr
			route.EntryID, route.EgressID, route.LandingAddress = grant.EntryID, node.ID, address
			for _, relayMember := range relayMembers {
				relay := byID[relayMember.NodeID]
				relayHost := runtimeHostID(m, relay)
				if relay.Desired.Landing == nil || relay.CertificateID != relayMember.CertificateID ||
					relayHost != "" && (relayHost == entryHost || relayHost == runtimeHostID(m, node)) ||
					entryRetired(m, relay.ID) || !configured && (relay.MaxLandingRenderVersion < landing.RenderVersion ||
					relay.TransportTail != nil || relayMember.IsDrained(now) || suspended(relay.ID)) {
					continue
				}
				entrySource, ingress, _, egress, _, ok := resolveRelayMemberHops(entry, config, relayMember, route)
				if !ok || ingress == address || !configured && (socketOccupiedBySingleUser(*relay.Desired.Landing, ingress) ||
					activeListenerCutoverBlocked(cutovers, relay.ID, ingress)) {
					continue
				}
				via := path
				via.relayID, via.relayCertificate, via.relayIngress, via.relayEgress = relay.ID, relay.CertificateID, ingress, egress
				via.entrySource, via.source = entrySource, egress
				via.relayCredential = relayEdgeCredentialID(grant.EntryID, grant.AccountID, relay.ID, entrySource, ingress, egress, grant.UDP)
				via.landingCredential = landingHopCredentialID(grant.EntryID, grant.AccountID, relay.ID, egress, node.ID, address, exitIP, grant.UDP)
				memberPaths = append(memberPaths, via)
			}
		}
		if configured {
			plans = append(plans, memberPaths...)
		} else {
			plans = append(plans, preferAdmittedGroupPaths(memberPaths, previousLeg.Candidates)...)
		}
	}
	return plans
}

// Keep each member's admitted socket until it becomes ineligible. Merely
// freeing an earlier address must not withdraw the live user's EIH listener.
func preferAdmittedGroupPaths(paths []groupPathPlan, previous []glivela.EntryLandingPath) []groupPathPlan {
	var chosen []groupPathPlan
	perRelay := map[string]int{}
	for _, path := range paths {
		index, exists := perRelay[path.relayID]
		if !exists {
			perRelay[path.relayID] = len(chosen)
			chosen = append(chosen, path)
			continue
		}
		if slices.ContainsFunc(previous, func(candidate glivela.EntryLandingPath) bool {
			return candidate.LandingID == path.landingID && candidate.Address == path.address &&
				candidate.ExpectedIP == path.exitIP && candidate.RelayEdgeID == path.relayCredential &&
				(path.relayID != "" || candidate.Source == path.source)
		}) {
			chosen[index] = path
		}
	}
	return chosen
}

// Keep the original connection address first. Additional addresses come from
// explicitly configured route and relay endpoints for this identity. Retain
// already admitted addresses independently of the relay pool that supplied them.
func groupLandingAddresses(node Node, m glivela.ImportMaterial, route glivela.PooledRoute, admitted []glivela.EntryLandingPath) []string {
	target := node.Desired.Landing
	if target.IPv6OnlyAddress != "" {
		return []string{target.IPv6OnlyAddress}
	}
	primary := target.Transport.PublicAddress
	if primary == "" {
		primary = target.EgressIP
	}
	addresses := []string{primary}
	var other []string
	for _, candidate := range admitted {
		if candidate.LandingID == node.ID {
			other = append(other, candidate.Address)
		}
	}
	if route.EgressID == node.ID && route.LandingCertificateID == node.CertificateID {
		other = append(other, route.LandingAddress)
	}
	for _, pool := range m.RelayPools {
		for _, member := range pool.Members {
			if member.NodeID == node.ID && member.CertificateID == node.CertificateID {
				other = append(other, member.IngressIPv4, member.IngressIPv6)
			}
		}
	}
	slices.Sort(other)
	addresses = append(addresses, other...)
	seen := make(map[string]bool, len(addresses))
	return slices.DeleteFunc(addresses, func(address string) bool {
		if seen[address] || !glivela.PublicTransportIPv4(address) && !glivela.PublicTransportIPv6(address) {
			return true
		}
		seen[address] = true
		return false
	})
}

func groupPathNodeMap(nodes map[string]Node) map[string]Node {
	byID := make(map[string]Node, len(nodes))
	for _, node := range nodes {
		byID[node.ID] = node
	}
	return byID
}

func ensureLandingGroupCredentials(nodes map[string]Node, m *glivela.ImportMaterial) error {
	if len(m.LandingGroupBindings) == 0 {
		return nil
	}
	byID := groupPathNodeMap(nodes)
	for _, account := range m.Plan.Accounts {
		for _, grant := range account.Grants {
			binding, ok := m.LandingGroupBindings[grant.ID]
			if !ok || m.DeletedRoutes[grant.ID] {
				continue
			}
			for _, exit := range landingGroupExits(grant, binding) {
				for _, path := range groupedPathPlans(byID, *m, grant, exit, time.Time{}, func(string) bool { return false }, nil) {
					if _, err := ensureNodeEIHKey(m, byID[path.landingID]); err != nil {
						return err
					}
					if _, err := ensureRelayPoolCredential(m, path.landingCredential); err != nil {
						return err
					}
					if path.relayID != "" {
						if _, err := ensureNodeEIHKey(m, byID[path.relayID]); err != nil {
							return err
						}
						if _, err := ensureRelayPoolCredential(m, path.relayCredential); err != nil {
							return err
						}
					}
				}
			}
		}
	}
	return nil
}

func landingGroupUser(path groupPathPlan, secret string, udp bool) landing.EIHUser {
	return landing.EIHUser{ID: path.landingCredential, Email: eihUserEmail(path.landingCredential),
		Key: secret, Source: path.source, Role: "landing", EgressIP: path.exitIP, UDP: udp}
}

func landingGroupRelayUser(path groupPathPlan, secret string) landing.EIHUser {
	return landing.EIHUser{ID: path.relayCredential, Email: eihUserEmail(path.relayCredential),
		Key: secret, Source: path.entrySource, Role: "relay", EgressIP: path.relayEgress}
}

func groupedPathPreviouslyAdmitted(plan *glivela.XrayPlan, grantID string, ipv4 bool, groupID string, candidate glivela.EntryLandingPath) bool {
	for _, route := range plan.LandingRoutes {
		if route.GrantID != grantID {
			continue
		}
		leg := route.Primary
		if ipv4 {
			leg = route.IPv4
		}
		return leg.GroupID == groupID && slices.Contains(leg.Candidates, candidate)
	}
	return false
}

func appliedLandingIdentity(node Node) *landing.PeerIdentity {
	if node.Receipt != nil && node.Receipt.ManagementIdentity != nil &&
		node.Receipt.ManagementIdentity.Address == node.Desired.Landing.Address {
		return node.Receipt.ManagementIdentity
	}
	return nil
}

func relayHasGroupTarget(node Node, path groupPathPlan, want landing.EIHUser, retained bool, now time.Time) bool {
	if node.Desired.Landing == nil || node.CertificateID != path.relayCertificate ||
		!retained && (!runtimeFresh(node, now) || appliedLandingIdentity(node) == nil) {
		return false
	}
	target := landing.EIHRelayTarget{Address: path.address, Port: glivela.RelayPoolPort}
	want.RelayTargets = nil
	for _, listener := range node.Desired.Landing.EIHListeners {
		if listener.Address != path.relayIngress || listener.Port != glivela.RelayPoolPort {
			continue
		}
		for _, user := range listener.Users {
			if !slices.Contains(user.RelayTargets, target) {
				continue
			}
			user.RelayTargets = nil
			if reflect.DeepEqual(user, want) {
				return true
			}
		}
	}
	return false
}
