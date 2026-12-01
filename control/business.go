package control

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	glivela "github.com/petauron/glivela"
)

// businessState is loaded only by the controller while it holds the directory
// lease. The staged checkpoint is recovery evidence. The SQLite database is
// the current source after offline ownership commit. Loading
// either does not establish runtime or end-to-end route health.
type businessState struct {
	sqlite            *businessSQLite
	snapshotID        string
	material          glivela.ImportMaterial
	keyPath           string
	faulted           bool
	fileSHA256        [32]byte
	keySHA256         [32]byte
	sourceSHA256      [32]byte
	archiveSHA256     string
	archiveStamp      archiveFileStamp
	archiveVerifiedAt time.Time
	archiveVerifies   uint64
}

type BusinessAccount struct {
	RetiredUsageBytes int64                                    `json:"retiredUsageBytes,string"`
	Account           glivela.Account                          `json:"account"`
	EntryIDs          []string                                 `json:"entryIds"`
	Schedule          glivela.ImportResetSchedule              `json:"schedule"`
	Usage             []glivela.UsageMember                    `json:"usage"`
	Traffic           map[string]glivela.ImportTrafficCounters `json:"traffic"`
}

// Browser clients must not round original 64-bit ledger values through a
// JavaScript Number. The API uses decimal strings for these fields; the owned
// state remains typed int64/uint64 and is never rewritten for presentation.
func (a BusinessAccount) MarshalJSON() ([]byte, error) {
	type plan struct {
		glivela.AccountPlan
		TotalBytes int64 `json:"totalBytes,string"`
		ExpiryTime int64 `json:"expiryTime,string"`
	}
	type account struct {
		glivela.Account
		Plan            plan   `json:"plan"`
		DesiredRevision uint64 `json:"desiredRevision,string"`
		AppliedRevision uint64 `json:"appliedRevision,string"`
	}
	type usage struct {
		glivela.UsageMember
		Baseline int64 `json:"baseline,string"`
		Observed int64 `json:"observed,string"`
	}
	type traffic struct {
		glivela.ImportTrafficCounters
		UploadBytes      int64 `json:"uploadBytes,string"`
		DownloadBytes    int64 `json:"downloadBytes,string"`
		RawUploadBytes   int64 `json:"rawUploadBytes,string"`
		RawDownloadBytes int64 `json:"rawDownloadBytes,string"`
	}
	view := struct {
		RetiredUsageBytes int64                       `json:"retiredUsageBytes,string"`
		Account           account                     `json:"account"`
		EntryIDs          []string                    `json:"entryIds"`
		Schedule          glivela.ImportResetSchedule `json:"schedule"`
		Usage             []usage                     `json:"usage"`
		Traffic           map[string]traffic          `json:"traffic"`
	}{RetiredUsageBytes: a.RetiredUsageBytes, Account: account{a.Account, plan{a.Account.Plan, a.Account.Plan.TotalBytes, a.Account.Plan.ExpiryTime}, a.Account.DesiredRevision, a.Account.AppliedRevision}, EntryIDs: append([]string{}, a.EntryIDs...), Schedule: a.Schedule, Usage: []usage{}, Traffic: map[string]traffic{}}
	if view.EntryIDs == nil {
		view.EntryIDs = []string{}
	}
	for _, member := range a.Usage {
		view.Usage = append(view.Usage, usage{member, member.Baseline, member.Observed})
	}
	for id, c := range a.Traffic {
		view.Traffic[id] = traffic{c, c.UploadBytes, c.DownloadBytes, c.RawUploadBytes, c.RawDownloadBytes}
	}
	return json.Marshal(view)
}

// BusinessInventory deliberately has no credential, subscription-token,
// endpoint-private-key, certificate-private-key or retained-source fields.
// Historical statuses are not current runtime-health evidence.
type BusinessInventory struct {
	LandingGroups     []LandingGroupView                  `json:"landingGroups,omitempty"`
	ServerTransports  []ServerTransportView               `json:"serverTransports"`
	RelayPools        []RelayPoolView                     `json:"relayPools"`
	EntryRelayConfigs map[string]glivela.EntryRelayConfig `json:"entryRelayConfigs,omitempty"`
	ObservatoryPaths  []EntryObservatoryPathView          `json:"observatoryPaths,omitempty"`
	SocketCutovers    []SocketCutoverView                 `json:"socketCutovers,omitempty"`
	Availability      availabilityState                   `json:"availability"`
	State             string                              `json:"state"`
	SnapshotID        string                              `json:"snapshotId,omitempty"`
	Accounts          []BusinessAccount                   `json:"accounts"`
	Nodes             []BusinessNode                      `json:"nodes"`
	Endpoints         []BusinessEndpoint                  `json:"endpoints"`
	Routes            []BusinessRoute                     `json:"routes"`
	Runtimes          []BusinessRuntime                   `json:"runtimes"`
}

