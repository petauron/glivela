package control

import (
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"strings"
	"time"

	glivela "github.com/petauron/glivela"
	"github.com/petauron/glivela/landing"
)

type accountPlanInput struct {
	TotalBytes *int64 `json:"totalBytes,string"`
	ExpiryTime *int64 `json:"expiryTime,string"`
	ResetDays  *int   `json:"resetDays"`
	Enabled    *bool  `json:"enabled"`
}

func (p *accountPlanInput) value() (glivela.AccountPlan, error) {
	if p == nil || p.TotalBytes == nil || p.ExpiryTime == nil || p.ResetDays == nil || p.Enabled == nil {
		return glivela.AccountPlan{}, errors.New("control: complete account plan required")
	}
	plan := glivela.AccountPlan{TotalBytes: *p.TotalBytes, ExpiryTime: *p.ExpiryTime, ResetDays: *p.ResetDays, Enabled: *p.Enabled}
	return plan, plan.Validate()
}

// controllerHandler separates locally enrolled management certificates from
// node certificates on the same authenticated Glivela listener. Neither a
// request field nor a CA signature alone grants administrative authority.
func controllerHandler(store *Store, administrators []string) (http.Handler, error) {
	if store == nil || len(administrators) > 16 {
		return nil, errors.New("control: invalid controller administration")
	}
	admins := make(map[string]bool, len(administrators))
	for _, certificate := range administrators {
		if !glivela.ValidIdentity(certificate) || admins[certificate] {
			return nil, errors.New("control: invalid management certificate inventory")
		}
		admins[certificate] = true
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	for certificate, node := range store.nodes {
		if admins[certificate] {
			return nil, errors.New("control: management and node identities must differ")
		}
		for _, check := range node.Checks {
			if admins[check.CertificateID] {
				return nil, errors.New("control: management and verifier identities must differ")
			}
		}
		for _, entry := range node.RouteEntries {
			if admins[entry.CertificateID] {
				return nil, errors.New("control: management and entry identities must differ")
			}
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.TLS == nil || len(r.TLS.VerifiedChains) == 0 || len(r.TLS.PeerCertificates) == 0 {
			http.Error(w, "client authentication required", http.StatusUnauthorized)
			return
		}
		admin := admins[CertificateID(r.TLS.PeerCertificates[0])]
		if admin && store.managementUI != nil && (r.URL.Path == "/" || strings.HasPrefix(r.URL.Path, "/ui/")) {
			store.managementUI.ServeHTTP(w, r)
			return
		}
		if !strings.HasPrefix(r.URL.Path, "/v1/admin/") {
			if admin {
				http.Error(w, "management identity cannot report node state", http.StatusForbidden)
				return
			}
			store.mu.Lock()
			node, enrolled := store.nodes[CertificateID(r.TLS.PeerCertificates[0])]
			retired := enrolled && store.entryRetiredLocked(node.ID)
			store.mu.Unlock()
			if retired {
				http.Error(w, "node is retired", http.StatusForbidden)
				return
			}
			http.Error(w, "node operation requires gRPC", http.StatusNotFound)
			return
		}
		if !admin {
			http.Error(w, "management authorization required", http.StatusForbidden)
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/v1/admin/business/events" {
			if r.Header.Get("Sec-Fetch-Site") == "cross-site" || r.Header.Get("Origin") != "" && r.Header.Get("Origin") != "https://"+r.Host {
				http.Error(w, "same-origin management request required", http.StatusForbidden)
				return
			}
			scope, ok := parseBusinessWatchQuery(r.URL.RawQuery)
			if !ok {
				http.Error(w, "invalid business event scope", http.StatusBadRequest)
				return
			}
			store.serveBusinessEvents(w, r, scope)
			return
		}
		if r.Method != http.MethodPost || r.URL.RawQuery != "" {
			http.Error(w, "unsupported management request", http.StatusNotFound)
			return
		}
		contentType, _, contentErr := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if contentErr != nil || contentType != "application/json" || r.Header.Get("Origin") != "" && r.Header.Get("Origin") != "https://"+r.Host || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			http.Error(w, "same-origin JSON management request required", http.StatusForbidden)
			return
		}
		switch r.URL.Path {
		case "/v1/admin/host-binding":
			var request struct {
				NodeID          string `json:"nodeId"`
				ExpectedAgentID string `json:"expectedAgentId"`
				AgentID         string `json:"agentId"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid host binding", http.StatusBadRequest)
				return
			}
			if store.BindHost(r.Context(), request.NodeID, request.ExpectedAgentID, request.AgentID) != nil {
				http.Error(w, "host binding changed or unavailable", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(struct {
				Saved bool `json:"saved"`
			}{true})
		case "/v1/admin/ip-quality":
			store.manageQuality(w, r)
		case "/v1/admin/node-egress":
			var input NodeEgressChange
			if decode(http.MaxBytesReader(w, r.Body, 4096), &input) != nil {
				http.Error(w, "egress_invalid_policy", http.StatusBadRequest)
				return
			}
			view, err := store.ChangeNodeEgress(r.Context(), input)
			if err != nil {
				var reason nodeEgressError
				if errors.As(err, &reason) {
					http.Error(w, string(reason), http.StatusConflict)
				} else {
					http.Error(w, "egress_unavailable", http.StatusConflict)
				}
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(view)
		case "/v1/admin/network-optimization":
			store.manageNetwork(w, r)
		case "/v1/admin/path-mtu":
			store.managePathMTU(w, r)
		case "/v1/admin/center-retirement":
			var input CenterRetirementRequest
			if decode(http.MaxBytesReader(w, r.Body, 4096), &input) != nil {
				http.Error(w, "invalid Center retirement request", http.StatusBadRequest)
				return
			}
			result, err := store.CenterRetirement(r.Context(), input)
			if err != nil {
				http.Error(w, "Center retirement blocked by identity, maintenance or an active dependency", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(result)
		case "/v1/admin/retire-landing":
			var input RetireLandingChange
			if decode(http.MaxBytesReader(w, r.Body, 4096), &input) != nil {
				http.Error(w, "invalid retirement request", http.StatusBadRequest)
				return
			}
			if store.RetireLanding(r.Context(), input) != nil {
				http.Error(w, "landing retirement not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(struct {
				Retired bool `json:"retired"`
			}{true})
		case "/v1/admin/retire-returned-entry":
			var input RetireLandingChange
			if decode(http.MaxBytesReader(w, r.Body, 4096), &input) != nil {
				http.Error(w, "invalid returned entry retirement", http.StatusBadRequest)
				return
			}
			if store.RetireReturnedEntry(r.Context(), input) != nil {
				http.Error(w, "returned entry retirement not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(struct {
				Retired bool `json:"retired"`
			}{true})
		case "/v1/admin/prune-retired-entry":
			var input PruneRetiredEntryChange
			if decode(http.MaxBytesReader(w, r.Body, 4096), &input) != nil {
				http.Error(w, "invalid cleanup request", http.StatusBadRequest)
				return
			}
			if store.PruneRetiredEntry(r.Context(), input) != nil {
				http.Error(w, "retired entry cleanup not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(struct {
				Pruned bool `json:"pruned"`
			}{true})
		case "/v1/admin/retire-entry":
			var input RetireEntryChange
			if decode(http.MaxBytesReader(w, r.Body, 4096), &input) != nil {
				http.Error(w, "invalid retirement request", http.StatusBadRequest)
				return
			}
			if store.RetireEntry(r.Context(), input) != nil {
				http.Error(w, "entry retirement not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(struct {
				Retired bool `json:"retired"`
			}{true})
		case "/v1/admin/availability":
			var input struct {
				ID               string    `json:"id"`
				Reason           string    `json:"reason"`
				ResumeAt         time.Time `json:"resumeAt"`
				ExpectedRevision uint64    `json:"expectedRevision,string"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &input) != nil {
				http.Error(w, "invalid availability request", http.StatusBadRequest)
				return
			}
			if input.ID != "" {
				if err := store.setAvailability(r.Context(), input.ID, input.Reason, input.ResumeAt, input.ExpectedRevision); err != nil {
					http.Error(w, entryChangeError(err, "availability change refused"), http.StatusConflict)
					return
				}
			}
			store.mu.Lock()
			defer store.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(store.availability)
		case "/v1/admin/backup":
			var input struct{}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &input) != nil {
				http.Error(w, "invalid backup request", http.StatusBadRequest)
				return
			}
			if store.Business().State != "owned" || store.BackupController(time.Now()) != nil {
				http.Error(w, "controller backup not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(struct {
				BackedUp bool `json:"backedUp"`
			}{true})
		case "/v1/admin/subscription-order":
			var request SubscriptionOrderChange
			if decode(http.MaxBytesReader(w, r.Body, 1<<20), &request) != nil {
				http.Error(w, "invalid subscription order request", http.StatusBadRequest)
				return
			}
			view, err := store.ChangeSubscriptionOrder(r.Context(), request)
			if err != nil {
				http.Error(w, "subscription order or publication inventory changed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(view)
		case "/v1/admin/subscription-landing":
			var request struct {
				ID       string               `json:"id"`
				Expected *SubscriptionLanding `json:"expected,omitempty"`
				Value    *SubscriptionLanding `json:"value,omitempty"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid landing presentation request", http.StatusBadRequest)
				return
			}
			value, err := store.SubscriptionLanding(r.Context(), request.ID, request.Expected, request.Value)
			if err != nil {
				http.Error(w, "landing presentation changed or unavailable", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(value)
		case "/v1/admin/subscription-names":
			var request struct {
				Expected map[string]string `json:"expected"`
				Names    map[string]string `json:"names"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 1<<20), &request) != nil {
				http.Error(w, "invalid subscription names request", http.StatusBadRequest)
				return
			}
			if store.ChangeSubscriptionNames(r.Context(), request.Expected, request.Names) != nil {
				http.Error(w, "subscription names changed or unavailable", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(struct {
				Saved bool `json:"saved"`
			}{true})
		case "/v1/admin/account-subscription":
			var request struct {
				AccountID string `json:"accountId"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid subscription disclosure request", http.StatusBadRequest)
				return
			}
			link, err := store.SubscriptionURL(r.Context(), request.AccountID)
			if err != nil {
				http.Error(w, "subscription identity or published origin unavailable", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(struct {
				URL string `json:"subscriptionUrl"`
			}{link})
		case "/v1/admin/link-speeds":
			var request struct {
				Start *SpeedRequest `json:"start,omitempty"`
				After *uint64       `json:"afterRevision,string,omitempty"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid speed request", 400)
				return
			}
			if request.Start != nil && request.After != nil {
				http.Error(w, "invalid speed request", 400)
				return
			}
			controller := http.NewResponseController(w)
			if err := controller.SetWriteDeadline(time.Now().Add(store.watchSpeedWait() + speedWatchWriteMargin)); err != nil && !errors.Is(err, http.ErrNotSupported) {
				http.Error(w, "speed wait deadlines unavailable", 503)
				return
			}
			if request.Start != nil {
				if _, err := store.StartSpeed(*request.Start, CertificateID(r.TLS.PeerCertificates[0])); err != nil {
					http.Error(w, err.Error(), 409)
					return
				}
			}
			result, err := store.WatchSpeeds(r.Context(), request.After)
			if err != nil {
				if r.Context().Err() != nil {
					return
				}
				http.Error(w, "speed state unavailable", 503)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(result)
		case "/v1/admin/route-latencies":
			var request struct {
				Refresh bool `json:"refresh"`
				Force   bool `json:"force"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid latency request", http.StatusBadRequest)
				return
			}
			views, err := store.RouteLatencies(request.Refresh, request.Force)
			if err != nil {
				http.Error(w, "latency request unavailable", http.StatusServiceUnavailable)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(struct {
				Latencies []LatencyView `json:"latencies"`
			}{views})
		case "/v1/admin/server-transports":
			var input ServerTransportChange
			if decode(http.MaxBytesReader(w, r.Body, 64<<10), &input) != nil {
				http.Error(w, "invalid server transport request", http.StatusBadRequest)
				return
			}
			if store.ChangeServerTransport(r.Context(), input) != nil {
				http.Error(w, "server transport change not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(struct {
				Saved bool `json:"saved"`
			}{true})
		case "/v1/admin/landing-groups":
			var input LandingGroupChange
			if decode(http.MaxBytesReader(w, r.Body, 64<<10), &input) != nil {
				http.Error(w, "invalid landing group request", http.StatusBadRequest)
				return
			}
			if err := store.ChangeLandingGroup(r.Context(), input); err != nil {
				http.Error(w, "landing group change not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"saved":true}`))
		case "/v1/admin/landing-group-routes":
			var input LandingGroupBindingChange
			if decode(http.MaxBytesReader(w, r.Body, 8192), &input) != nil {
				http.Error(w, "invalid landing group route request", http.StatusBadRequest)
				return
			}
			if err := store.ChangeLandingGroupBinding(r.Context(), input); err != nil {
				http.Error(w, "landing group route change not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"saved":true}`))
		case "/v1/admin/relay-pools":
			var input RelayPoolChange
			if decode(http.MaxBytesReader(w, r.Body, 64<<10), &input) != nil {
				http.Error(w, "invalid relay pool request", http.StatusBadRequest)
				return
			}
			result, err := store.ChangeRelayPool(r.Context(), input)
			if err != nil {
				http.Error(w, "relay pool change not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(result)
		case "/v1/admin/entry-observatory":
			var input EntryRelayConfigChange
			if decode(http.MaxBytesReader(w, r.Body, 8192), &input) != nil {
				http.Error(w, "invalid entry observatory request", http.StatusBadRequest)
				return
			}
			view, err := store.ChangeEntryRelayConfig(r.Context(), input)
			if err != nil {
				http.Error(w, "entry observatory change not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(view)
		case "/v1/admin/socket-cutover":
			var input SocketCutoverRequest
			if decode(http.MaxBytesReader(w, r.Body, 8192), &input) != nil {
				http.Error(w, "invalid socket cutover request", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			switch input.Action {
			case "inspect":
				plan, err := store.InspectSocketCutover(input.TargetNodeID, input.Address)
				if err != nil {
					http.Error(w, "socket cutover inspection unavailable", http.StatusConflict)
					return
				}
				_ = json.NewEncoder(w).Encode(plan)
			case "start":
				view, err := store.StartSocketCutoverWithScope(r.Context(), input.TargetNodeID, input.Address, input.ExpectedTargetRevision, input.ExpectedScopeDigest)
				if err != nil {
					http.Error(w, "socket cutover start refused", http.StatusConflict)
					return
				}
				w.WriteHeader(http.StatusAccepted)
				_ = json.NewEncoder(w).Encode(view)
			case "advance":
				view, err := store.AdvanceSocketCutover(r.Context(), input.CutoverID)
				if err != nil {
					http.Error(w, "socket cutover advance refused", http.StatusConflict)
					return
				}
				w.WriteHeader(http.StatusAccepted)
				_ = json.NewEncoder(w).Encode(view)
			case "rollback":
				view, err := store.RollbackSocketCutover(r.Context(), input.CutoverID)
				if err != nil {
					http.Error(w, "socket cutover rollback refused", http.StatusConflict)
					return
				}
				w.WriteHeader(http.StatusAccepted)
				_ = json.NewEncoder(w).Encode(view)
			default:
				http.Error(w, "unsupported socket cutover action", http.StatusBadRequest)
			}
		case "/v1/admin/routes":
			var request RouteChange
			if decode(http.MaxBytesReader(w, r.Body, 8192), &request) != nil {
				http.Error(w, "invalid route request", http.StatusBadRequest)
				return
			}
			status, err := store.ChangeRoute(r.Context(), request)
			if err != nil {
				http.Error(w, "route change not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(status)
		case "/v1/admin/accounts":
			var request struct {
				ID       string            `json:"id"`
				Name     string            `json:"name"`
				EntryIDs []string          `json:"entryIds"`
				Plan     *accountPlanInput `json:"plan"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 256<<10), &request) != nil {
				http.Error(w, "invalid account creation request", http.StatusBadRequest)
				return
			}
			plan, err := request.Plan.value()
			if err != nil {
				http.Error(w, "complete account plan required", http.StatusBadRequest)
				return
			}
			created, err := store.CreateAccount(r.Context(), request.ID, request.Name, plan, request.EntryIDs)
			if err != nil {
				http.Error(w, entryChangeError(err, "account creation not confirmed"), http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(created)
		case "/v1/admin/account-reset":
			var request struct {
				AccountID        string `json:"accountId"`
				ExpectedRevision uint64 `json:"expectedRevision,string"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid account reset request", http.StatusBadRequest)
				return
			}
			status, err := store.ResetAccountUsage(r.Context(), request.AccountID, request.ExpectedRevision)
			if err != nil {
				http.Error(w, "account reset not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(status)
		case "/v1/admin/account-plan":
			var request struct {
				AccountID        string            `json:"accountId"`
				ExpectedRevision uint64            `json:"expectedRevision,string"`
				Plan             *accountPlanInput `json:"plan"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil || request.Plan == nil || request.Plan.TotalBytes == nil || request.Plan.ExpiryTime == nil || request.Plan.ResetDays == nil || request.Plan.Enabled == nil || !glivela.ValidIdentifier(request.AccountID) || request.ExpectedRevision == 0 {
				http.Error(w, "complete account plan required", http.StatusBadRequest)
				return
			}
			plan := glivela.AccountPlan{TotalBytes: *request.Plan.TotalBytes, ExpiryTime: *request.Plan.ExpiryTime, ResetDays: *request.Plan.ResetDays, Enabled: *request.Plan.Enabled}
			if plan.Validate() != nil {
				http.Error(w, "invalid account plan", http.StatusBadRequest)
				return
			}
			status, err := store.UpdateAccountPlan(r.Context(), request.AccountID, request.ExpectedRevision, plan)
			if err != nil {
				http.Error(w, "account update not confirmed", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(status)
		case "/v1/admin/entries/refresh-prepared-quota":
			var request struct {
				ID              string          `json:"id"`
				CertificateID   string          `json:"certificateId"`
				ExpectedCutover time.Time       `json:"expectedCutoverAt"`
				Quota           *EntryQuotaSeed `json:"quota"`
				RouteHealth     map[string]bool `json:"routeHealth"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil || request.Quota == nil || !glivela.ValidIdentifier(request.ID) || !glivela.ValidIdentity(request.CertificateID) || admins[request.CertificateID] {
				http.Error(w, "invalid prepared quota refresh", http.StatusBadRequest)
				return
			}
			if err := store.RefreshPreparedEntryQuota(request.ID, request.CertificateID, request.ExpectedCutover, *request.Quota, request.RouteHealth); err != nil {
				http.Error(w, "prepared quota refresh refused", http.StatusConflict)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		case "/v1/admin/probe-targets":
			var request ProbeUpdate
			if decode(http.MaxBytesReader(w, r.Body, maxMessage), &request) != nil {
				http.Error(w, "invalid probe update", http.StatusBadRequest)
				return
			}
			if store.UpdateProbeTargets(request) != nil {
				http.Error(w, "probe update refused", http.StatusConflict)
				return
			}
			w.WriteHeader(http.StatusAccepted)
		case "/v1/admin/private-transport":
			var request TransportSwitch
			if decode(http.MaxBytesReader(w, r.Body, maxMessage), &request) != nil {
				http.Error(w, "invalid transport request", http.StatusBadRequest)
				return
			}
			if store.SwitchPrivateTransport(request) != nil {
				http.Error(w, "transport switch refused", http.StatusConflict)
				return
			}
			w.WriteHeader(http.StatusAccepted)
		case "/v1/admin/entries/rebind":
			var request EntryRebind
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid entry recovery binding", http.StatusBadRequest)
				return
			}
			if err := store.RebindEntry(r.Context(), request); err != nil {
				http.Error(w, "entry recovery binding refused", http.StatusConflict)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		case "/v1/admin/endpoints":
			var request EndpointRegistration
			if decode(http.MaxBytesReader(w, r.Body, maxMessage), &request) != nil || admins[request.CertificateID] {
				http.Error(w, "invalid fresh endpoint", http.StatusBadRequest)
				return
			}
			if err := store.RegisterEndpoint(r.Context(), request); err != nil {
				http.Error(w, entryChangeError(err, "endpoint registration refused"), http.StatusConflict)
				return
			}
			w.WriteHeader(http.StatusAccepted)
		case "/v1/admin/entry-dns":
			var request struct {
				EntryID string `json:"entryId"`
				Check   bool   `json:"check,omitempty"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil || !glivela.ValidIdentifier(request.EntryID) {
				http.Error(w, "invalid entry DNS request", http.StatusBadRequest)
				return
			}
			view, err := store.inspectEntryDNS(r.Context(), request.EntryID, request.Check)
			if err != nil {
				http.Error(w, "entry DNS unavailable", http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(view)
		case "/v1/admin/entries":
			var request struct {
				PreviousVerifierCertificateID string           `json:"previousVerifierCertificateId,omitempty"`
				ID                            string           `json:"id"`
				CertificateID                 string           `json:"certificateId"`
				Plan                          glivela.XrayPlan `json:"plan"`
				Network                       *EntryNetwork    `json:"network"`
				Quota                         *EntryQuotaSeed  `json:"quota,omitempty"`
			}
			if decode(http.MaxBytesReader(w, r.Body, maxMessage), &request) != nil || request.Network == nil || !glivela.ValidIdentifier(request.ID) || !glivela.ValidIdentity(request.CertificateID) || admins[request.CertificateID] || admins[request.PreviousVerifierCertificateID] {
				http.Error(w, "invalid entry identity or plan", http.StatusBadRequest)
				return
			}
			desired, err := NewEntryDesired(request.Plan, *request.Network)
			if err != nil {
				http.Error(w, "invalid entry policy", http.StatusBadRequest)
				return
			}
			var quota *EntryQuota
			if request.Quota != nil {
				quota, desired, err = newEntryQuota(*request.Quota, desired)
				if err != nil {
					http.Error(w, "invalid entry quota handover", http.StatusBadRequest)
					return
				}
			}
			if err := store.put(Node{ID: request.ID, CertificateID: request.CertificateID, Desired: desired, EntryQuota: quota}, request.PreviousVerifierCertificateID); err != nil {
				http.Error(w, "entry update refused", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(struct {
				Revision     uint64 `json:"revision"`
				ConfigSHA256 string `json:"configSha256"`
			}{desired.Revision, desired.ConfigSHA256})
		case "/v1/admin/public-ingress":
			var request PublicIngressChange
			if decode(http.MaxBytesReader(w, r.Body, 8192), &request) != nil {
				http.Error(w, "invalid public ingress change", http.StatusBadRequest)
				return
			}
			view, err := store.ChangePublicIngress(r.Context(), request)
			if err != nil {
				http.Error(w, entryChangeError(err, "public ingress change refused; refresh actual state"), http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(view)
		case "/v1/admin/private-listener":
			var request PrivateListenerChange
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid private listener change", http.StatusBadRequest)
				return
			}
			view, err := store.ChangePrivateListener(r.Context(), request)
			if err != nil {
				http.Error(w, "private listener change refused; refresh actual state", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(view)
		case "/v1/admin/advertise-host":
			var request AdvertiseHostChange
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid subscription host change", http.StatusBadRequest)
				return
			}
			view, err := store.ChangeAdvertiseHost(r.Context(), request)
			if err != nil {
				http.Error(w, entryChangeError(err, "subscription host change refused; refresh actual state"), http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(view)
		case "/v1/admin/reality-target":
			var request RealityChangeInput
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid target change", http.StatusBadRequest)
				return
			}
			view, err := store.ChangeRealityTarget(r.Context(), request)
			if err != nil {
				http.Error(w, entryChangeError(err, "target change refused; refresh actual state"), http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(view)
		case "/v1/admin/business":
			var request struct{}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid business inventory request", http.StatusBadRequest)
				return
			}
			raw, err := store.businessEventSnapshot()
			if err != nil {
				http.Error(w, "business inventory unavailable", http.StatusServiceUnavailable)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(raw)
		case "/v1/admin/landings":
			var request struct {
				ID            string                `json:"id"`
				CertificateID string                `json:"certificateId"`
				Plan          landing.Plan          `json:"plan"`
				RouteEntries  map[string]RouteEntry `json:"routeEntries"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 64<<10), &request) != nil || !glivela.ValidIdentifier(request.ID) || !glivela.ValidIdentity(request.CertificateID) || admins[request.CertificateID] {
				http.Error(w, "invalid landing identity or plan", http.StatusBadRequest)
				return
			}
			desired, err := NewDesired(request.Plan)
			if err != nil {
				http.Error(w, "invalid landing policy", http.StatusBadRequest)
				return
			}
			for _, entry := range request.RouteEntries {
				if admins[entry.CertificateID] {
					http.Error(w, "entry identity required", http.StatusBadRequest)
					return
				}
			}
			if store.Put(Node{ID: request.ID, CertificateID: request.CertificateID, Desired: desired, RouteEntries: request.RouteEntries}) != nil {
				http.Error(w, "landing update refused", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(struct {
				Revision     uint64 `json:"revision"`
				ConfigSHA256 string `json:"configSha256"`
			}{desired.Revision, desired.ConfigSHA256})
		case "/v1/admin/route-checks":
			var request struct {
				Checks []RouteCheck `json:"checks"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 256<<10), &request) != nil {
				http.Error(w, "invalid route inventory", http.StatusBadRequest)
				return
			}
			for _, check := range request.Checks {
				if admins[check.CertificateID] {
					http.Error(w, "verifier identity required", http.StatusBadRequest)
					return
				}
			}
			if store.AssignRouteChecks(request.Checks) != nil {
				http.Error(w, "route assignment refused", http.StatusConflict)
				return
			}
			w.WriteHeader(http.StatusAccepted) // Queued is not verified or migrated.
		case "/v1/admin/route-acceptance":
			var request struct {
				LandingID    string `json:"landingId"`
				SnapshotID   string `json:"snapshotId"`
				Revision     uint64 `json:"revision"`
				ConfigSHA256 string `json:"configSha256"`
			}
			if decode(http.MaxBytesReader(w, r.Body, 4096), &request) != nil {
				http.Error(w, "invalid acceptance identity", http.StatusBadRequest)
				return
			}
			status, err := store.AcceptLandingRoutes(request.LandingID, request.SnapshotID, request.Revision, request.ConfigSHA256)
			if err != nil {
				http.Error(w, "route acceptance unavailable", http.StatusConflict)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(status)
		default:
			http.Error(w, "unsupported management request", http.StatusNotFound)
		}
	}), nil
}
