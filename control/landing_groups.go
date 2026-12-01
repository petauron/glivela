package control

import (
	"context"
	"errors"
	"maps"
	"math"
	"net/netip"
	"slices"
	"strings"
	"time"

	glivela "github.com/petauron/glivela"
)

type LandingGroupChange struct {
	Group            glivela.LandingGroup `json:"group"`
	ExpectedRevision uint64               `json:"expectedRevision,string"`
	Delete           bool                 `json:"delete,omitempty"`
}

type LandingGroupBindingChange struct {
	GrantID              string `json:"grantId"`
	PrimaryGroupID       string `json:"primaryGroupId,omitempty"`
	IPv4GroupID          string `json:"ipv4GroupId,omitempty"`
	UsePrimaryMemberExit bool   `json:"usePrimaryMemberExit,omitempty"`
	UseIPv4MemberExit    bool   `json:"useIpv4MemberExit,omitempty"`
	Action               string `json:"action"`
	ExpectedRevision     uint64 `json:"expectedRevision,string"`
}

type LandingGroupView struct {
	glivela.LandingGroup
	AvailableMemberIDs []string `json:"availableMemberIds"`
}

type LandingGroupBindingView struct {
	glivela.LandingGroupBinding
	PrimaryReadyIDs []string `json:"primaryReadyIds"`
	IPv4ReadyIDs    []string `json:"ipv4ReadyIds"`
	Applied         bool     `json:"applied"`
}

func (s *Store) ChangeLandingGroup(ctx context.Context, change LandingGroupChange) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if !s.canEditLandingGroupsLocked() {
		return errors.New("control: landing group inventory unavailable")
	}
	next := s.business.material
	group := change.Group
	old := next.LandingGroups[group.ID]
	now := time.Now().UTC()
	if change.ExpectedRevision != old.Revision || old.Revision == math.MaxUint64 {
		return errors.New("control: landing group revision changed")
	}
	next.LandingGroups = maps.Clone(next.LandingGroups)
	if next.LandingGroups == nil {
		next.LandingGroups = make(map[string]glivela.LandingGroup)
	}
	if change.Delete {
		if old.ID == "" {
			return errors.New("control: landing group no longer exists")
		}
		for id, binding := range next.LandingGroupBindings {
			if !next.DeletedRoutes[id] && (binding.PrimaryGroupID == old.ID || binding.IPv4GroupID == old.ID) {
				return errors.New("control: landing group still used by a route")
			}
		}
		delete(next.LandingGroups, old.ID)
	} else {
		group.Revision = old.Revision + 1
		group.Members = slices.Clone(group.Members)
		if group.Validate() != nil {
			return errors.New("control: invalid landing group")
		}
		byID := groupPathNodeMap(s.nodes)
		if byID[group.ID].ID != "" {
			return errors.New("control: landing group ID conflicts with an enrolled node")
		}
		configured := map[string]bool{}
		hostIDs := map[string]bool{}
		for _, member := range group.Members {
			node := byID[member.NodeID]
			if node.Desired.Landing == nil || node.CertificateID != member.CertificateID || entryRetired(next, node.ID) {
				return errors.New("control: landing group member is no longer enrolled")
			}
			if host := runtimeHostID(next, node); host != "" {
				if hostIDs[host] {
					return errors.New("control: landing group contains multiple identities from the same host")
				}
				hostIDs[host] = true
			}
			configured[member.NodeID] = true
		}
		if old.ID != "" && s.removesEveryReadyGroupPathLocked(group.ID, configured, byID, now) {
			return errors.New("control: add and verify a replacement before removing the last ready landing group path")
		}
		next.LandingGroups[group.ID] = group
	}
	return s.commitLandingGroupsLocked(next, now)
}