// RouteTrafficSample projects one verified, fresh, cumulative Xray counter
// reading for a route's dedicated credential without exposing credential IDs
// or secrets. Callers diff two samples from the same core generation and
// applied revision to compute real uplink/downlink rates.
type RouteTrafficSample struct {
	StartedAt     string    `json:"startedAt"`
	SampledAt     time.Time `json:"sampledAt"`
	Revision      uint64    `json:"revision,string"`
	UploadBytes   int64     `json:"uploadBytes,string"`
	DownloadBytes int64     `json:"downloadBytes,string"`
}

// RouteCumulativeTraffic projects the route's cycle-cumulative traffic counters
// from the controller ledger without exposing credential IDs or secrets.
// LastActiveAt is populated only when non-zero cycle bytes have been recorded.
type RouteCumulativeTraffic struct {
	UploadBytes   int64  `json:"uploadBytes,string"`
	DownloadBytes int64  `json:"downloadBytes,string"`
	LastActiveAt  string `json:"lastActiveAt,omitempty"`
}

type BusinessRoute struct {
	LandingGroup      *LandingGroupBindingView `json:"landingGroup,omitempty"`
	UDP               bool                     `json:"udp"`
	RelayPoolID       string                   `json:"relayPoolId,omitempty"`
	ActiveRelays      int                      `json:"activeRelays,omitempty"`
	ActiveRelayIDs    []string                 `json:"activeRelayIds,omitempty"`
	LandingAddress    string                   `json:"landingAddress,omitempty"`
	ExpectedExit      string                   `json:"expectedExit,omitempty"`
	EgressIP          string                   `json:"egressIp,omitempty"`
	IngressFamily     string                   `json:"ingressFamily,omitempty"`
	Name              string                   `json:"name,omitempty"`
	TransportKind     string                   `json:"transportKind,omitempty"`
	IPv4TransportKind string                   `json:"ipv4TransportKind,omitempty"`
	Port              int                      `json:"port"`
	IPv4Port          int                      `json:"ipv4Port,omitempty"`
	ID                string                   `json:"id"`
	AccountID         string                   `json:"accountId"`
	EntryID           string                   `json:"entryId"`
	EgressID          string                   `json:"egressId"`
	IPv4EgressID      string                   `json:"ipv4EgressId,omitempty"`
	Enabled           bool                     `json:"enabled"`
	HideNative        bool                     `json:"hideNative"`
	State             string                   `json:"state"`
	TrafficSample     *RouteTrafficSample      `json:"trafficSample,omitempty"`
	CumulativeTraffic *RouteCumulativeTraffic  `json:"cumulativeTraffic,omitempty"`
}

type BusinessRuntime struct {
	CertificateID       string    `json:"certificateId"`
	HostID              string    `json:"hostId,omitempty"`
	ID                  string    `json:"id"`
	Role                string    `json:"role"`
	Revision            uint64    `json:"revision,string"`
	AppliedRevision     uint64    `json:"appliedRevision,string,omitempty"`
	RuntimeReady        bool      `json:"runtimeReady"`
	RelayPoolCapable    bool      `json:"relayPoolCapable,omitempty"`
	LandingGroupCapable bool      `json:"landingGroupCapable,omitempty"`
	PublicIPv4          string    `json:"publicIpv4,omitempty"`
	PublicIPv6          string    `json:"publicIpv6,omitempty"`
	EgressIP            string    `json:"egressIp,omitempty"`
	OccupiedPort24000   []string  `json:"occupiedPort24000,omitempty"`
	ReportedAt          time.Time `json:"reportedAt"`
	Peers               []string  `json:"peers"`
}

type BusinessNode struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	CenterAgentID string `json:"centerAgentId,omitempty"`
}

type BusinessEndpoint struct {
	NextResetAt string `json:"nextResetAt,omitempty"`
	ID          string `json:"id"`
	EntryID     string `json:"entryId"`
	NodeID      string `json:"nodeId"`
	ServiceID   string `json:"serviceId"`
	Name        string `json:"name"`
	RegionCode  string `json:"regionCode"`
	Retired     bool   `json:"retired"`
}

