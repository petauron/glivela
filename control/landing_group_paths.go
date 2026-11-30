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
		path := groupPathPlan{landingID: node.ID, landingCertificate: node.CertificateID, exitIP: exitIP}
		address := target.IPv6OnlyAddress
		if address == "" {
			address = target.Transport.PublicAddress
		}
		if address == "" && (glivela.PublicTransportIPv4(exitIP) || glivela.PublicTransportIPv6(exitIP)) {
			address = exitIP
		}
		if !glivela.PublicTransportIPv4(address) && !glivela.PublicTransportIPv6(address) ||
			!configured && (socketOccupiedBySingleUser(*target, address) || activeListenerCutoverBlocked(cutovers, node.ID, address)) ||
			target.PublicSSH.RequireHost(address) != nil {
			continue
		}
		path.address = address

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
			plans = append(plans, path)
			continue
		}
		route := pr
		route.EntryID, route.EgressID, route.LandingAddress = grant.EntryID, node.ID, address
		for _, member := range m.RelayPools[grant.RelayPoolID].Members {
			relay := byID[member.NodeID]
			relayHost := runtimeHostID(m, relay)
			if relay.Desired.Landing == nil || relay.CertificateID != member.CertificateID ||
				relayHost != "" && (relayHost == entryHost || relayHost == runtimeHostID(m, node)) ||
				entryRetired(m, relay.ID) || !configured && (relay.MaxLandingRenderVersion < landing.RenderVersion ||
				relay.TransportTail != nil || member.IsDrained(now) || suspended(relay.ID)) {
				continue
			}
			entrySource, ingress, _, egress, _, ok := resolveRelayMemberHops(entry, config, member, route)
			if !ok || ingress == address || !configured && (socketOccupiedBySingleUser(*relay.Desired.Landing, ingress) ||
				activeListenerCutoverBlocked(cutovers, relay.ID, ingress)) {
				continue
			}
			via := path
			via.relayID, via.relayCertificate, via.relayIngress, via.relayEgress = relay.ID, relay.CertificateID, ingress, egress
			via.entrySource, via.source = entrySource, egress
			via.relayCredential = relayEdgeCredentialID(grant.EntryID, grant.AccountID, relay.ID, entrySource, ingress, egress, grant.UDP)
			via.landingCredential = landingHopCredentialID(grant.EntryID, grant.AccountID, relay.ID, egress, node.ID, address, exitIP, grant.UDP)
			plans = append(plans, via)
		}
	}
	return plans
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
