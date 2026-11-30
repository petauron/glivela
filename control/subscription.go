package control

import (
	"context"
	"crypto/subtle"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	glivela "github.com/petauron/glivela"
	"github.com/petauron/glivela/landing"
)

var errSubscriptionMissing = errors.New("control: subscription unavailable")
var errSubscriptionUnverified = errors.New("control: subscription not verified")

type subscriptionContent struct {
	items                 []glivela.SubscriptionItem
	body                  []byte
	contentType, userInfo string
	placeholder           bool
}

// The public TLS edge belongs to the installer's existing generic ingress.
// This token-bearing origin must never bind a wildcard or public interface.
func NewSubscriptionServer(address string, store *Store) (*http.Server, error) {
	host, _, err := net.SplitHostPort(address)
	ip, parseErr := netip.ParseAddr(host)
	if err != nil || parseErr != nil || ip.Zone() != "" || !(ip.IsPrivate() || ip.IsLoopback() || netip.MustParsePrefix("100.64.0.0/10").Contains(ip)) || store == nil {
		return nil, errors.New("control: private subscription origin required")
	}
	return &http.Server{Addr: address, Handler: SubscriptionHandler(store), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 16 << 10}, nil
}

// SubscriptionHandler serves only token-authorized subscription downloads.
// It has no management/node endpoints and never accepts forwarded identity.
// The installer may publish this private origin through its generic HTTPS
// ingress; it must not weaken the separate controller's mutual TLS listener.
func SubscriptionHandler(store *Store) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		token, ok := strings.CutPrefix(r.URL.Path, "/sub/")
		if !ok || token == "" || len(token) > 512 || strings.ContainsAny(token, "/\x00\r\n") || store == nil {
			http.NotFound(w, r)
			return
		}
		query, err := url.ParseQuery(r.URL.RawQuery)
		// Reject malformed escaping and duplicate/unknown selectors rather than
		// interpreting the same sensitive request differently at the origin.
		if err != nil {
			http.Error(w, "invalid format", http.StatusBadRequest)
			return
		}
		for key, values := range query {
			if (key != "format" && key != "target" && key != "profile") || len(values) != 1 {
				http.Error(w, "invalid format", http.StatusBadRequest)
				return
			}
		}
		format, target := strings.ToLower(strings.TrimSpace(query.Get("format"))), strings.ToLower(strings.TrimSpace(query.Get("target")))
		if format != "" && format != "mihomo" && format != "links" && format != "shadowrocket" || target != "" && target != "mihomo" && target != "clash" {
			http.Error(w, "invalid format", http.StatusBadRequest)
			return
		}
		profile := query.Get("profile")
		if profile != "" && profile != "nodes" && profile != "aethersailor" || profile == "aethersailor" && format == "links" || format == "shadowrocket" && target != "" {
			http.Error(w, "invalid profile", http.StatusBadRequest)
			return
		}
		mihomo := format == "shadowrocket" || profile == "aethersailor" || format == "mihomo" || target != "" || format == "" && (strings.Contains(strings.ToLower(r.UserAgent()), "clash") || strings.Contains(strings.ToLower(r.UserAgent()), "mihomo"))
		content, err := store.subscription(r.Context(), token, mihomo)
		if errors.Is(err, errSubscriptionMissing) {
			http.NotFound(w, r)
			return
		}
		if err != nil {
			http.Error(w, "subscription temporarily unavailable", http.StatusServiceUnavailable)
			return
		}
		if profile == "aethersailor" {
			content.body, err = glivela.RenderAethersailorProfile(content.body, content.items)
			if err == nil && format == "shadowrocket" {
				content.body, err = glivela.RenderShadowrocketProfile(content.body)
				content.contentType = "text/plain; charset=utf-8"
				w.Header().Set("Content-Disposition", `attachment; filename="glivela-aethersailor.conf"`)
			}
			if err != nil {
				http.Error(w, "subscription profile unavailable", http.StatusServiceUnavailable)
				return
			}
		}
		if format == "shadowrocket" && profile != "aethersailor" {
			if content.placeholder {
				content.body, err = glivela.RenderLinksPlaceholder(false)
			} else {
				content.body, err = glivela.RenderShadowrocketNodes(content.body)
			}
			if err != nil {
				http.Error(w, "subscription nodes unavailable", http.StatusServiceUnavailable)
				return
			}
			content.contentType = "text/plain; charset=utf-8"
		}
		w.Header().Set("Content-Type", content.contentType)
		w.Header().Set("Subscription-Userinfo", content.userInfo)
		w.Header().Set("Content-Length", strconv.Itoa(len(content.body)))
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(content.body)
		}
	})
}

