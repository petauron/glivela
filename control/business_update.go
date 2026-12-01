package control

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"math"
	"net"
	"path/filepath"
	"reflect"
	"slices"
	"time"

	glivela "github.com/petauron/glivela"
)

type AccountChangeResult struct {
	AccountID       string   `json:"accountId"`
	DesiredRevision uint64   `json:"desiredRevision,string"`
	AppliedRevision uint64   `json:"appliedRevision,string"`
	State           string   `json:"state"`
	PendingEntries  []string `json:"pendingEntries"`
}

// UpdateAccountPlan edits only the owned account plan, never credentials,
// token, usage baselines, reset schedule, historical receipts or source archive.
// The encrypted business file is authoritative. nodes.json is a recoverable
// projection, not a second business writer or a cross-file transaction log.
func (s *Store) UpdateAccountPlan(ctx context.Context, id string, expected uint64, plan glivela.AccountPlan) (AccountChangeResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	invalid := errors.New("control: account update refused")
	if err := ctx.Err(); err != nil {
		return AccountChangeResult{}, err
	}
	if !glivela.ValidIdentifier(id) || expected == 0 || plan.Validate() != nil || s.business == nil || s.business.faulted || s.business.material.Ownership == nil {
		return AccountChangeResult{}, invalid
	}
	business := s.business
	index := slices.IndexFunc(business.material.Plan.Accounts, func(a glivela.ImportAccount) bool { return a.Account.ID == id })
	if index < 0 {
		return AccountChangeResult{}, invalid
	}
	current := business.material.Plan.Accounts[index].Account
	same := current.Plan == plan
	if current.DesiredRevision != expected && !(same && expected < math.MaxUint64 && current.DesiredRevision == expected+1) {
		return AccountChangeResult{}, invalid
	}
	next := business.material
	if !same {
		if current.DesiredRevision == math.MaxUint64 {
			return AccountChangeResult{}, invalid
		}
		accounts := slices.Clone(next.Plan.Accounts)
		accounts[index].Account.Plan = plan
		accounts[index].Account.DesiredRevision++
		var err error
		next.Plan, err = glivela.PlanImport(accounts)
		if err != nil {
			return AccountChangeResult{}, invalid
		}
	}
	projected, changed, err := s.projectBusinessLocked(s.nodes, next, time.Now().UTC())
	if err != nil {
		return AccountChangeResult{}, err
	}
	if err := s.saveOwnedBusinessLocked(next); err != nil {
		return AccountChangeResult{}, err
	}
	if changed {
		if err := s.commit(projected); err != nil {
			return AccountChangeResult{}, err
		}
	}
	return s.accountChangeResult(id, time.Now()), nil
}

// Account edits and accounting observations commit through the same SQLite store.
func (s *Store) saveOwnedBusinessLocked(next glivela.ImportMaterial) error {
	return s.saveSQLiteBusiness(next, false, false)
}

func (s *Store) saveSQLiteBusiness(next glivela.ImportMaterial, accountingOnly bool, telemetryOnly bool) error {
	business := s.business
	if business == nil || business.sqlite == nil || business.faulted || next.Ownership == nil || next.ServerTransportVersion != glivela.CurrentServerTransportVersion {
		return errors.New("control: owned business write refused")
	}
	database := business.sqlite
	key, err := readBusinessKey(business.keyPath)
	defer clear(key)
	intent, intentErr := readBusinessAdoptionIntent(filepath.Dir(database.path))
	if err != nil || sha256.Sum256(key) != business.keySHA256 || intentErr != nil ||
		!database.matchesIntent(intent, business.material) || !database.matchesIntent(intent, next) ||
		!reflect.DeepEqual(business.material.Ownership, next.Ownership) ||
		sha256.Sum256(next.RetainedSource) != business.sourceSHA256 ||
		!bytes.Equal(business.material.RetainedSource, next.RetainedSource) {
		business.faulted = true
		s.signalBusinessChangeLocked()
		return errors.New("control: SQLite business identity changed; explicit recovery required")
	}
	changed, err := database.persist(next, accountingOnly)
	if err != nil {
		business.faulted = true
		s.signalBusinessChangeLocked()
		return err
	}
	business.material = next
	if changed {
		if telemetryOnly {
			s.signalBusinessTelemetryLocked()
		} else {
			s.signalBusinessChangeLocked()
		}
	}
	return nil
}