func (s *Store) removesEveryReadyGroupPathLocked(groupID string, retained map[string]bool, byID map[string]Node, now time.Time) bool {
	material := s.business.material
	for _, account := range material.Plan.Accounts {
		for _, grant := range account.Grants {
			binding := material.LandingGroupBindings[grant.ID]
			if !binding.Active || !grant.Enabled || material.DeletedRoutes[grant.ID] ||
				binding.PrimaryGroupID != groupID && binding.IPv4GroupID != groupID {
				continue
			}
			view := s.landingGroupBindingViewLocked(byID[grant.EntryID], grant.ID, binding, now)
			ready := view.PrimaryReadyIDs
			if binding.IPv4GroupID == groupID {
				ready = view.IPv4ReadyIDs
			}
			if len(ready) > 0 && !slices.ContainsFunc(ready, func(id string) bool { return retained[id] }) {
				return true
			}
		}
	}
	return false
}

func (s *Store) canEditLandingGroupsLocked() bool {
	return s.business != nil && !s.business.faulted && s.business.material.Ownership != nil &&
		s.business.material.ServerTransportVersion == glivela.CurrentServerTransportVersion
}

func (s *Store) ChangeLandingGroupBinding(ctx context.Context, change LandingGroupBindingChange) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if !s.canEditLandingGroupsLocked() {
		return errors.New("control: landing group inventory unavailable")
	}
	now := time.Now().UTC()
	next := s.business.material
	var grant glivela.RouteGrant
	for _, account := range next.Plan.Accounts {
		if i := slices.IndexFunc(account.Grants, func(g glivela.RouteGrant) bool { return g.ID == change.GrantID }); i >= 0 {
			grant = account.Grants[i]
			break
		}
	}
	old := next.LandingGroupBindings[grant.ID]
	pooled := next.PooledRoutes[grant.ID]
	if grant.ID == "" || next.DeletedRoutes[grant.ID] || entryRetired(next, grant.EntryID) ||
		grant.ClientChainID != "" || pooled.PendingLegacyCutover || pooled.RetiringLegacyTransport ||
		old.Revision != change.ExpectedRevision || old.Revision == math.MaxUint64 {
		return errors.New("control: route changed or cannot use a landing group")
	}
	byID := groupPathNodeMap(s.nodes)
	entry := byID[grant.EntryID]
	if entry.Desired.Entry == nil || !entry.LandingGroupCapable || entry.TransportTail != nil {
		return errors.New("control: entry runtime does not support landing groups")
	}
	if change.UsePrimaryMemberExit && (change.Action != "prepare" || change.PrimaryGroupID == "") ||
		change.UseIPv4MemberExit && (change.Action != "prepare" || change.IPv4GroupID == "") {
		return errors.New("control: select a landing group for each member exit override")
	}
	next.LandingGroupBindings = maps.Clone(next.LandingGroupBindings)
	if next.LandingGroupBindings == nil {
		next.LandingGroupBindings = make(map[string]glivela.LandingGroupBinding)
	}
	switch change.Action {
	case "prepare":
		if !grant.Enabled || old.Active || change.PrimaryGroupID == "" && change.IPv4GroupID == "" ||
			change.IPv4GroupID != "" && (change.IPv4GroupID == change.PrimaryGroupID || grant.IPv4EgressID == "") {
			return errors.New("control: invalid landing group selection")
		}
		binding := glivela.LandingGroupBinding{Revision: old.Revision + 1,
			PrimaryGroupID: change.PrimaryGroupID, IPv4GroupID: change.IPv4GroupID}
		if binding.PrimaryGroupID != "" {
			binding.PrimaryExitIP = fixedLandingIP(next, grant, grant.EgressID)
			for _, peer := range entry.Desired.Entry.Peers {
				if peer.PeerKey() == grant.PeerKey() {
					binding.PrimaryFamily = peer.ExitFamily
					break
				}
			}
			if change.UsePrimaryMemberExit {
				if address, err := netip.ParseAddr(binding.PrimaryExitIP); err == nil && binding.PrimaryFamily == "" {
					if address.Is4() {
						binding.PrimaryFamily = glivela.EgressIPv4Only
					} else if address.Is6() {
						binding.PrimaryFamily = glivela.EgressIPv6Only
					}
				}
				binding.PrimaryExitIP = ""
			}
			label := s.subscriptionLandingLocked(grant.EgressID)
			binding.PrimaryRegion, binding.PrimarySuffix = label.RegionCode, label.NameSuffix
		}
		if binding.IPv4GroupID != "" {
			if !change.UseIPv4MemberExit {
				binding.IPv4ExitIP = fixedLandingIP(next, grant, grant.IPv4EgressID)
			}
			binding.IPv4Region = s.subscriptionLandingLocked(grant.IPv4EgressID).RegionCode
		}
		for _, exit := range landingGroupExits(grant, binding) {
			if exit.id != "" && len(groupedPathPlans(byID, next, grant, exit, now, func(id string) bool { return s.suspended(id, now) }, s.socketCutovers)) == 0 {
				return errors.New("control: no compatible enrolled path to selected landing group")
			}
		}
		next.LandingGroupBindings[grant.ID] = binding
	case "activate":
		if old.Revision == 0 || old.Active || !s.landingGroupBindingReadyLocked(entry, grant, old, now) {
			return errors.New("control: wait for applied and healthy landing group paths")
		}
		if s.landingGroupCutoverInProgress(grant, old) {
			return errors.New("control: finish the route's socket cutover before switching to its landing group")
		}
		old.Active = true
		old.Revision++
		next.LandingGroupBindings[grant.ID] = old
	case "retire-fixed":
		if !old.Active || !grant.Deployable() ||
			(old.PrimaryGroupID == "" || old.PrimaryGroupID == grant.EgressID) &&
				(old.IPv4GroupID == "" || old.IPv4GroupID == grant.IPv4EgressID) ||
			!s.landingGroupBindingReadyLocked(entry, grant, old, now) {
			return errors.New("control: verify the replacement path before retiring its fixed transport")
		}
		if old.FixedTransportRetired {
			return nil
		}
		if s.landingGroupCutoverInProgress(grant, old) {
			return errors.New("control: finish the route's socket cutover before retiring its fixed transport")
		}
		old.FixedTransportRetired = true
		old.Revision++
		next.LandingGroupBindings[grant.ID] = old
	case "cancel":
		if old.Revision == 0 || old.Active {
			return errors.New("control: only a prepared landing group binding can be cancelled")
		}
		delete(next.LandingGroupBindings, grant.ID)
	default:
		return errors.New("control: unsupported landing group action")
	}
	return s.commitLandingGroupsLocked(next, now)
}