func (s *Store) subscription(ctx context.Context, token string, mihomo bool) (subscriptionContent, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.business == nil {
		return subscriptionContent{}, errSubscriptionMissing
	}
	m := s.business.material
	fingerprint := glivela.SubscriptionTokenFingerprint(token)
	accountID := ""
	for _, item := range m.Plan.Accounts {
		if subtle.ConstantTimeCompare([]byte(fingerprint), []byte(item.SubscriptionTokenFingerprint)) == 1 && subtle.ConstantTimeCompare([]byte(token), []byte(m.SubscriptionTokens[item.Account.ID])) == 1 {
			accountID = item.Account.ID
		}
	}
	return s.subscriptionAccountLocked(ctx, accountID, mihomo)
}

// Both the administrator's ordering view and public output use these exact
// credential, availability, quota and runtime publication gates.
func (s *Store) subscriptionAccountLocked(ctx context.Context, accountID string, mihomo bool) (subscriptionContent, error) {
	if err := ctx.Err(); err != nil {
		return subscriptionContent{}, err
	}
	if s.business != nil && s.business.faulted {
		return subscriptionContent{}, errSubscriptionUnverified
	}
	if s.business == nil || s.business.material.Ownership == nil {
		return subscriptionContent{}, errSubscriptionMissing
	}
	m := s.business.material
	var account *glivela.ImportAccount
	for i := range m.Plan.Accounts {
		if m.Plan.Accounts[i].Account.ID == accountID {
			account = &m.Plan.Accounts[i]
		}
	}
	now := time.Now().UTC()
	if account == nil || !account.Account.Plan.Enabled || account.Account.Plan.ExpiryTime > 0 && account.Account.Plan.ExpiryTime <= now.UnixMilli() {
		return subscriptionContent{}, errSubscriptionMissing
	}
	quota, err := account.Quota()
	if err != nil || !quota.Enabled {
		return subscriptionContent{}, errSubscriptionMissing
	}
	active := map[string]bool{}
	for _, gate := range quota.Gates {
		active[gate.CredentialID] = gate.Enabled
	}
	entries := []glivela.NativeEntry{}
	routes := []glivela.PublishedRoute{}
	links := map[string]string{}
	names := map[string]string{}
	byID := map[string]glivela.CredentialMaterial{}
	entryNodes := map[string]Node{}
	allEntries := map[string]Node{}
	credEnabled := map[string]bool{}
	for _, credential := range account.Credentials {
		credEnabled[credential.ID] = credential.Enabled && active[credential.ID]
	}
	hiddenNative, publishedBases, expectedRouteCreds := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, grant := range account.Grants {
		if grant.Deployable() {
			if grant.HideNative {
				hiddenNative[grant.Base.ID] = true
			}
			if credEnabled[grant.Base.ID] && credEnabled[grant.Route.ID] {
				expectedRouteCreds[grant.Route.ID] = true
			}
		}
	}
	for _, node := range s.nodes {
		if node.Desired.Entry != nil {
			allEntries[node.ID] = node
			if s.subscriptionNodeEnabled(node, now) {
				entryNodes[node.ID] = node
			}
		}
	}
	configMismatch := false
	for _, credential := range account.Credentials {
		if !credential.Enabled || !active[credential.ID] {
			continue
		}
		if credential.Kind == glivela.RouteCredential && !expectedRouteCreds[credential.ID] {
			continue
		}
		entry, found := entryNodes[credential.EntryID]
		if !found {
			if rawEntry, exists := allEntries[credential.EntryID]; exists && !s.suspended(rawEntry.ID, now) && rawEntry.TransportTail == nil {
				configMismatch = true
			}
			continue
		}
		material := glivela.CredentialMaterial{Credential: credential, ProtocolID: m.ProtocolSecrets[credential.ID], HysteriaAuth: m.HysteriaSecrets[credential.ID], HysteriaIdentity: account.HysteriaIdentities[credential.ID]}
		hasPublishableEndpoint := false
		for _, endpoint := range m.Endpoints {
			if endpoint.Reality.EntryID != credential.EntryID || endpoint.Retired || realityChangePending(endpoint) || !endpoint.QuotaAppliedEnabled || endpoint.TotalBytes > 0 && endpoint.UsedBytes >= endpoint.TotalBytes {
				continue
			}
			hasPublishableEndpoint = true
			break
		}
		if !slices.Contains(entry.Desired.Entry.Credentials, material) {
			if hasPublishableEndpoint {
				configMismatch = true
			}
			continue
		}
		for _, endpoint := range m.Endpoints {
			if endpoint.Reality.EntryID != credential.EntryID || endpoint.Retired || realityChangePending(endpoint) || !endpoint.QuotaAppliedEnabled || endpoint.TotalBytes > 0 && endpoint.UsedBytes >= endpoint.TotalBytes {
				continue
			}
			service := m.References.Services[endpoint.ServiceID]
			name := service.DisplayName
			if name == "" {
				name = service.Name
			}
			if name == "" {
				name = m.References.Applications[credential.EntryID].Name
			}
			issued := s.subscriptionNames[credential.EntryID]
			if issued != "" {
				name = issued
			}
			// Preserve explicit issued labels; fill a missing region prefix from
			// the service metadata without changing host or protocol identities.
			if prefix := importedLandingRegionPrefix(service.RegionCode); issued == "" && prefix != service.RegionCode && !strings.ContainsAny(name, "|｜") && !strings.HasPrefix(name, prefix) && len([]rune(prefix+"｜"+name)) <= glivela.MaxDisplayNameLength {
				name = prefix + "｜" + name
			}
			if endpoint.VLESSEnabled {
				if realityNodeMatches(entry, endpoint) {
					link, err := glivela.LinkForCredential(endpoint.Reality, material, name)
					if err != nil {
						return subscriptionContent{}, errSubscriptionUnverified
					}
					byID[credential.ID], links[credential.ID], names[credential.ID] = material, link, name
					if credential.Kind == glivela.NativeCredential {
						entries = append(entries, glivela.NativeEntry{Material: material, Protocol: glivela.VLESSReality, Link: link})
					}
				} else {
					configMismatch = true
				}
			}
			if credential.Kind == glivela.NativeCredential && endpoint.HysteriaEnabled {
				if endpoint.Hysteria == nil || !slices.Contains(entry.Desired.Entry.HysteriaEndpoints, *endpoint.Hysteria) {
					configMismatch = true
				} else {
					expires, err := glivela.HysteriaCertificateNotAfter(*endpoint.Hysteria)
					if err != nil || !expires.After(now) {
						continue
					}
					link, err := glivela.Hysteria2LinkForCredential(*endpoint.Hysteria, material, name+" · HY2")
					if err != nil {
						return subscriptionContent{}, errSubscriptionUnverified
					}
					entries = append(entries, glivela.NativeEntry{Material: material, Protocol: glivela.Hysteria2, Link: link})
				}
			}
		}
	}
	for _, grant := range account.Grants {
		base, baseOK := byID[grant.Base.ID]
		route, routeOK := byID[grant.Route.ID]
		entry, entryOK := entryNodes[grant.EntryID]
		if !baseOK || !routeOK || !entryOK || !grant.Deployable() || base.Credential != grant.Base || route.Credential != grant.Route {
			continue
		}
		binding := m.LandingGroupBindings[grant.ID]
		if binding.Active {
			if !slices.ContainsFunc(entry.Desired.Entry.Grants, func(current glivela.RouteGrant) bool { return sameGrantPolicy(current, grant) }) ||
				!sameLandingSelection(entry.Desired.Entry, grant.ID, binding) ||
				binding.PrimaryGroupID == "" && !s.subscriptionPeerAuthorized(entry, grant.EgressID, now, grant.PeerKey()) ||
				grant.IPv4EgressID != "" && binding.IPv4GroupID == "" && !s.subscriptionPeerAuthorized(entry, grant.IPv4EgressID, now) {
				continue
			}
		} else if grant.RelayPoolID != "" {
			if !slices.ContainsFunc(entry.Desired.Entry.Grants, func(current glivela.RouteGrant) bool { return sameGrantPolicy(current, grant) }) || !s.subscriptionPooledAuthorizedLocked(entry, grant, now) {
				continue
			}
		} else if !slices.ContainsFunc(entry.Desired.Entry.Grants, func(current glivela.RouteGrant) bool { return sameGrantPolicy(current, grant) }) || !s.subscriptionPeerAuthorized(entry, grant.EgressID, now, grant.PeerKey()) || grant.IPv4EgressID != "" && !s.subscriptionPeerAuthorized(entry, grant.IPv4EgressID, now) {
			continue
		}
		published := glivela.PublishedRoute{Grant: grant, Protocol: glivela.VLESSReality, EntryName: names[grant.Base.ID], BaseLink: links[grant.Base.ID], RouteLink: links[grant.Route.ID], BaseProtocolIdentity: base.Credential.Identity, RouteProtocolIdentity: route.Credential.Identity}
		if hiddenNative[grant.Base.ID] {
			published.Grant.HideNative = true
		}
		published.UDP = s.routeUDPApplied(entry, grant)
		if grant.RelayPoolID != "" {
			pr, ok := m.PooledRoutes[grant.ID]
			if !ok && !binding.Active || ok && pr.AccountID != grant.AccountID {
				return subscriptionContent{}, errSubscriptionUnverified
			}
			published.Name = pr.Name
			if pr.LegacyTransportID != "" {
				if issued := s.subscriptionNames[pr.LegacyTransportID]; issued != "" {
					published.Name = issued
				}
			}
			if issued := s.subscriptionNames[grant.ID]; issued != "" {
				published.Name = issued
			}
		} else if grant.ClientChainID != "" {
			resource, ok := m.ServerTransports[grant.ClientChainID]
			if !ok || resource.AccountID != grant.AccountID {
				return subscriptionContent{}, errSubscriptionUnverified
			}
			published.Name = resource.Name
			if issued := s.subscriptionNames[resource.ID]; issued != "" {
				published.Name = issued
			}
		}

		label := s.subscriptionLandingLocked(grant.EgressID)
		ipv4Label := s.subscriptionLandingLocked(grant.IPv4EgressID)
		if binding.Active {
			if binding.PrimaryGroupID != "" {
				label = SubscriptionLanding{binding.PrimaryRegion, binding.PrimarySuffix}
			}
			if binding.IPv4GroupID != "" {
				ipv4Label.RegionCode = binding.IPv4Region
			}
		}
		published.EgressRegionPrefix = importedLandingRegionPrefix(label.RegionCode)
		published.IPv4EgressRegionPrefix = importedLandingRegionPrefix(ipv4Label.RegionCode)
		published.EgressNameSuffix = label.NameSuffix
		routes = append(routes, published)
		publishedBases[grant.Base.ID] = true
	}
	// An unavailable hidden-native route must not silently republish its
	// direct credential. Keep the base only when the renderer needs it to
	// construct an authorized route (which then hides it normally).
	entries = slices.DeleteFunc(entries, func(entry glivela.NativeEntry) bool {
		return entry.Protocol == glivela.VLESSReality && hiddenNative[entry.Material.Credential.ID] && !publishedBases[entry.Material.Credential.ID]
	})
	result := subscriptionContent{contentType: "text/plain; charset=utf-8", userInfo: "upload=0; download=" + strconv.FormatInt(quota.UsedBytes, 10) + "; total=" + strconv.FormatInt(account.Account.Plan.TotalBytes, 10)}
	if account.Account.Plan.ExpiryTime > 0 {
		result.userInfo += "; expire=" + strconv.FormatInt(account.Account.Plan.ExpiryTime/1000, 10)
	}
	if len(entries) == 0 {
		if configMismatch {
			return subscriptionContent{}, errSubscriptionUnverified
		}
		result.placeholder = true
		if mihomo {
			result.body, result.items, err = glivela.RenderMihomoPlaceholder()
			result.contentType = "application/yaml; charset=utf-8"
		} else {
			result.body, err = glivela.RenderLinksPlaceholder(true)
		}
		if err != nil {
			return subscriptionContent{}, errSubscriptionUnverified
		}
		return result, nil
	}
	if mihomo {
		result.body, result.items, err = glivela.RenderMihomo(entries, account.Account.ID, glivela.FixedMode, routes, m.SubscriptionOrders[accountID].IDs)
		result.contentType = "application/yaml; charset=utf-8"
	} else {
		result.body, err = glivela.RenderLinks(entries, account.Account.ID, glivela.FixedMode, routes, m.SubscriptionOrders[accountID].IDs, true)
	}
	if err != nil {
		return subscriptionContent{}, errSubscriptionUnverified
	}
	return result, nil
}