// LoadBusiness must run before serving requests and under the same directory
// lease as OpenStore. A present checkpoint without its independent storage key
// is a startup error, never a reason to initialize an empty business database.
// Bootstrap supplies a key FILE, not any business data or raw inline secrets.
func (s *Store) LoadBusiness(keyPath string) error {
	return s.loadBusiness(keyPath, false)
}

// Close closes the business database before releasing the state directory lease.
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.business == nil || s.business.sqlite == nil {
		return nil
	}
	return s.business.sqlite.db.Close()
}

func (s *Store) loadBusiness(keyPath string, allowLegacy bool) (loadErr error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.business != nil {
		return errors.New("control: business state already loaded")
	}
	for _, node := range s.nodes {
		if node.EntryQuota != nil && keyPath != "" {
			return errors.New("control: staged quota cannot load a second business owner")
		}
	}
	directory := filepath.Dir(s.path)
	owned, err := businessAdoptionStarted(directory)
	if err != nil {
		return err
	}
	if keyPath == "" {
		if owned {
			return errors.New("control: owned business requires its storage key")
		}
		_, err := os.Lstat(filepath.Join(directory, "business.pending.json"))
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return errors.New("control: business checkpoint requires its storage key")
	}
	key, err := readBusinessKey(keyPath)
	if err != nil {
		return err
	}
	defer clear(key)
	var material glivela.ImportMaterial
	var snapshot string
	var fileSHA [32]byte
	var database *businessSQLite
	if owned {
		_, statErr := os.Lstat(filepath.Join(directory, businessSQLiteFile))
		switch {
		case statErr == nil:
			database, material, err = openBusinessSQLite(directory, key)
			if err != nil {
				return err
			}
			defer func() {
				if loadErr != nil {
					database.db.Close()
					s.business = nil
				}
			}()
			snapshot = database.snapshot
		case allowLegacy && errors.Is(statErr, os.ErrNotExist):
			material, snapshot, fileSHA, err = readOwnedBusinessVersion(directory, key)
		case errors.Is(statErr, os.ErrNotExist):
			return errors.New("control: owned SQLite business database missing; migrate the stopped legacy state or restore an SQLite backup")
		default:
			return statErr
		}
	} else {
		material, snapshot, err = readStagedImport(directory, key)
	}
	if err != nil {
		return errors.New("control: business checkpoint unavailable or invalid")
	}
	presentation, err := loadSubscriptionPresentation(directory, material)
	if err != nil {
		return err
	}
	if owned {
		if err := validateSupportedForwarding(material, s.nodes); err != nil {
			return err
		}
		// Schema 0/1 checkpoints with no legacy forwarding need only the
		// version marker. Validate the resulting projection before saving it.
		if material.ServerTransportVersion != glivela.CurrentServerTransportVersion {
			material.ServerTransportVersion = glivela.CurrentServerTransportVersion
			if err := material.Validate(); err != nil {
				return errRetiredForwarding
			}
		}
	}
	if material.Ownership != nil {
		now := time.Now().UTC()
		s.business = &businessState{sqlite: database, snapshotID: snapshot, material: material, keyPath: keyPath, fileSHA256: fileSHA, keySHA256: sha256.Sum256(key), sourceSHA256: sha256.Sum256(material.RetainedSource)}
		if err := s.recoverSocketCutoversLocked(now); err != nil {
			s.business = nil
			return err
		}
		material, fileSHA = s.business.material, s.business.fileSHA256
		s.business = nil
		projected, changed, err := projectBusinessEntriesWithOptions(s.nodes, material, now, func(id string) bool { return s.suspended(id, now) }, s.socketCutovers)
		if err != nil {
			return err
		}
		if changed {
			if err := s.commit(projected); err != nil {
				return err
			}
		}
	}
	s.subscriptionNames = presentation.Names
	s.subscriptionLandings = presentation.Landings
	s.business = &businessState{sqlite: database, snapshotID: snapshot, material: material, keyPath: keyPath, fileSHA256: fileSHA, keySHA256: sha256.Sum256(key), sourceSHA256: sha256.Sum256(material.RetainedSource)}
	if owned {
		// One forward storage migration; no node plan, identity or counter changes.
		if err := s.saveOwnedBusinessLocked(material); err != nil {
			s.business = nil
			return err
		}
	}
	return nil
}