func effectiveBusinessCredentials(m glivela.ImportMaterial, now time.Time) (map[string]glivela.CredentialMaterial, map[string]glivela.RouteGrant, error) {
	credentials := map[string]glivela.CredentialMaterial{}
	grants := map[string]glivela.RouteGrant{}
	endpoints := map[string]bool{}
	for _, e := range m.Endpoints {
		endpoints[e.Reality.EntryID] = !e.Retired && e.QuotaAppliedEnabled && (e.TotalBytes == 0 || e.UsedBytes < e.TotalBytes)
	}
	for _, a := range m.Plan.Accounts {
		if len(a.Credentials) == 0 {
			continue
		}
		quota, err := a.Quota()
		if err != nil {
			return nil, nil, err
		}
		active := map[string]bool{}
		for _, g := range quota.Gates {
			active[g.CredentialID] = g.Enabled
		}
		for _, c := range a.Credentials {
			c.Enabled = c.Enabled && active[c.ID] && endpoints[c.EntryID] && (a.Account.Plan.ExpiryTime == 0 || a.Account.Plan.ExpiryTime > now.UnixMilli())
			credentials[c.ID] = glivela.CredentialMaterial{Credential: c, ProtocolID: m.ProtocolSecrets[c.ID], HysteriaAuth: m.HysteriaSecrets[c.ID], HysteriaIdentity: a.HysteriaIdentities[c.ID]}
		}
		for _, g := range a.Grants {
			base, route := credentials[g.Base.ID], credentials[g.Route.ID]
			route.Credential.Enabled = route.Credential.Enabled && base.Credential.Enabled && g.Enabled
			credentials[g.Route.ID] = route
			g.Base, g.Route = base.Credential, route.Credential
			g.AppliedRev, g.RuntimeGood = 0, false
			grants[g.ID] = g
		}
	}
	// An orphan saved route credential is retained as data, never converted
	// into a native/direct authorization while waiting for a valid grant.
	routed := map[string]bool{}
	for _, g := range grants {
		routed[g.Route.ID] = true
	}
	for id, c := range credentials {
		if c.Credential.Kind == glivela.RouteCredential && !routed[id] {
			c.Credential.Enabled = false
			credentials[id] = c
		}
	}
	return credentials, grants, nil
}

func sameCredentialIdentity(a, b glivela.CredentialMaterial) bool {
	a.Credential.Enabled, b.Credential.Enabled = false, false
	return a == b
}
func sameConfiguredGrant(a, b glivela.RouteGrant) bool {
	a.Base.Enabled, b.Base.Enabled = false, false
	a.Route.Enabled, b.Route.Enabled = false, false
	return sameGrantPolicy(a, b)
}

// Preserve the source hostname as business/history data, but retain its
// previously reviewed fixed IP in the executable configuration when present.
// Native imports without a pin retain their configured DNS target. This does not
// resolve or choose a replacement target during migration or ordinary updates.
func pinnedImportedReality(endpoint glivela.ImportEndpoint) glivela.RealityEndpoint {
	current := endpoint.Reality
	current.Target = pinnedRealityTarget(current.Target, endpoint.TargetIP)
	return current
}

func pinnedRealityTarget(target, pin string) string {
	if pin == "" {
		return target
	}
	_, port, _ := net.SplitHostPort(target)
	return net.JoinHostPort(pin, port)
}

// Reproject only enrolled resources whose identities already match the owned
// inventory. This does not create/adopt containers, infer peer identities or
// recover missing transport configuration from an old source archive.
func projectBusinessEntries(nodes map[string]Node, m glivela.ImportMaterial, now time.Time) (map[string]Node, bool, error) {
	return projectBusinessEntriesWithOptions(nodes, m, now, nil, nil)
}