func sameGrantPolicy(a, b glivela.RouteGrant) bool {
	a.AppliedRev, b.AppliedRev = 0, 0
	a.RuntimeGood, b.RuntimeGood = false, false
	return a == b
}

// A matching applied receipt confirms configuration capability, independently
// of transient probe health. Pending application keeps the route visible.
func (s *Store) routeUDPApplied(entry Node, grant glivela.RouteGrant) bool {
	if !grant.UDP || entry.Desired.Entry == nil || entry.Desired.EntryNetwork == nil || !udpConfigurationApplied(entry) {
		return false
	}
	groupRoute := landingGroupRoute(entry.Desired.Entry, grant.ID)
	if groupRoute.Active {
		if groupRoute.Primary.GroupID != "" && len(groupRoute.Primary.Candidates) == 0 ||
			groupRoute.IPv4.GroupID != "" && len(groupRoute.IPv4.Candidates) == 0 {
			return false
		}
	}
	if grant.RelayPoolID != "" && !groupRoute.Active {
		var pool *glivela.EntryRelayPool
		for i := range entry.Desired.Entry.RelayPools {
			if entry.Desired.Entry.RelayPools[i].Key == grant.PoolKey() {
				pool = &entry.Desired.Entry.RelayPools[i]
				break
			}
		}
		if pool == nil || !pool.UDP || len(pool.Candidates) == 0 {
			return false
		}
		var target Node
		for _, n := range s.nodes {
			if n.ID == grant.EgressID && n.Desired.Landing != nil {
				target = n
				break
			}
		}
		if target.Desired.Landing == nil || !udpConfigurationApplied(target) {
			return false
		}
		for _, cand := range pool.Candidates {
			serverKey, userKey, ok := strings.Cut(cand.LandingKey, ":")
			if !ok {
				continue
			}
			landingOK := false
			for _, l := range target.Desired.Landing.EIHListeners {
				if l.Address == cand.LandingAddress && l.Port == cand.LandingPort && l.ServerKey == serverKey {
					for _, u := range l.Users {
						if u.Role == "landing" && u.Key == userKey && u.UDP {
							landingOK = true
							break
						}
					}
				}
			}
			if !landingOK {
				continue
			}
			for _, n := range s.nodes {
				if n.ID == cand.RelayNodeID && n.Desired.Landing != nil && udpConfigurationApplied(n) {
					return true
				}
			}
		}
		return false
	}
	ids := []string{grant.EgressID}
	if grant.IPv4EgressID != "" {
		ids = append(ids, grant.IPv4EgressID)
	}
	if groupRoute.Active {
		ids = slices.DeleteFunc(ids, func(id string) bool {
			return id == grant.EgressID && groupRoute.Primary.GroupID != "" ||
				id == grant.IPv4EgressID && groupRoute.IPv4.GroupID != ""
		})
	}
	for _, id := range ids {
		found := false
		for _, n := range s.nodes {
			if n.ID != id || n.Desired.Landing == nil {
				continue
			}
			if !udpConfigurationApplied(n) {
				continue
			}
			for _, p := range entry.Desired.Entry.Peers {
				if p.EgressID != id || p.PeerKey() != grant.PeerKey() && p.PeerKey() != grant.IPv4EgressID || p.Transport.Protocol != "ss2022" {
					continue
				}
				if strings.Contains(p.Transport.Key, ":") {
					serverKey, userKey, ok := strings.Cut(p.Transport.Key, ":")
					if ok {
						for _, l := range n.Desired.Landing.EIHListeners {
							if l.Address == p.Transport.PublicAddress && l.Port == glivela.RelayPoolPort && l.ServerKey == serverKey {
								for _, u := range l.Users {
									if u.Role == "landing" && u.Key == userKey && u.UDP {
										found = true
									}
								}
							}
						}
					}
					continue
				}
				if p.Transport.ClientListenerID != "" {
					found = slices.Contains(n.Desired.Landing.UDPOverTCPListeners, p.Transport.ClientListenerID)
				} else if entry.Desired.EntryNetwork.Source != nil {
					found = slices.ContainsFunc(n.Desired.Landing.Sources, func(source landing.Source) bool {
						return source.Address == entry.Desired.EntryNetwork.Source.Address && source.UDPOverTCP
					})
				}
			}
		}
		if !found {
			return false
		}
	}
	return true
}