func readBusinessKey(path string) ([]byte, error) {
	invalid := errors.New("control: private 256-bit business storage key file required")
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return nil, invalid
	}
	for parent := filepath.Dir(path); parent != "/"; parent = filepath.Dir(parent) {
		info, err := os.Lstat(parent)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return nil, invalid
		}
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() != 32 {
		return nil, invalid
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, invalid
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) || !opened.Mode().IsRegular() || opened.Mode().Perm()&0077 != 0 {
		return nil, invalid
	}
	key, err := io.ReadAll(io.LimitReader(file, 33))
	if err != nil || len(key) != 32 {
		clear(key)
		return nil, invalid
	}
	return key, nil
}

// Business returns a detached, secret-free view. No caller receives a pointer
// into live account plans, ledger watermarks or the immutable source archive.
func (s *Store) Business() BusinessInventory {
	s.mu.Lock()
	defer s.mu.Unlock()
	view := BusinessInventory{State: "empty", Availability: availabilityState{Version: s.availability.Version, Revision: s.availability.Revision, Nodes: s.effectiveAvailabilities()}, Accounts: []BusinessAccount{}, Nodes: []BusinessNode{}, Endpoints: []BusinessEndpoint{}, Routes: []BusinessRoute{}, Runtimes: []BusinessRuntime{}}
	view.ServerTransports = []ServerTransportView{}
	view.RelayPools = []RelayPoolView{}
	if s.business == nil {
		// Transport-only staged controllers still own enrollment and availability;
		// they must not need to adopt the legacy ledger to pause a known source.
		names := map[string]bool{}
		for _, node := range s.nodes {
			role := "landing"
			peers := []string{}
			if node.Desired.Entry != nil {
				role = "entry"
				for _, peer := range node.Desired.EntryNetwork.Peers {
					peers = append(peers, peer.EgressID)
				}
			}
			names[node.ID] = true
			for id := range node.RouteEntries {
				names[id] = true
			}
			var appliedRev uint64
			if node.Receipt != nil {
				appliedRev = node.Receipt.Revision
			}
			capable, pubV4, pubV6, egressIP, occupied24000 := runtimeRelayMetadata(node, nil)
			view.Runtimes = append(view.Runtimes, BusinessRuntime{
				CertificateID:       node.CertificateID,
				ID:                  node.ID,
				Role:                role,
				Revision:            node.Desired.Revision,
				AppliedRevision:     appliedRev,
				RuntimeReady:        s.availableRuntime(node, time.Now()),
				RelayPoolCapable:    capable,
				LandingGroupCapable: node.LandingGroupCapable,
				PublicIPv4:          pubV4,
				PublicIPv6:          pubV6,
				EgressIP:            egressIP,
				OccupiedPort24000:   occupied24000,
				ReportedAt:          node.ReportedAt,
				Peers:               peers,
			})
			if node.EntryQuota != nil {
				view.Endpoints = append(view.Endpoints, BusinessEndpoint{ID: node.ID, EntryID: node.ID, Name: node.ID, NextResetAt: node.EntryQuota.NextResetAt.Format(time.RFC3339)})
			}
		}
		for id := range names {
			view.Nodes = append(view.Nodes, BusinessNode{ID: id, Name: id})
		}
		slices.SortFunc(view.Nodes, func(a, b BusinessNode) int { return strings.Compare(a.ID, b.ID) })
		slices.SortFunc(view.Runtimes, func(a, b BusinessRuntime) int { return strings.Compare(a.ID, b.ID) })
		return view
	}
	m := s.business.material
	for _, r := range m.ServerTransports {
		viewResource := ServerTransportView{ID: r.ID, Name: r.Name, AccountID: r.AccountID, EntryID: r.EntryID, EgressID: r.EgressID, Port: r.Listener.Port, RouteIDs: []string{}}
		for _, a := range m.Plan.Accounts {
			for _, g := range a.Grants {
				if !m.DeletedRoutes[g.ID] && !m.LandingGroupBindings[g.ID].Retires(g, r.EgressID) &&
					g.RelayPoolID == "" && g.EntryID == r.EntryID && g.EgressID == r.EgressID && g.AccountID == r.AccountID && g.ClientChainID == "" {
					viewResource.RouteIDs = append(viewResource.RouteIDs, g.ID)
				}
			}
		}
		slices.Sort(viewResource.RouteIDs)
		view.ServerTransports = append(view.ServerTransports, viewResource)
	}
	slices.SortFunc(view.ServerTransports, func(a, b ServerTransportView) int { return strings.Compare(a.ID, b.ID) })
	view.State, view.SnapshotID = "awaiting-handover", s.business.snapshotID
	if m.Ownership != nil {
		// Ownership is independent of node and route acceptance below.
		view.State = "owned"
	}
	if s.business.faulted {
		view.State = "storage-unverified"
	}
	prunedHosts := map[string]bool{}
	for id := range m.PrunedEntries {
		prunedHosts[m.References.Applications[id].NodeID] = true
	}
	for id, app := range m.References.Applications {
		if _, pruned := m.PrunedEntries[id]; !pruned {
			delete(prunedHosts, app.NodeID)
		}
	}
	for _, node := range s.nodes {
		if _, pruned := m.PrunedEntries[node.ID]; !pruned {
			delete(prunedHosts, runtimeHostID(m, node))
		}
	}
	for id, node := range m.References.Nodes {
		if prunedHosts[id] {
			continue
		}
		view.Nodes = append(view.Nodes, BusinessNode{ID: id, Name: node.Name, CenterAgentID: s.hostBindings[id]})
	}
	slices.SortFunc(view.Nodes, func(a, b BusinessNode) int { return strings.Compare(a.ID, b.ID) })
	for _, endpoint := range m.Endpoints {
		service := m.References.Services[endpoint.ServiceID]
		app := m.References.Applications[service.ApplicationID]
		view.Endpoints = append(view.Endpoints, BusinessEndpoint{NextResetAt: endpoint.ResetSchedule.NextResetAt, ID: endpoint.Reality.ID, EntryID: endpoint.Reality.EntryID, NodeID: app.NodeID, ServiceID: endpoint.ServiceID, Name: app.Name, RegionCode: service.RegionCode, Retired: endpoint.Retired})
	}
	slices.SortFunc(view.Endpoints, func(a, b BusinessEndpoint) int { return strings.Compare(a.ID, b.ID) })
	now := time.Now().UTC()
	view.RelayPools = s.relayPoolViewsLocked(now)
	view.LandingGroups = s.landingGroupViewsLocked(now)
	if len(m.EntryRelayConfigs) > 0 {
		view.EntryRelayConfigs = make(map[string]glivela.EntryRelayConfig, len(m.EntryRelayConfigs))
		for id, cfg := range m.EntryRelayConfigs {
			copyCfg := cfg
			if cfg.Observatory != nil {
				obs := *cfg.Observatory
				copyCfg.Observatory = &obs
			}
			view.EntryRelayConfigs[id] = copyCfg
		}
	}
	view.ObservatoryPaths = s.observatoryPathViewsLocked()
	view.SocketCutovers = s.socketCutoverViewsLocked(now)
	activeEndpoints := map[string]bool{}
	for _, endpoint := range m.Endpoints {
		if !endpoint.Retired {
			activeEndpoints[endpoint.Reality.EntryID] = true
		}
	}
	credentials, grants, projectionErr := effectiveBusinessCredentials(m, now)
	var verifiedTrafficByEntry map[string]*verifiedEntryTraffic
	if m.Ownership != nil && !s.business.faulted && projectionErr == nil {
		verifiedTrafficByEntry = make(map[string]*verifiedEntryTraffic)
		for _, entry := range s.nodes {
			if entry.Desired.Entry == nil {
				continue
			}
			if snap := s.verifiedEntryTrafficLocked(entry, now); snap != nil {
				verifiedTrafficByEntry[entry.ID] = snap
			}
		}
	}
	for _, item := range m.Plan.Accounts {
		entryIDs := []string{}
		account := BusinessAccount{RetiredUsageBytes: item.RetiredUsageBytes, Account: item.Account, EntryIDs: entryIDs, Schedule: m.ResetSchedules[item.Account.ID], Usage: append([]glivela.UsageMember{}, item.Usage...), Traffic: map[string]glivela.ImportTrafficCounters{}}
		for _, credential := range item.Credentials {
			account.Traffic[credential.ID] = m.TrafficCounters[credential.ID]
			if credential.Kind == glivela.NativeCredential && activeEndpoints[credential.EntryID] && !entryRetired(m, credential.EntryID) {
				entryIDs = append(entryIDs, credential.EntryID)
			}
		}
		slices.Sort(entryIDs)
		account.EntryIDs = slices.Compact(entryIDs)
		view.Accounts = append(view.Accounts, account)
		for _, grant := range item.Grants {
			if m.DeletedRoutes[grant.ID] || entryRetired(m, grant.EntryID) {
				continue
			}
			state := "unverified"
			binding := m.LandingGroupBindings[grant.ID]
			var landingGroup *LandingGroupBindingView
			if binding.Revision != 0 {
				for _, entry := range s.nodes {
					if entry.ID == grant.EntryID {
						info := s.landingGroupBindingViewLocked(entry, grant.ID, binding, now)
						landingGroup = &info
						break
					}
				}
			}
			if !grant.Enabled {
				state = "disabled"
			} else if m.Ownership != nil && !s.business.faulted {
				effective := grants[grant.ID]
				if projectionErr == nil && !effective.Deployable() {
					state = "policy-disabled"
				}
				for _, entry := range s.nodes {
					if projectionErr != nil || entry.ID != grant.EntryID || entry.Desired.Entry == nil || !effective.Deployable() || !s.availableRuntime(entry, now) {
						continue
					}
					if binding.Active {
						if s.landingGroupBindingReadyLocked(entry, grant, binding, now) {
							state = "verified"
						}
						continue
					}
					if grant.RelayPoolID != "" {
						if slices.Contains(entry.Desired.Entry.Credentials, credentials[grant.Base.ID]) && slices.Contains(entry.Desired.Entry.Credentials, credentials[grant.Route.ID]) && slices.ContainsFunc(entry.Desired.Entry.Grants, func(current glivela.RouteGrant) bool { return sameGrantPolicy(current, effective) }) && s.subscriptionPooledReadyLocked(entry, grant, now) {
							state = "verified"
						}
						continue
					}
					if slices.Contains(entry.Desired.Entry.Credentials, credentials[grant.Base.ID]) && slices.Contains(entry.Desired.Entry.Credentials, credentials[grant.Route.ID]) && slices.ContainsFunc(entry.Desired.Entry.Grants, func(current glivela.RouteGrant) bool { return sameGrantPolicy(current, effective) }) && s.subscriptionPeerReady(entry, grant.EgressID, now, grant.PeerKey()) && (grant.IPv4EgressID == "" || s.subscriptionPeerReady(entry, grant.IPv4EgressID, now)) {
						state = "verified"
					}
				}
			}
			if s.suspended(grant.EntryID, now) || !binding.Replaces(grant, grant.EgressID) && s.suspended(grant.EgressID, now) ||
				!binding.Replaces(grant, grant.IPv4EgressID) && s.suspended(grant.IPv4EgressID, now) {
				state = "temporarily-suspended"
			}
			port, ipv4Port, activeRelays := 0, 0, 0
			var activeRelayIDs []string
			var trafficSample *RouteTrafficSample
			if verifiedTrafficByEntry != nil && grant.Enabled && state != "disabled" && state != "policy-disabled" && state != "temporarily-suspended" {
				if snap := verifiedTrafficByEntry[grant.EntryID]; snap != nil {
					trafficSample = snap.routeSample(grants[grant.ID], credentials[grant.Route.ID])
				}
			}
			var cumulativeTraffic *RouteCumulativeTraffic
			if counter, ok := m.TrafficCounters[grant.Route.ID]; ok && counter.UploadBytes >= 0 && counter.DownloadBytes >= 0 {
				lastActiveAt := ""
				if counter.UploadBytes > 0 || counter.DownloadBytes > 0 {
					lastActiveAt = counter.ObservedAt
				}
				cumulativeTraffic = &RouteCumulativeTraffic{
					UploadBytes:   counter.UploadBytes,
					DownloadBytes: counter.DownloadBytes,
					LastActiveAt:  lastActiveAt,
				}
			}
			var matchedPeer, matchedIPv4Peer *glivela.RoutePeer
			for _, entry := range s.nodes {
				if entry.ID != grant.EntryID || entry.Desired.Entry == nil {
					continue
				}
				if binding.Active {
					groupRoute := landingGroupRoute(entry.Desired.Entry, grant.ID)
					if binding.PrimaryGroupID != "" {
						port = glivela.RelayPoolPort
					}
					if binding.IPv4GroupID != "" {
						ipv4Port = glivela.RelayPoolPort
					}
					if grant.RelayPoolID != "" {
						usedEdges := map[string]bool{}
						for _, candidate := range groupRoute.Primary.Candidates {
							usedEdges[candidate.RelayEdgeID] = true
						}
						for _, edge := range entry.Desired.Entry.RelayEdges {
							if usedEdges[edge.ID] && !slices.Contains(activeRelayIDs, edge.RelayNodeID) {
								activeRelayIDs = append(activeRelayIDs, edge.RelayNodeID)
							}
						}
						activeRelays = len(activeRelayIDs)
						continue
					}
				}
				if grant.RelayPoolID != "" {
					port = glivela.RelayPoolPort
					for _, ep := range entry.Desired.Entry.RelayPools {
						if ep.Key == grant.PoolKey() {
							activeRelays = len(ep.Candidates)
							if len(ep.Candidates) > 0 {
								activeRelayIDs = make([]string, 0, len(ep.Candidates))
								for _, cand := range ep.Candidates {
									activeRelayIDs = append(activeRelayIDs, cand.RelayNodeID)
								}
							}
						}
					}
					continue
				}
				for _, peer := range entry.Desired.Entry.Peers {
					if peer.PeerKey() == grant.PeerKey() && !binding.Replaces(grant, grant.EgressID) {
						port = peer.Port
						copied := peer
						matchedPeer = &copied
					}
					if peer.EgressID == grant.IPv4EgressID && !binding.Replaces(grant, grant.IPv4EgressID) {
						ipv4Port = peer.Port
						copied := peer
						matchedIPv4Peer = &copied
					}
				}
			}
			var landingAddress, expectedExit, egressIP, ingressFamily, routeName string
			if pr, hasPR := m.PooledRoutes[grant.ID]; hasPR {
				landingAddress = pr.LandingAddress
				expectedExit = pr.ExpectedExit
				egressIP = pr.EgressIP
				ingressFamily = pr.IngressFamily
				routeName = pr.Name
			}
			view.Routes = append(view.Routes, BusinessRoute{
				LandingGroup:      landingGroup,
				UDP:               grant.UDP,
				RelayPoolID:       grant.RelayPoolID,
				ActiveRelays:      activeRelays,
				ActiveRelayIDs:    activeRelayIDs,
				LandingAddress:    landingAddress,
				ExpectedExit:      expectedExit,
				EgressIP:          egressIP,
				IngressFamily:     ingressFamily,
				Name:              routeName,
				TransportKind:     routeTransportKind(grant, binding, matchedPeer),
				IPv4TransportKind: routeIPv4TransportKind(grant, binding, matchedIPv4Peer),
				Port:              port,
				IPv4Port:          ipv4Port,
				ID:                grant.ID,
				AccountID:         grant.AccountID,
				EntryID:           grant.EntryID,
				EgressID:          grant.EgressID,
				IPv4EgressID:      grant.IPv4EgressID,
				Enabled:           grant.Enabled,
				HideNative:        grant.HideNative,
				State:             state,
				TrafficSample:     trafficSample,
				CumulativeTraffic: cumulativeTraffic,
			})
		}
	}
	for _, node := range s.nodes {
		if entryRetired(m, node.ID) {
			continue
		}
		hostID := runtimeHostID(m, node)
		if _, referenced := m.References.Nodes[node.ID]; hostID == "" && !referenced {
			// A freshly enrolled runtime may not yet be referenced by the
			// imported business inventory. Keep its own stable runtime ID as
			// a display-only association target; never add it to the ledger.
			view.Nodes = append(view.Nodes, BusinessNode{ID: node.ID, Name: node.ID, CenterAgentID: s.hostBindings[node.ID]})
		}
		role := "landing"
		peers := []string{}
		if node.Desired.Entry != nil {
			role = "entry"
			for _, peer := range node.Desired.EntryNetwork.Peers {
				peers = append(peers, peer.EgressID)
			}
		}
		slices.Sort(peers)
		var appliedRev uint64
		if node.Receipt != nil {
			appliedRev = node.Receipt.Revision
		}
		capable, pubV4, pubV6, egressIP, occupied24000 := runtimeRelayMetadata(node, &m)
		view.Runtimes = append(view.Runtimes, BusinessRuntime{
			CertificateID:       node.CertificateID,
			HostID:              hostID,
			ID:                  node.ID,
			Role:                role,
			Revision:            node.Desired.Revision,
			AppliedRevision:     appliedRev,
			RuntimeReady:        s.availableRuntime(node, time.Now()),
			RelayPoolCapable:    capable,
			LandingGroupCapable: node.LandingGroupCapable,
			PublicIPv4:          pubV4,
			PublicIPv6:          pubV6,
			EgressIP:            egressIP,
			OccupiedPort24000:   occupied24000,
			ReportedAt:          node.ReportedAt,
			Peers:               peers,
		})
	}
	slices.SortFunc(view.Nodes, func(a, b BusinessNode) int { return strings.Compare(a.ID, b.ID) })
	slices.SortFunc(view.Runtimes, func(a, b BusinessRuntime) int { return strings.Compare(a.ID, b.ID) })
	slices.SortFunc(view.Routes, func(a, b BusinessRoute) int { return strings.Compare(a.ID, b.ID) })
	return view
}