func (s *Store) projectBusinessLocked(nodes map[string]Node, m glivela.ImportMaterial, now time.Time) (map[string]Node, bool, error) {
	return projectBusinessEntriesWithOptions(nodes, m, now, func(id string) bool { return s.suspended(id, now) }, s.socketCutovers)
}

func projectBusinessEntriesWithOptions(nodes map[string]Node, m glivela.ImportMaterial, now time.Time, isSuspended func(string) bool, cutovers map[string]SocketCutover) (map[string]Node, bool, error) {
	if err := validateServerTransportBindings(nodes, m); err != nil {
		return nil, false, err
	}
	var pruned bool
	var pruneErr error
	nodes, pruned, pruneErr = projectPrunedEntries(nodes, m)
	if pruneErr != nil {
		return nil, false, pruneErr
	}
	credentials, grants, err := effectiveBusinessCredentials(m, now)
	if err != nil {
		return nil, false, err
	}
	next, changed, err := projectRetiredLandings(nodes, m)
	if err != nil {
		return nil, false, err
	}
	changed = changed || pruned
	nodes = next
	pendingPoolEntries := map[string]Desired{}
	for cert, node := range nodes {
		if node.Desired.Entry == nil || entryRetired(m, node.ID) {
			continue
		}
		desired := node.Desired.clone()
		plan := desired.Entry
		for i, current := range plan.RealityEndpoints {
			index := slices.IndexFunc(m.Endpoints, func(endpoint glivela.ImportEndpoint) bool {
				return endpoint.Reality.ID == current.ID && endpoint.Reality.EntryID == node.ID
			})
			if index < 0 {
				return nil, false, errors.New("control: entry target has no owned source")
			}
			expected, err := ownedRealityForNode(node, m.Endpoints[index])
			if err != nil {
				return nil, false, err
			}
			originalTarget := current.Target
			current.Target = expected.Target
			if (!reflect.DeepEqual(current, expected) || originalTarget != expected.Target && originalTarget != m.Endpoints[index].Reality.Target) && !authorizedRealityProjection(node, plan.RealityEndpoints[i], m.Endpoints[index]) && !authorizedAdvertiseHostProjection(node, plan.RealityEndpoints[i], m.Endpoints[index]) && !authorizedPublicIngressProjection(node, plan.RealityEndpoints[i], m.Endpoints[index]) {
				return nil, false, errors.New("control: entry target or TLS identity differs from owned source")
			}
			plan.RealityEndpoints[i] = expected
		}
		for i, current := range plan.Credentials {
			expected, found := credentials[current.Credential.ID]
			if !found || !sameCredentialIdentity(current, expected) {
				return nil, false, errors.New("control: entry credentials differ from owned business")
			}
			plan.Credentials[i] = expected
		}
		hasPooledGrants := false
		for i, current := range plan.Grants {
			expected, found := grants[current.ID]
			if !found || !sameConfiguredGrant(current, expected) {
				return nil, false, errors.New("control: entry grant differs from owned business")
			}
			// Applied observations are not execution policy. Preserve them when
			// adopting an already-matching plan instead of issuing a new revision.
			expected.AppliedRev, expected.RuntimeGood = current.AppliedRev, current.RuntimeGood
			plan.Grants[i] = expected
			if expected.RelayPoolID != "" || m.LandingGroupBindings[expected.ID].Revision != 0 {
				hasPooledGrants = true
			}
		}
		speedPeersChanged := desired.EntryNetwork != nil && len(desired.EntryNetwork.SpeedPeers) != 0
		if speedPeersChanged {
			desired.EntryNetwork.SpeedPeers = nil
		}
		if !speedPeersChanged && reflect.DeepEqual(plan, node.Desired.Entry) {
			continue
		}
		if hasPooledGrants {
			// Apply pooled grant updates together with RelayPool projection so
			// EntryRelayPools/RelayEdges and Grants stay consistent in one revision.
			pendingPoolEntries[cert] = desired
			continue
		}
		if plan.Revision == math.MaxUint64 {
			return nil, false, errors.New("control: entry revision exhausted")
		}
		plan.Revision++
		desired, err = newEntryDesiredVersion(*plan, *desired.EntryNetwork, desired.EntryRenderVersion)
		if err != nil {
			return nil, false, err
		}
		node.Desired, node.Receipt, node.ReportedAt, node.EntryHealthBarrierAt = desired, nil, time.Time{}, time.Time{}
		next[cert] = node
		invalidateEntryChecks(next, node.ID)
		changed = true
	}
	landingChanged, err := projectServerLandings(next, m, now, cutovers)
	if err != nil {
		return nil, false, err
	}
	for cert, staged := range pendingPoolEntries {
		node := next[cert]
		node.Desired.Entry = staged.Entry
		node.Desired.EntryNetwork = staged.EntryNetwork
		next[cert] = node
	}
	poolChanged, err := projectRelayPools(next, m, now, isSuspended, cutovers)
	if err != nil {
		return nil, false, err
	}
	for cert := range pendingPoolEntries {
		// Ensure any entry that had grant/credential changes committed a valid artifact.
		if next[cert].Desired.Validate() != nil || next[cert].Desired.Revision == nodes[cert].Desired.Revision {
			node := next[cert]
			plan := node.Desired.Entry
			if plan.Revision == math.MaxUint64 {
				return nil, false, errors.New("control: entry revision exhausted")
			}
			plan.Revision++
			updated, err := newEntryDesiredVersion(*plan, *node.Desired.EntryNetwork, glivela.XrayRenderVersion)
			if err != nil {
				return nil, false, err
			}
			node.Desired, node.Receipt, node.ReportedAt, node.EntryHealthBarrierAt = updated, nil, time.Time{}, time.Time{}
			next[cert] = node
			invalidateEntryChecks(next, node.ID)
			changed = true
		}
	}
	return next, changed || landingChanged || poolChanged, nil
}