func udpConfigurationApplied(n Node) bool {
	return n.Receipt != nil && n.Receipt.RuntimeReady && n.Receipt.Revision == n.Desired.Revision && n.Receipt.ConfigSHA256 == n.Desired.ConfigSHA256
}

// Publication is configured authorization, not a claim of current reachability.
// Explicit suspension/maintenance and invalid configuration still withhold it.
func (s *Store) subscriptionNodeEnabled(node Node, now time.Time) bool {
	return !s.suspended(node.ID, now) && node.TransportTail == nil && node.Desired.Validate() == nil && validateNodeRole(node) == nil
}

// subscriptionPooledAuthorizedLocked authorizes a pooled three-hop route by
// checking entry, fixed landing, and pool configuration. Draining a member in
// a RelayPool never suspends a dual-role host's fixed-landing subscription, and
// an empty authorized pool preserves the subscription while routing to blocked.
func (s *Store) subscriptionPooledAuthorizedLocked(entry Node, grant glivela.RouteGrant, now time.Time) bool {
	if s.business == nil || grant.RelayPoolID == "" || entry.Desired.Entry == nil {
		return false
	}
	m := s.business.material
	if _, hasPool := m.RelayPools[grant.RelayPoolID]; !hasPool {
		return false
	}
	pr, hasPR := m.PooledRoutes[grant.ID]
	if !hasPR || pr.AccountID != grant.AccountID || pr.EntryID != grant.EntryID || pr.EgressID != grant.EgressID || pr.RelayPoolID != grant.RelayPoolID {
		return false
	}
	if !slices.ContainsFunc(entry.Desired.Entry.RelayPools, func(ep glivela.EntryRelayPool) bool { return ep.Key == grant.PoolKey() }) {
		return false
	}
	for _, node := range s.nodes {
		if node.ID == grant.EgressID && node.CertificateID == pr.LandingCertificateID && node.Desired.Landing != nil {
			return s.subscriptionNodeEnabled(node, now)
		}
	}
	return false
}