type verifiedEntryTraffic struct {
	sample   *EntryTraffic
	revision uint64
	creds    map[string]glivela.CredentialMaterial
	grants   map[string]glivela.RouteGrant
}

func (s *Store) verifiedEntryTrafficLocked(entry Node, now time.Time) *verifiedEntryTraffic {
	if entry.Desired.Entry == nil || !s.availableRuntime(entry, now) {
		return nil
	}
	sample := entry.Receipt.Traffic
	if sample == nil || validateEntryTraffic(entry.Desired, sample) != nil || nodeSampleInFuture(sample.SampledAt, now) || now.Sub(sample.SampledAt) > time.Minute {
		return nil
	}
	if barrier := s.recoveryBarrier(entry.ID); !barrier.IsZero() && !sample.SampledAt.After(barrier) {
		return nil
	}
	creds := make(map[string]glivela.CredentialMaterial, len(entry.Desired.Entry.Credentials))
	for _, cred := range entry.Desired.Entry.Credentials {
		creds[cred.Credential.ID] = cred
	}
	grants := make(map[string]glivela.RouteGrant, len(entry.Desired.Entry.Grants))
	for _, grant := range entry.Desired.Entry.Grants {
		grants[grant.ID] = grant
	}
	return &verifiedEntryTraffic{
		sample:   sample,
		revision: entry.Receipt.Revision,
		creds:    creds,
		grants:   grants,
	}
}