func (s *Store) reconcileOwnedEntriesLocked(now time.Time) error {
	if s.business == nil || s.business.material.Ownership == nil {
		return nil
	}
	if s.business.faulted {
		return errors.New("control: owned business storage requires recovery")
	}
	next, changed, err := projectBusinessEntriesWithOptions(s.nodes, s.business.material, now, func(id string) bool { return s.suspended(id, now) }, s.socketCutovers)
	if err != nil {
		return err
	}
	if changed {
		return s.commit(next)
	}
	return nil
}

// This status describes entry runtime application only, not successful
// external routes, final cutover acceptance or permission to clear alarms.
func (s *Store) accountChangeResult(id string, now time.Time) AccountChangeResult {
	result := AccountChangeResult{AccountID: id, State: "saved", PendingEntries: []string{}}
	var account glivela.ImportAccount
	for _, a := range s.business.material.Plan.Accounts {
		if a.Account.ID == id {
			account = a
			result.DesiredRevision = a.Account.DesiredRevision
			result.AppliedRevision = a.Account.AppliedRevision
		}
	}
	entries := map[string]bool{}
	for _, c := range account.Credentials {
		entries[c.EntryID] = true
	}
	credentials, grants, err := effectiveBusinessCredentials(s.business.material, now)
	for id := range entries {
		if entryRetired(s.business.material, id) {
			delete(entries, id)
			continue
		}
		found := false
		for _, node := range s.nodes {
			if node.ID == id && node.Desired.Entry != nil {
				found = err == nil && runtimeFresh(node, now)
				for _, c := range account.Credentials {
					if c.EntryID == id && !slices.Contains(node.Desired.Entry.Credentials, credentials[c.ID]) {
						found = false
					}
				}
				for _, g := range account.Grants {
					if g.EntryID == id && !s.business.material.DeletedRoutes[g.ID] && !slices.ContainsFunc(node.Desired.Entry.Grants, func(current glivela.RouteGrant) bool { return sameGrantPolicy(current, grants[g.ID]) }) {
						found = false
					}
				}
			}
		}
		if !found {
			result.PendingEntries = append(result.PendingEntries, id)
		}
	}
	slices.Sort(result.PendingEntries)
	if len(entries) > 0 {
		result.State = "entry-runtime-verified"
		if len(result.PendingEntries) > 0 {
			result.State = "reconciling"
		}
	}
	return result
}