func (s *Store) subscriptionPooledReadyLocked(entry Node, grant glivela.RouteGrant, now time.Time) bool {
	if !s.subscriptionPooledAuthorizedLocked(entry, grant, now) || !s.availableRuntime(entry, now) {
		return false
	}
	var pool *glivela.EntryRelayPool
	for i := range entry.Desired.Entry.RelayPools {
		if entry.Desired.Entry.RelayPools[i].Key == grant.PoolKey() {
			pool = &entry.Desired.Entry.RelayPools[i]
			break
		}
	}
	if pool == nil || len(pool.Candidates) == 0 {
		return false
	}
	var target Node
	for _, n := range s.nodes {
		if n.ID == grant.EgressID && n.Desired.Landing != nil {
			target = n
			break
		}
	}
	if !s.availableRuntime(target, now) {
		return false
	}
	for _, cand := range pool.Candidates {
		for _, n := range s.nodes {
			if n.ID == cand.RelayNodeID && s.availableRuntime(n, now) {
				return true
			}
		}
	}
	return false
}

func (s *Store) subscriptionPeerAuthorized(entry Node, landingID string, now time.Time, path ...string) bool {
	key := landingID
	if len(path) == 1 {
		key = path[0]
	}
	for _, node := range s.nodes {
		if node.ID != landingID || node.Desired.Landing == nil || !s.subscriptionNodeEnabled(node, now) {
			continue
		}
		for _, peer := range entry.Desired.Entry.Peers {
			if peer.PeerKey() == key && peer.EgressID == landingID && peer.Transport.ClientListenerID != "" {
				_, authorized := s.boundServerTransport(entry, node, peer)
				return authorized
			}
		}
		if key != landingID {
			return false
		}
		authorized, ok := node.RouteEntries[entry.ID]
		if !ok || authorized.CertificateID != entry.CertificateID || s.nodes[authorized.CertificateID].ID != entry.ID || entry.Desired.EntryNetwork.Source == nil || authorized.Address != entry.Desired.EntryNetwork.Source.Address {
			return false
		}
		if !slices.ContainsFunc(entry.Desired.EntryNetwork.Peers, func(peer EntryPeer) bool {
			return peer.EgressID == landingID && peer.Identity.Address == node.Desired.Landing.Address
		}) {
			return false
		}
		for _, peer := range entry.Desired.Entry.Peers {
			if peer.EgressID != landingID || peer.Address != node.Desired.Landing.Address {
				continue
			}
			if strings.Contains(peer.Transport.Key, ":") {
				serverKey, userKey, cut := strings.Cut(peer.Transport.Key, ":")
				if !cut || peer.Port != glivela.RelayPoolPort || authorized.EIHAddress != peer.Transport.PublicAddress {
					continue
				}
				for _, l := range node.Desired.Landing.EIHListeners {
					if l.Address == peer.Transport.PublicAddress && l.Port == glivela.RelayPoolPort && l.ServerKey == serverKey {
						for _, u := range l.Users {
							if u.Role == "landing" && u.Key == userKey {
								return true
							}
						}
					}
				}
				continue
			}
			if node.Desired.Landing.HasServerListener() && peer.Port == node.Desired.Landing.Transport.ListenerPort() && peer.Transport == node.Desired.Landing.Transport {
				return true
			}
		}
		return false
	}
	return false
}