func (s *Store) landingGroupCutoverInProgress(grant glivela.RouteGrant, binding glivela.LandingGroupBinding) bool {
	for _, cutover := range s.socketCutovers {
		if binding.PrimaryGroupID != "" && cutover.TargetNodeID == grant.EgressID ||
			binding.IPv4GroupID != "" && cutover.TargetNodeID == grant.IPv4EgressID ||
			slices.ContainsFunc(cutover.Consumers, func(c SocketCutoverConsumer) bool { return c.GrantID == grant.ID }) {
			return true
		}
	}
	return false
}

func fixedLandingIP(m glivela.ImportMaterial, grant glivela.RouteGrant, id string) string {
	if route := m.PooledRoutes[grant.ID]; route.EgressID == id {
		return route.EgressIP
	}
	for _, r := range m.ServerTransports {
		if r.EntryID == grant.EntryID && r.AccountID == grant.AccountID && r.EgressID == id {
			return r.Listener.EgressIP
		}
	}
	return ""
}

func (s *Store) commitLandingGroupsLocked(next glivela.ImportMaterial, now time.Time) error {
	if err := ensurePooledRouteCredentials(s.nodes, &next); err != nil {
		return err
	}
	gcUnreferencedRelayPoolCredentials(&next, s.nodes, s.socketCutovers)
	projected, changed, err := s.projectBusinessLocked(s.nodes, next, now)
	if err != nil {
		return err
	}
	if err := s.saveOwnedBusinessLocked(next); err != nil {
		return err
	}
	if changed {
		return s.commit(projected)
	}
	return nil
}

func landingGroupRoute(plan *glivela.XrayPlan, grantID string) glivela.EntryLandingRoute {
	if plan != nil {
		for _, route := range plan.LandingRoutes {
			if route.GrantID == grantID {
				return route
			}
		}
	}
	return glivela.EntryLandingRoute{}
}