func (v *verifiedEntryTraffic) routeSample(effective glivela.RouteGrant, routeCred glivela.CredentialMaterial) *RouteTrafficSample {
	if v == nil || !effective.Deployable() {
		return nil
	}
	appliedCred, hasCred := v.creds[effective.Route.ID]
	if !hasCred || appliedCred != routeCred {
		return nil
	}
	appliedGrant, hasGrant := v.grants[effective.ID]
	if !hasGrant || !sameGrantPolicy(appliedGrant, effective) {
		return nil
	}
	counter, found := v.sample.Counters[effective.Route.ID]
	if !found || counter.Upload < 0 || counter.Download < 0 {
		return nil
	}
	return &RouteTrafficSample{
		StartedAt:     v.sample.StartedAt,
		SampledAt:     v.sample.SampledAt,
		Revision:      v.revision,
		UploadBytes:   counter.Upload,
		DownloadBytes: counter.Download,
	}
}

func peerTransportKind(peer *glivela.RoutePeer) string {
	if peer == nil {
		return ""
	}
	if peer.Transport.PrivateLink != nil {
		return "lan-ss2022"
	}
	if strings.Contains(peer.Transport.Key, ":") {
		return "ss2022-eih"
	}
	if peer.Transport.Protocol == "ss2022" {
		if glivela.PublicTransportIPv6(peer.Transport.PublicAddress) {
			return "ipv6-ss2022"
		}
		if peer.Transport.PublicAddress != "" {
			return "public-ss2022"
		}
		return "ss2022"
	}
	return "socks"
}

func routeTransportKind(grant glivela.RouteGrant, binding glivela.LandingGroupBinding, peer *glivela.RoutePeer) string {
	if grant.RelayPoolID != "" {
		return "relay-pool-eih"
	}
	if binding.Active && binding.PrimaryGroupID != "" {
		return "landing-group-eih"
	}
	return peerTransportKind(peer)
}

func routeIPv4TransportKind(grant glivela.RouteGrant, binding glivela.LandingGroupBinding, peer *glivela.RoutePeer) string {
	if binding.Active && binding.IPv4GroupID != "" {
		return "landing-group-eih"
	}
	if grant.IPv4EgressID == "" {
		return ""
	}
	return peerTransportKind(peer)
}