// Health checks only this entry's route, not unrelated entries which
// happen to share the same landing. A verifier-only legacy identity cannot
// authorize the new owned subscription.
func (s *Store) subscriptionPeerReady(entry Node, landingID string, now time.Time, path ...string) bool {
	key := landingID
	if len(path) == 1 {
		key = path[0]
	}
	for _, node := range s.nodes {
		if node.ID != landingID || !s.availableRuntime(entry, now) || !s.availableRuntime(node, now) {
			continue
		}
		for _, peer := range entry.Desired.Entry.Peers {
			if peer.PeerKey() == key && peer.EgressID == landingID && peer.Transport.ClientListenerID != "" {
				_, err := s.publicPeerAcceptanceLocked(entry.CertificateID, landingAcceptanceRequest{SnapshotID: entry.ID, Revision: entry.Desired.Revision, ConfigSHA256: entry.Desired.ConfigSHA256, PeerID: key})
				return err == nil && entryPeerFreshSource(entry, node, now, entry.Desired.EntryNetwork.Source.Address, key)
			}
		}
		if key != landingID || !entryPeerFresh(entry, node, now) {
			return false
		}
		authorized, ok := node.RouteEntries[entry.ID]
		check, hasCheck := node.Checks[entry.ID]
		if !check.IssuedAt.After(s.recoveryBarrier(entry.ID)) || !check.IssuedAt.After(s.recoveryBarrier(node.ID)) {
			return false
		}
		if !ok || !hasCheck || s.nodes[authorized.CertificateID].ID != entry.ID || check.CertificateID != authorized.CertificateID || check.Request.SnapshotID != s.business.snapshotID || !routeTargetsLanding(check.Request, node) || !entryRouteMatches(entry, check.Request) || check.Result == nil || validateRouteResult(check.Request, *check.Result) != nil || !check.Result.Passed || check.ReceivedAt.IsZero() || check.ReceivedAt.After(now) {
			return false
		}
		return true
	}
	return false
}

// Reuse the issued subscription labels for known regions. This is
// presentation only: stored region codes, route identities and transport do
// not change. Other codes and explicit display prefixes remain untouched.
func importedLandingRegionPrefix(region string) string {
	switch region {
	case "HK":
		return "🇭🇰 香港"
	case "JP":
		return "🇯🇵 日本"
	case "US":
		return "🇺🇸 美国"
	case "TW":
		return "🇹🇼 台湾"
	case "SG":
		return "🇸🇬 新加坡"
	default:
		return region
	}
}

func realityChangePending(e glivela.ImportEndpoint) bool {
	if len(e.RealityChanges) == 0 {
		return false
	}
	state := e.RealityChanges[len(e.RealityChanges)-1].State
	return state == "pending" || state == "reverting"
}