func (s *Store) landingGroupBindingReadyLocked(entry Node, grant glivela.RouteGrant, binding glivela.LandingGroupBinding, now time.Time) bool {
	view := s.landingGroupBindingViewLocked(entry, grant.ID, binding, now)
	if !view.Applied || binding.PrimaryGroupID != "" && len(view.PrimaryReadyIDs) == 0 ||
		binding.IPv4GroupID != "" && len(view.IPv4ReadyIDs) == 0 {
		return false
	}
	return (binding.PrimaryGroupID != "" || s.subscriptionPeerReady(entry, grant.EgressID, now, grant.PeerKey())) &&
		(grant.IPv4EgressID == "" || binding.IPv4GroupID != "" || s.subscriptionPeerReady(entry, grant.IPv4EgressID, now))
}

func (s *Store) landingGroupBindingViewLocked(entry Node, grantID string, binding glivela.LandingGroupBinding, now time.Time) LandingGroupBindingView {
	view := LandingGroupBindingView{LandingGroupBinding: binding, PrimaryReadyIDs: []string{}, IPv4ReadyIDs: []string{}}
	route := landingGroupRoute(entry.Desired.Entry, grantID)
	view.Applied = route.GrantID != "" && route.Active == binding.Active && route.Primary.GroupID == binding.PrimaryGroupID &&
		route.IPv4.GroupID == binding.IPv4GroupID && s.availableRuntime(entry, now)
	if !view.Applied || entry.Receipt.Observatory == nil || now.Sub(entry.Receipt.Observatory.SampledAt) > time.Minute {
		return view
	}
	observations := map[string]ObservatoryPathStatus{}
	for _, path := range entry.Receipt.Observatory.Paths {
		observations[path.OutboundTag] = path
	}
	for i, leg := range []glivela.EntryLandingLeg{route.Primary, route.IPv4} {
		ready := &view.PrimaryReadyIDs
		if i == 1 {
			ready = &view.IPv4ReadyIDs
		}
		for idx, path := range leg.Candidates {
			result := observations[glivela.LandingGroupPathTag(grantID, i == 1, idx)]
			if result.Alive && !s.suspended(path.LandingID, now) && !slices.Contains(*ready, path.LandingID) {
				*ready = append(*ready, path.LandingID)
			}
		}
	}
	return view
}

func (s *Store) landingGroupViewsLocked(now time.Time) []LandingGroupView {
	views := []LandingGroupView{}
	for _, group := range s.business.material.LandingGroups {
		group.Members = slices.Clone(group.Members)
		view := LandingGroupView{LandingGroup: group, AvailableMemberIDs: []string{}}
		for _, member := range group.Members {
			node := s.nodes[member.CertificateID]
			if node.ID == member.NodeID && node.Desired.Landing != nil && s.availableRuntime(node, now) {
				view.AvailableMemberIDs = append(view.AvailableMemberIDs, member.NodeID)
			}
		}
		views = append(views, view)
	}
	slices.SortFunc(views, func(a, b LandingGroupView) int { return strings.Compare(a.ID, b.ID) })
	return views
}

func sameLandingSelection(plan *glivela.XrayPlan, grantID string, binding glivela.LandingGroupBinding) bool {
	route := landingGroupRoute(plan, grantID)
	return binding.Active && route.Active && route.Primary.GroupID == binding.PrimaryGroupID && route.IPv4.GroupID == binding.IPv4GroupID
}

// A fixed entry peer may be shared across grants. Retain it while any grant
// still owns a fixed leg, including grants that are presently disabled.
func retiredFixedLandingPeers(grants []glivela.RouteGrant, m glivela.ImportMaterial) map[string]bool {
	retired, retained := map[string]bool{}, map[string]bool{}
	for _, grant := range grants {
		if grant.RelayPoolID != "" || m.DeletedRoutes[grant.ID] {
			continue
		}
		binding := m.LandingGroupBindings[grant.ID]
		for _, leg := range [2]struct{ key, landing string }{{grant.PeerKey(), grant.EgressID}, {grant.IPv4EgressID, grant.IPv4EgressID}} {
			if leg.key == "" {
				continue
			}
			if binding.Retires(grant, leg.landing) {
				retired[leg.key] = true
			} else {
				retained[leg.key] = true
			}
		}
	}
	for key := range retained {
		delete(retired, key)
	}
	return retired
}
