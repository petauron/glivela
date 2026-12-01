package glivela

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

const (
	DefaultRealityPort      = 443
	RealityBackendPort      = 10443
	DefaultLandingSOCKSPort = 1080
	XrayAPIListenPort       = 10085
	XrayMinimumClient       = "0.0.0"
)

type CredentialMaterial struct {
	Credential       Credential `json:"credential"`
	ProtocolID       string     `json:"protocolId"`
	HysteriaAuth     string     `json:"hysteriaAuth,omitempty"`
	HysteriaIdentity string     `json:"hysteriaIdentity,omitempty"`
}

func (m CredentialMaterial) Validate() error {
	if m.Credential.Validate() != nil {
		return errors.New("glivela: invalid credential material")
	}
	if _, err := uuid.Parse(m.ProtocolID); err != nil || Identity(m.ProtocolID) != m.Credential.Identity {
		return errors.New("glivela: credential secret does not match its identity")
	}
	if (m.HysteriaAuth == "") != (m.HysteriaIdentity == "") || m.HysteriaAuth != "" && (len(m.HysteriaAuth) > 512 || Identity(m.HysteriaAuth) != m.HysteriaIdentity) {
		return errors.New("glivela: Hysteria credential secret does not match its identity")
	}
	if m.Credential.Kind == RouteCredential && m.HysteriaAuth != "" {
		return errors.New("glivela: routed credentials cannot use Hysteria")
	}
	return nil
}

type RealityEndpoint struct {
	ID                string   `json:"id"`
	EntryID           string   `json:"entryId"`
	InboundTag        string   `json:"inboundTag"`
	ListenAddress     string   `json:"listenAddress"`
	IPv4ListenAddress string   `json:"ipv4ListenAddress,omitempty"`
	ListenPort        int      `json:"listenPort"`
	AdvertiseHost     string   `json:"advertiseHost"`
	AdvertisePort     int      `json:"advertisePort"`
	Target            string   `json:"target"`
	ServerNames       []string `json:"serverNames"`
	PrivateKey        string   `json:"privateKey"`
	PublicKey         string   `json:"publicKey"`
	ShortIDs          []string `json:"shortIds"`
	Fingerprint       string   `json:"fingerprint"`
}

type HysteriaEndpoint struct {
	ID             string `json:"id"`
	EntryID        string `json:"entryId"`
	InboundTag     string `json:"inboundTag"`
	ListenPort     int    `json:"listenPort"`
	AdvertiseHost  string `json:"advertiseHost"`
	AdvertisePort  int    `json:"advertisePort"`
	ServerName     string `json:"serverName"`
	CertificatePEM string `json:"certificatePem"`
	PrivateKeyPEM  string `json:"privateKeyPem"`
}

func (e HysteriaEndpoint) Validate() error {
	if e.validateSubscription() != nil || !validInboundTag(e.InboundTag) || !validPort(e.ListenPort) || len(e.CertificatePEM) > 64<<10 || len(e.PrivateKeyPEM) > 64<<10 {
		return errors.New("glivela: invalid Hysteria endpoint")
	}
	pair, err := tls.X509KeyPair([]byte(e.CertificatePEM), []byte(e.PrivateKeyPEM))
	if err != nil || len(pair.Certificate) == 0 {
		return errors.New("glivela: invalid Hysteria certificate")
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil || leaf.VerifyHostname(e.ServerName) != nil {
		return errors.New("glivela: Hysteria certificate does not cover its server name")
	}
	return nil
}

func (e HysteriaEndpoint) validateSubscription() error {
	if !ValidIdentifier(e.ID) || !ValidIdentifier(e.EntryID) || !validPort(e.AdvertisePort) || !validShareHost(e.AdvertiseHost) || !validServerName(e.ServerName) {
		return errors.New("glivela: invalid Hysteria subscription endpoint")
	}
	return nil
}

func HysteriaCertificateNotAfter(endpoint HysteriaEndpoint) (time.Time, error) {
	if endpoint.Validate() != nil {
		return time.Time{}, errors.New("glivela: invalid Hysteria endpoint")
	}
	pair, _ := tls.X509KeyPair([]byte(endpoint.CertificatePEM), []byte(endpoint.PrivateKeyPEM))
	leaf, _ := x509.ParseCertificate(pair.Certificate[0])
	return leaf.NotAfter.UTC(), nil
}

func (e RealityEndpoint) Validate() error {
	address, addressErr := netip.ParseAddr(e.ListenAddress)
	if e.validateSubscription() != nil || !validInboundTag(e.InboundTag) || addressErr != nil || !(privateServiceIPv4(address) || address.Is6() && CompositePublicIP(address)) || address.String() != e.ListenAddress || (e.ListenPort < 1024 && !(e.ListenPort == DefaultRealityPort && (privateServiceIPv4(address) || address.Is6() && CompositePublicIP(address)))) || !validPort(e.ListenPort) || !validRealityTarget(e.Target) || strings.TrimSpace(e.PrivateKey) == "" || len(e.PrivateKey) > 256 {
		return errors.New("glivela: invalid REALITY endpoint")
	}
	if e.IPv4ListenAddress != "" {
		ipv4, err := netip.ParseAddr(e.IPv4ListenAddress)
		if err != nil || !ipv4.Is4() || !CompositePublicIP(ipv4) || ipv4.String() != e.IPv4ListenAddress || !address.Is6() || !CompositePublicIP(address) || e.ListenPort != DefaultRealityPort || e.AdvertisePort != DefaultRealityPort || !validInboundTag(e.InboundTag+"-ipv4") {
			return errors.New("glivela: dual-stack REALITY requires exact public IPv6/IPv4 listeners on443")
		}
	}
	return nil
}

// One logical endpoint retains its credentials, routes and user counters across
// two exact sockets. No wildcard binding or second account is introduced.
type RealityListenerBinding struct {
	Address, Tag  string
	ProxyProtocol bool
}

func (e RealityEndpoint) ListenerBindings() []RealityListenerBinding {
	bindings := []RealityListenerBinding{{Address: e.ListenAddress, Tag: e.InboundTag, ProxyProtocol: privateServiceIPv4(netip.MustParseAddr(e.ListenAddress))}}
	if e.IPv4ListenAddress != "" {
		bindings = append(bindings, RealityListenerBinding{Address: e.IPv4ListenAddress, Tag: e.InboundTag + "-ipv4"})
	}
	return bindings
}
func (e RealityEndpoint) InboundTags() []string {
	tags := []string{e.InboundTag}
	if e.IPv4ListenAddress != "" {
		tags = append(tags, e.InboundTag+"-ipv4")
	}
	return tags
}

func (e RealityEndpoint) validateSubscription() error {
	if !ValidIdentifier(e.ID) || !ValidIdentifier(e.EntryID) || !validPort(e.AdvertisePort) || !validShareHost(e.AdvertiseHost) || strings.TrimSpace(e.PublicKey) == "" || len(e.PublicKey) > 256 || len(e.ServerNames) == 0 || len(e.ServerNames) > 16 || len(e.ShortIDs) == 0 || len(e.ShortIDs) > 16 {
		return errors.New("glivela: invalid REALITY subscription endpoint")
	}
	seenNames, seenIDs := map[string]bool{}, map[string]bool{}
	for _, name := range e.ServerNames {
		if !validServerName(name) || seenNames[name] {
			return errors.New("glivela: invalid REALITY server name")
		}
		seenNames[name] = true
	}
	for _, shortID := range e.ShortIDs {
		if !validShortID(shortID) || seenIDs[shortID] {
			return errors.New("glivela: invalid REALITY short ID")
		}
		seenIDs[shortID] = true
	}
	if e.Fingerprint != "" && !ValidIdentifier(e.Fingerprint) {
		return errors.New("glivela: invalid REALITY fingerprint")
	}
	return nil
}

type RoutePeer struct {
	ClientChainID string            `json:"clientChainId,omitempty"`
	Relay         *ClientChainRelay `json:"relay,omitempty"`
	Transport     PrivateTransport  `json:"transport,omitzero"`
	EgressID      string            `json:"egressId"`
	Address       string            `json:"address"`
	Port          int               `json:"port"`
	ExitFamily    EgressPolicy      `json:"exitFamily,omitempty"`
	Ready         bool              `json:"ready,omitempty"`
}

func (p RoutePeer) PeerKey() string {
	if p.ClientChainID != "" {
		return p.ClientChainID
	}
	return p.EgressID
}

func (p RoutePeer) Validate() error {
	if (p.Relay == nil) != (p.ClientChainID == "") {
		return errors.New("glivela: incomplete three-hop peer")
	}
	if p.Relay != nil && (p.Transport.PrivateLink != nil || !ValidIdentifier(p.ClientChainID) || p.ClientChainID == p.EgressID || p.Transport.ClientListenerID != p.ClientChainID || p.Relay.ValidateServerRelay(p.Transport) != nil) {
		return errors.New("glivela: invalid three-hop peer")
	}
	address, err := netip.ParseAddr(p.Address)
	if !ValidIdentifier(p.EgressID) || err != nil || !privateServiceIPv4(address) || !validPort(p.Port) || p.Transport.Validate() != nil || p.Transport.PublicAddress != "" && p.Port != p.Transport.ListenerPort() {
		return errors.New("glivela: invalid route peer")
	}
	return nil
}

type XrayPlan struct {
	ClientLinks       []PrivateClientPolicy `json:"clientLinks,omitempty"`
	PublicSSH         *PublicSSHPolicy      `json:"publicSSH,omitempty"`
	Observatory       *ObservatoryConfig    `json:"observatory,omitempty"`
	RelayEdges        []EntryRelayEdge      `json:"relayEdges,omitempty"`
	RelayPools        []EntryRelayPool      `json:"relayPools,omitempty"`
	LandingRoutes     []EntryLandingRoute   `json:"landingRoutes,omitempty"`
	Revision          uint64                `json:"revision"`
	NativeEgress      EgressPolicy          `json:"nativeEgress,omitempty"`
	RealityEndpoints  []RealityEndpoint     `json:"realityEndpoints,omitempty"`
	HysteriaEndpoints []HysteriaEndpoint    `json:"hysteriaEndpoints,omitempty"`
	Credentials       []CredentialMaterial  `json:"credentials"`
	Grants            []RouteGrant          `json:"grants"`
	Peers             []RoutePeer           `json:"peers"`
}

// XrayRenderVersion identifies the deterministic entry configuration format.
// Bit zero retains the REALITY UDP 443 policy. Bit one removes the retired
// management-port blacklist. Bit two enables automatic TCP family fallback.
// Bit three selects IPv6 resolver transport for explicit IPv6-only entries.
// Bit four permits explicitly scoped provider-LAN client sockets.
// Bit five enables explicitly authorized UDP-over-TCP server routes.
// Bit six disables Xray access logging while retaining warning/error logs.
// Bit seven enables dynamic relay pools, burstObservatory and ObservatoryService.
// Versions 0..3, 7, 15, 31 and 63 remain immutable snapshot readers.
const XrayRenderVersion uint8 = 255

func RenderXrayConfiguration(plan XrayPlan) ([]byte, error) {
	return renderXrayConfiguration(plan, XrayRenderVersion)
}

func renderXrayConfiguration(plan XrayPlan, version uint8) ([]byte, error) {
	base := version &^ 64
	if base > 3 && base != 7 && base != 15 && base != 31 && base != 63 && base != 191 {
		return nil, errors.New("glivela: unsupported Xray render version")
	}
	if base >= 2 {
		plan.PublicSSH = nil // Retired field is read only for historical artifacts.
	}
	if len(plan.ClientLinks) != 0 && base&16 == 0 {
		return nil, errors.New("glivela: private client links require the current runtime")
	}
	if base&32 == 0 && slices.ContainsFunc(plan.Grants, func(g RouteGrant) bool { return g.UDP }) {
		return nil, errors.New("glivela: UDP forwarding requires the current entry format")
	}
	if base&128 == 0 && (plan.Observatory != nil || len(plan.RelayEdges) != 0 || len(plan.RelayPools) != 0 || slices.ContainsFunc(plan.Grants, func(g RouteGrant) bool { return g.RelayPoolID != "" })) {
		return nil, errors.New("glivela: relay pools require the current entry format")
	}
	if version != XrayRenderVersion && len(plan.LandingRoutes) > 0 {
		return nil, errors.New("glivela: landing groups require the current entry format")
	}
	projection, err := prepareXrayProjection(plan)
	if err != nil {
		return nil, err
	}
	inbounds := []any{
		map[string]any{"listen": "127.0.0.1", "port": XrayAPIListenPort, "protocol": "dokodemo-door", "settings": map[string]any{"address": "127.0.0.1"}, "tag": "api"},
	}
	for _, endpoint := range projection.realityEndpoints {
		clients := make([]any, 0, len(projection.credentials[endpoint.EntryID]))
		for _, material := range projection.credentials[endpoint.EntryID] {
			clients = append(clients, map[string]any{
				"email": material.Credential.User,
				"flow":  "xtls-rprx-vision",
				"id":    material.ProtocolID,
				"level": 0,
			})
		}
		for _, binding := range endpoint.ListenerBindings() {
			inbounds = append(inbounds, map[string]any{
				"listen":   binding.Address,
				"port":     endpoint.ListenPort,
				"protocol": "vless",
				"tag":      binding.Tag,
				"settings": map[string]any{"clients": clients, "decryption": "none"},
				// Restore HTTP/TLS hostnames when a client sends a resolved IP, so
				// the final SOCKS egress can resolve the destination in its own family.
				"sniffing": map[string]any{"enabled": true, "destOverride": []string{"http", "tls"}, "routeOnly": false},
				"streamSettings": map[string]any{
					"method":      "raw",
					"rawSettings": map[string]any{"acceptProxyProtocol": binding.ProxyProtocol, "header": map[string]any{"type": "none"}},
					"security":    "reality",
					"realitySettings": map[string]any{
						"show": false, "xver": 0, "target": endpoint.Target,
						"serverNames": slices.Clone(endpoint.ServerNames), "privateKey": endpoint.PrivateKey,
						"minClientVer": XrayMinimumClient, "maxClientVer": "", "maxTimediff": 0,
						"shortIds": slices.Clone(endpoint.ShortIDs),
					},
				},
			})
		}
	}
	for _, endpoint := range projection.hysteriaEndpoints {
		users := make([]any, 0, len(projection.credentials[endpoint.EntryID]))
		for _, material := range projection.credentials[endpoint.EntryID] {
			if material.Credential.Kind != NativeCredential {
				continue
			}
			users = append(users, map[string]any{
				"email": material.Credential.User,
				"auth":  material.HysteriaAuth,
				"level": 0,
			})
		}
		inbounds = append(inbounds, map[string]any{
			"listen":   "0.0.0.0",
			"port":     endpoint.ListenPort,
			"protocol": "hysteria",
			"tag":      endpoint.InboundTag,
			"settings": map[string]any{"version": 2, "users": users},
			"streamSettings": map[string]any{
				"method":   "hysteria",
				"security": "tls",
				"hysteriaSettings": map[string]any{
					"version": 2, "udpIdleTimeout": 60,
					"masquerade": map[string]any{"type": ""},
				},
				"tlsSettings": map[string]any{
					"serverName": endpoint.ServerName, "alpn": []string{"h3"}, "minVersion": "1.3",
					"certificates": []any{map[string]any{
						"certificate": strings.Split(strings.TrimSpace(endpoint.CertificatePEM), "\n"),
						"key":         strings.Split(strings.TrimSpace(endpoint.PrivateKeyPEM), "\n"),
						"usage":       "encipherment",
					}},
				},
			},
		})
	}

	resolverAddresses := []string{"1.1.1.1", "1.0.0.1"}
	resolverCIDRs := []string{"1.1.1.1/32", "1.0.0.1/32"}
	resolverStrategy := "UseIPv4"
	resolverDoH := []string{"https+local://1.1.1.1/dns-query", "https+local://8.8.8.8/dns-query"}
	if base&8 != 0 && plan.NativeEgress == EgressIPv6Only {
		resolverAddresses = []string{"2606:4700:4700::1111", "2606:4700:4700::1001"}
		resolverCIDRs = []string{"2606:4700:4700::1111/128", "2606:4700:4700::1001/128"}
		resolverStrategy = "UseIPv6"
		resolverDoH = []string{"https+local://[2606:4700:4700::1111]/dns-query", "https+local://[2606:4700:4700::1001]/dns-query"}
	}
	outbounds := []any{nativeXrayOutbound(plan.NativeEgress, base&4 != 0), map[string]any{"protocol": "freedom", "tag": "resolver", "settings": map[string]any{"domainStrategy": resolverStrategy, "finalRules": []any{
		map[string]any{"action": "allow", "ip": resolverCIDRs, "port": "53", "network": "tcp,udp"},
		map[string]any{"action": "block", "ip": []string{"0.0.0.0/0", "::/0"}},
	}}}}
	rules := []any{
		map[string]any{"type": "field", "inboundTag": []string{"api"}, "outboundTag": "api"},
		map[string]any{"type": "field", "inboundTag": []string{"resolver"}, "ip": resolverCIDRs, "port": "53", "network": "tcp,udp", "outboundTag": "resolver"},
		map[string]any{"type": "field", "inboundTag": []string{"resolver"}, "outboundTag": "blocked"},
	}
	// Apply the Vision destination policy only to managed REALITY inbounds.
	// Keep API/resolver traffic and other protocols outside this scope.
	if base&1 != 0 {
		for _, endpoint := range projection.realityEndpoints {
			rules = append(rules, map[string]any{
				"type": "field", "inboundTag": []string{endpoint.InboundTag},
				"network": "udp", "port": "443", "outboundTag": "blocked",
			})
		}
	}
	if base < 2 && plan.PublicSSH != nil {
		addresses := slices.Clone(plan.PublicSSH.HostPublicAddresses)
		slices.Sort(addresses)
		rules = append(rules, map[string]any{"type": "field", "network": "tcp", "port": "22", "ip": addresses, "outboundTag": "blocked"})
	}
	for _, link := range plan.ClientLinks {
		tag := "private-client-" + link.ID
		users := []string{}
		for _, material := range plan.Credentials {
			c := material.Credential
			if c.Enabled && c.Kind == NativeCredential && c.AccountID == link.AccountID {
				users = append(users, c.User)
			}
		}
		slices.Sort(users)
		outbounds = append(outbounds, map[string]any{"tag": tag, "protocol": "freedom", "sendThrough": link.Source, "settings": map[string]any{"domainStrategy": "UseIPv4", "finalRules": []any{
			map[string]any{"action": "allow", "ip": []string{link.Address + "/32"}, "port": strconv.Itoa(link.Port), "network": "tcp"},
			map[string]any{"action": "block", "ip": []string{"0.0.0.0/0", "::/0"}},
		}}})
		rules = append(rules, map[string]any{"type": "field", "user": users, "network": "tcp", "ip": []string{link.Address + "/32"}, "port": strconv.Itoa(link.Port), "outboundTag": tag})
	}
	composite := false
	balancers := []any{}
	observedSelectors := []string{}
	emittedPools := map[string]bool{}
	for _, edge := range projection.relayEdges {
		outbounds = append(outbounds, map[string]any{
			"tag":         RelayEdgeOutboundTag(edge.ID),
			"protocol":    "shadowsocks",
			"sendThrough": edge.Source,
			"settings": map[string]any{
				"servers": []any{map[string]any{
					"address":  edge.Address,
					"port":     edge.Port,
					"method":   SS2022Method,
					"password": edge.Key,
				}},
			},
		})
	}
	for _, grant := range projection.grants {
		if route, ok := projection.landingRoutes[grant.ID]; ok {
			primaryField, primaryTag := "outboundTag", routeOutboundTag(grant.ID)
			ipv4Field, ipv4Tag := "outboundTag", primaryTag+"-ipv4"
			if route.Primary.GroupID != "" {
				primaryField, primaryTag = renderLandingGroupLeg(grant, route.Primary, false, route.Active, plan.Revision, &outbounds, &balancers, &observedSelectors)
			}
			if route.IPv4.GroupID != "" {
				ipv4Field, ipv4Tag = renderLandingGroupLeg(grant, route.IPv4, true, route.Active, plan.Revision, &outbounds, &balancers, &observedSelectors)
			}
			if route.Active {
				if grant.IPv4EgressID == "" {
					network := "tcp"
					if grant.UDP {
						network = "tcp,udp"
					}
					rules = append(rules,
						map[string]any{"type": "field", "inboundTag": []string{grant.InboundTag}, "user": []string{grant.Route.User}, "network": network, primaryField: primaryTag},
						map[string]any{"type": "field", "user": []string{grant.Route.User}, "outboundTag": "blocked"},
					)
				} else {
					composite = true
					if route.Primary.GroupID == "" {
						out := projection.peers[grant.PeerKey()].outbound(primaryTag, grant.UDP)
						out["targetStrategy"] = "ForceIPv6"
						outbounds = append(outbounds, out)
					}
					if route.IPv4.GroupID == "" {
						out := projection.peers[grant.IPv4EgressID].outbound(ipv4Tag, grant.UDP)
						out["targetStrategy"] = "ForceIPv4"
						outbounds = append(outbounds, out)
					}
					for _, value := range compositeXrayRules(grant, plan.PublicSSH, base < 2) {
						rule := value.(map[string]any)
						switch rule["outboundTag"] {
						case routeOutboundTag(grant.ID):
							delete(rule, "outboundTag")
							rule[primaryField] = primaryTag
						case routeOutboundTag(grant.ID) + "-ipv4":
							delete(rule, "outboundTag")
							rule[ipv4Field] = ipv4Tag
						}
						rules = append(rules, rule)
					}
				}
				continue
			}
		}
		if grant.RelayPoolID != "" {
			pool := projection.relayPools[grant.PoolKey()]
			if len(pool.Candidates) == 0 {
				// Empty authorized pool routes explicitly to blocked while
				// preserving credential identity, subscription and traffic ledger.
				rules = append(rules, map[string]any{"type": "field", "user": []string{grant.Route.User}, "outboundTag": "blocked"})
				continue
			}
			balTag := PoolBalancerTag(pool.Key)
			if !emittedPools[pool.Key] {
				emittedPools[pool.Key] = true
				prefix := PoolCandidatePrefix(pool.Key)
				observedSelectors = append(observedSelectors, prefix)
				for idx, cand := range pool.Candidates {
					out := map[string]any{
						"tag":      PoolCandidateTag(pool.Key, idx),
						"protocol": "shadowsocks",
						"settings": map[string]any{
							"servers": []any{map[string]any{
								"address":  cand.LandingAddress,
								"port":     cand.LandingPort,
								"method":   SS2022Method,
								"password": cand.LandingKey,
							}},
						},
						"streamSettings": map[string]any{
							"sockopt": map[string]any{"dialerProxy": RelayEdgeOutboundTag(cand.RelayEdgeID)},
						},
					}
					if pool.UDP {
						out["mux"] = map[string]any{"enabled": true, "concurrency": -1, "xudpConcurrency": 1, "xudpProxyUDP443": "reject"}
					}
					outbounds = append(outbounds, out)
				}
				expected := min(pool.Strategy.Expected, len(pool.Candidates))
				settings := map[string]any{
					"expected": expected,
					"maxRTT":   strconv.Itoa(pool.Strategy.MaxRTTMS) + "ms",
				}
				if pool.Strategy.Tolerance > 0 {
					settings["tolerance"] = pool.Strategy.Tolerance
				}
				balancers = append(balancers, map[string]any{
					"tag":         balTag,
					"selector":    []string{prefix},
					"fallbackTag": PoolCandidateTag(pool.Key, 0),
					"strategy": map[string]any{
						"type":     "leastLoad",
						"settings": settings,
					},
				})
			}
			scopeBalancer := func(network string) map[string]any {
				return map[string]any{"type": "field", "inboundTag": []string{grant.InboundTag}, "user": []string{grant.Route.User}, "network": network, "balancerTag": balTag}
			}
			if grant.UDP {
				rules = append(rules, scopeBalancer("tcp,udp"))
			} else {
				rules = append(rules,
					map[string]any{"type": "field", "inboundTag": []string{grant.InboundTag}, "user": []string{grant.Route.User}, "network": "udp", "outboundTag": "blocked"},
					scopeBalancer("tcp"),
				)
			}
			rules = append(rules, map[string]any{"type": "field", "user": []string{grant.Route.User}, "outboundTag": "blocked"})
			continue
		}
		peer := projection.peers[grant.PeerKey()]
		tag := routeOutboundTag(grant.ID)
		if grant.UDP && (peer.Transport.Protocol != "ss2022" || grant.IPv4EgressID != "" && projection.peers[grant.IPv4EgressID].Transport.Protocol != "ss2022") {
			return nil, errors.New("glivela: UDP forwarding requires authorized SS2022 peers")
		}
		outbound := peer.outbound(tag, grant.UDP)
		if grant.IPv4EgressID != "" {
			composite = true
			outbound["targetStrategy"] = "ForceIPv6"
			ipv4 := projection.peers[grant.IPv4EgressID]
			fallback := ipv4.outbound(tag+"-ipv4", grant.UDP)
			fallback["targetStrategy"] = "ForceIPv4"
			outbounds = append(outbounds, outbound, fallback)
			rules = append(rules, compositeXrayRules(grant, plan.PublicSSH, base < 2)...)
			continue
		}
		outbounds = append(outbounds, peer.ServerOutbounds(tag, grant.UDP)...)
		scope := func(network, outbound string) map[string]any {
			return map[string]any{"type": "field", "inboundTag": []string{grant.InboundTag}, "user": []string{grant.Route.User}, "network": network, "outboundTag": outbound}
		}
		if grant.UDP {
			rules = append(rules, scope("tcp,udp", tag))
		} else {
			rules = append(rules, scope("udp", "blocked"), scope("tcp", tag))
		}
		rules = append(rules, map[string]any{"type": "field", "user": []string{grant.Route.User}, "outboundTag": "blocked"})
	}
	outbounds = append(outbounds, map[string]any{"protocol": "blackhole", "tag": "blocked", "settings": map[string]any{}})
	for _, value := range rules {
		rule, ok := value.(map[string]any)
		if !ok {
			continue
		}
		tags, ok := rule["inboundTag"].([]string)
		if !ok {
			continue
		}
		for _, endpoint := range projection.realityEndpoints {
			if endpoint.IPv4ListenAddress != "" && slices.Contains(tags, endpoint.InboundTag) && !slices.Contains(tags, endpoint.InboundTag+"-ipv4") {
				tags = append(tags, endpoint.InboundTag+"-ipv4")
			}
		}
		rule["inboundTag"] = tags
	}
	logConfig := map[string]any{"loglevel": "warning"}
	if version&64 != 0 {
		logConfig["access"] = "none"
	}
	apiServices := []string{"HandlerService", "LoggerService", "StatsService"}
	routing := map[string]any{"domainStrategy": "IPIfNonMatch", "rules": rules}
	if len(balancers) > 0 {
		routing["balancers"] = balancers
	}
	if len(observedSelectors) > 0 {
		apiServices = []string{"HandlerService", "LoggerService", "ObservatoryService", "StatsService"}
	}
	if plan.HasActiveLandingGroupBalancer() {
		apiServices = append(apiServices, "RoutingService")
	}
	config := map[string]any{
		"log":       logConfig,
		"inbounds":  inbounds,
		"outbounds": outbounds,
		"api":       map[string]any{"tag": "api", "services": apiServices},
		"stats":     map[string]any{},
		"policy": map[string]any{
			"levels": map[string]any{"0": map[string]any{"statsUserUplink": true, "statsUserDownlink": true}},
			"system": map[string]any{"statsInboundUplink": true, "statsInboundDownlink": true},
		},
		"routing": routing,
		"dns":     map[string]any{"tag": "resolver", "queryStrategy": "UseIP", "servers": resolverAddresses},
	}
	if len(observedSelectors) > 0 {
		slices.Sort(observedSelectors)
		obs := DefaultObservatoryConfig()
		if plan.Observatory != nil {
			obs = *plan.Observatory
		}
		config["burstObservatory"] = map[string]any{
			"subjectSelector": observedSelectors,
			"pingConfig": map[string]any{
				"destination":  obs.Destination,
				"connectivity": "",
				"interval":     strconv.Itoa(obs.IntervalSec) + "s",
				"sampling":     obs.Sampling,
				"timeout":      strconv.Itoa(obs.TimeoutSec) + "s",
			},
		}
	}
	if base < 2 && plan.PublicSSH != nil {
		// Resolve protected SSH targets before a user-scoped route can match.
		routing["domainStrategy"] = "IPOnDemand"
	}
	if composite {
		routing["domainStrategy"] = "IPOnDemand"
		// Local DoH bypasses proxy routing and control-plane DNS. Xray owns
		// resolution and caching; no Agent-side resolver or scripts are needed.
		config["dns"] = map[string]any{
			"queryStrategy": "UseIP",
			"servers":       resolverDoH,
		}
	}
	encoded, err := json.Marshal(config)
	if err != nil {
		return nil, errors.New("glivela: cannot encode Xray configuration")
	}
	return encoded, nil
}

func LinkForCredential(endpoint RealityEndpoint, material CredentialMaterial, name string) (string, error) {
	if endpoint.validateSubscription() != nil || material.Validate() != nil || material.Credential.EntryID != endpoint.EntryID || !validDisplayName(name) {
		return "", errors.New("glivela: invalid subscription link input")
	}
	fingerprint := endpoint.Fingerprint
	if fingerprint == "" {
		fingerprint = "chrome"
	}
	query := []string{
		"encryption=none",
		"flow=xtls-rprx-vision",
		"fp=" + fingerprint,
		"pbk=" + endpoint.PublicKey,
		"security=reality",
		"sid=" + endpoint.ShortIDs[0],
		"sni=" + endpoint.ServerNames[0],
		"spx=%2F",
		"type=tcp",
	}
	return "vless://" + material.ProtocolID + "@" + net.JoinHostPort(endpoint.AdvertiseHost, strconv.Itoa(endpoint.AdvertisePort)) + "?" + strings.Join(query, "&") + "#" + escapeLinkFragment(name), nil
}

func Hysteria2LinkForCredential(endpoint HysteriaEndpoint, material CredentialMaterial, name string) (string, error) {
	if endpoint.validateSubscription() != nil || material.Validate() != nil || material.Credential.EntryID != endpoint.EntryID || material.HysteriaAuth == "" || !validDisplayName(name) {
		return "", errors.New("glivela: invalid Hysteria subscription link input")
	}
	link := url.URL{
		Scheme:   "hysteria2",
		User:     url.User(material.HysteriaAuth),
		Host:     net.JoinHostPort(endpoint.AdvertiseHost, strconv.Itoa(endpoint.AdvertisePort)),
		Fragment: name,
	}
	link.RawQuery = url.Values{"sni": {endpoint.ServerName}, "alpn": {"h3"}}.Encode()
	return link.String(), nil
}

type xrayProjection struct {
	realityEndpoints  []RealityEndpoint
	hysteriaEndpoints []HysteriaEndpoint
	credentials       map[string][]CredentialMaterial
	grants            []RouteGrant
	peers             map[string]RoutePeer
	relayEdges        []EntryRelayEdge
	relayPools        map[string]EntryRelayPool
	landingRoutes     map[string]EntryLandingRoute
}

func prepareXrayProjection(plan XrayPlan) (xrayProjection, error) {
	if err := plan.PublicSSH.Validate(); err != nil {
		return xrayProjection{}, err
	}
	if plan.Observatory != nil {
		if err := plan.Observatory.Validate(); err != nil {
			return xrayProjection{}, err
		}
	}
	for _, endpoint := range plan.RealityEndpoints {
		for _, address := range []string{endpoint.AdvertiseHost, endpoint.ListenAddress, endpoint.IPv4ListenAddress} {
			if address == "" {
				continue
			}
			if err := plan.PublicSSH.RequireHost(address); err != nil {
				return xrayProjection{}, err
			}
		}
	}
	for _, endpoint := range plan.HysteriaEndpoints {
		if err := plan.PublicSSH.RequireHost(endpoint.AdvertiseHost); err != nil {
			return xrayProjection{}, err
		}
	}
	if err := plan.NativeEgress.Validate(); err != nil {
		return xrayProjection{}, err
	}
	if plan.Revision == 0 || len(plan.RealityEndpoints)+len(plan.HysteriaEndpoints) == 0 || len(plan.RealityEndpoints)+len(plan.HysteriaEndpoints) > 256 || len(plan.Credentials) > 65536 || len(plan.Grants) > 65536 || len(plan.Peers) > 1024 || len(plan.RelayEdges) > 1024 || len(plan.RelayPools) > 1024 {
		return xrayProjection{}, errors.New("glivela: invalid Xray plan")
	}
	if len(plan.ClientLinks) > 1000 {
		return xrayProjection{}, errors.New("glivela: too many private client links")
	}
	seenLinks, sockets := map[string]bool{}, map[string]bool{}
	for _, link := range plan.ClientLinks {
		socket := link.AccountID + "/" + link.Address + ":" + strconv.Itoa(link.Port)
		if link.PrivateClientLink.Validate() != nil || !ValidIdentifier(link.ID) || !ValidIdentifier(link.AccountID) || link.Port < 24000 || link.Port > 24999 || seenLinks[link.ID] || sockets[socket] || !slices.ContainsFunc(plan.Credentials, func(m CredentialMaterial) bool {
			return m.Credential.Enabled && m.Credential.AccountID == link.AccountID && m.Credential.Kind == NativeCredential
		}) {
			return xrayProjection{}, errors.New("glivela: invalid private client policy")
		}
		seenLinks[link.ID], sockets[socket] = true, true
	}
	projection := xrayProjection{credentials: map[string][]CredentialMaterial{}, peers: map[string]RoutePeer{}, relayPools: map[string]EntryRelayPool{}}
	entryTags, routeTags, tags, ports := map[string][]string{}, map[string]string{}, map[string]bool{}, map[string]bool{}
	projection.realityEndpoints = slices.Clone(plan.RealityEndpoints)
	slices.SortFunc(projection.realityEndpoints, func(a, b RealityEndpoint) int { return strings.Compare(a.EntryID, b.EntryID) })
	for _, endpoint := range projection.realityEndpoints {
		portKey := "tcp/" + strconv.Itoa(endpoint.ListenPort)
		if endpoint.Validate() != nil || tags[endpoint.InboundTag] || ports[portKey] || endpoint.ListenPort == XrayAPIListenPort {
			return xrayProjection{}, errors.New("glivela: conflicting Xray endpoint")
		}
		if endpoint.IPv4ListenAddress != "" && tags[endpoint.InboundTag+"-ipv4"] {
			return xrayProjection{}, errors.New("glivela: duplicate dual-stack inbound tag")
		}
		if endpoint.IPv4ListenAddress != "" {
			tags[endpoint.InboundTag+"-ipv4"] = true
		}
		entryTags[endpoint.EntryID] = append(entryTags[endpoint.EntryID], endpoint.InboundTags()...)
		if routeTags[endpoint.EntryID] != "" {
			return xrayProjection{}, errors.New("glivela: multiple routable inbounds share one entry")
		}
		routeTags[endpoint.EntryID] = endpoint.InboundTag
		tags[endpoint.InboundTag], ports[portKey] = true, true
	}
	projection.hysteriaEndpoints = slices.Clone(plan.HysteriaEndpoints)
	slices.SortFunc(projection.hysteriaEndpoints, func(a, b HysteriaEndpoint) int { return strings.Compare(a.EntryID, b.EntryID) })
	for _, endpoint := range projection.hysteriaEndpoints {
		portKey := "udp/" + strconv.Itoa(endpoint.ListenPort)
		if endpoint.Validate() != nil || tags[endpoint.InboundTag] || ports[portKey] || endpoint.ListenPort == XrayAPIListenPort {
			return xrayProjection{}, errors.New("glivela: conflicting Xray endpoint")
		}
		entryTags[endpoint.EntryID] = append(entryTags[endpoint.EntryID], endpoint.InboundTag)
		tags[endpoint.InboundTag], ports[portKey] = true, true
	}
	for _, peer := range plan.Peers {
		if peer.Validate() != nil || projection.peers[peer.PeerKey()].EgressID != "" {
			return xrayProjection{}, errors.New("glivela: conflicting route peer")
		}
		projection.peers[peer.PeerKey()] = peer
	}
	edgesByID := map[string]EntryRelayEdge{}
	for _, edge := range plan.RelayEdges {
		if edge.Validate() != nil || edgesByID[edge.ID].ID != "" {
			return xrayProjection{}, errors.New("glivela: conflicting entry relay edge")
		}
		edgesByID[edge.ID] = edge
		projection.relayEdges = append(projection.relayEdges, edge)
	}
	slices.SortFunc(projection.relayEdges, func(a, b EntryRelayEdge) int { return strings.Compare(a.ID, b.ID) })
	for _, pool := range plan.RelayPools {
		if pool.Validate() != nil || projection.relayPools[pool.Key].Key != "" {
			return xrayProjection{}, errors.New("glivela: conflicting entry relay pool")
		}
		for _, cand := range pool.Candidates {
			edge, ok := edgesByID[cand.RelayEdgeID]
			if !ok || edge.RelayNodeID != cand.RelayNodeID || edge.Address == cand.LandingAddress {
				return xrayProjection{}, errors.New("glivela: relay pool candidate references invalid edge")
			}
		}
		projection.relayPools[pool.Key] = pool
	}
	var err error
	projection.landingRoutes, err = validateEntryLandingRoutes(plan, edgesByID)
	if err != nil {
		return xrayProjection{}, err
	}
	materialByID := map[string]CredentialMaterial{}
	users, identities, hysteriaIdentities := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, material := range plan.Credentials {
		credential := material.Credential
		if material.Validate() != nil || len(entryTags[credential.EntryID]) == 0 || materialByID[credential.ID].Credential.ID != "" || users[credential.User] || identities[credential.Identity] || material.HysteriaIdentity != "" && hysteriaIdentities[material.HysteriaIdentity] {
			return xrayProjection{}, errors.New("glivela: conflicting Xray credential")
		}
		materialByID[credential.ID], users[credential.User], identities[credential.Identity] = material, true, true
		if material.HysteriaIdentity != "" {
			hysteriaIdentities[material.HysteriaIdentity] = true
		}
		if credential.Enabled {
			if credential.Kind == NativeCredential && slices.ContainsFunc(projection.hysteriaEndpoints, func(endpoint HysteriaEndpoint) bool { return endpoint.EntryID == credential.EntryID }) && material.HysteriaAuth == "" {
				return xrayProjection{}, errors.New("glivela: Hysteria endpoint credential is incomplete")
			}
			projection.credentials[credential.EntryID] = append(projection.credentials[credential.EntryID], material)
		}
	}
	for entryID := range projection.credentials {
		slices.SortFunc(projection.credentials[entryID], func(a, b CredentialMaterial) int { return strings.Compare(a.Credential.ID, b.Credential.ID) })
	}
	grants := slices.Clone(plan.Grants)
	slices.SortFunc(grants, func(a, b RouteGrant) int { return strings.Compare(a.ID, b.ID) })
	seenGrants, usedRoutes := map[string]bool{}, map[string]bool{}
	for _, grant := range grants {
		base, hasBase := materialByID[grant.Base.ID]
		route, hasRoute := materialByID[grant.Route.ID]
		if grant.Validate() != nil || seenGrants[grant.ID] || !hasBase || !hasRoute || base.Credential != grant.Base || route.Credential != grant.Route || usedRoutes[grant.Route.ID] || routeTags[grant.EntryID] != grant.InboundTag || !grant.Deployable() && route.Credential.Enabled {
			return xrayProjection{}, errors.New("glivela: conflicting Xray route grant")
		}
		group := projection.landingRoutes[grant.ID]
		if group.Active {
			primary := projection.peers[grant.PeerKey()]
			ipv4 := projection.peers[grant.IPv4EgressID]
			if group.Primary.GroupID == "" && (primary.EgressID != grant.EgressID || primary.ExitFamily != EgressIPv6Only || !primary.Ready || grant.UDP && primary.Transport.Protocol != "ss2022") ||
				grant.IPv4EgressID != "" && group.IPv4.GroupID == "" &&
					(ipv4.EgressID != grant.IPv4EgressID || ipv4.ExitFamily != EgressIPv4Only || !ipv4.Ready || grant.UDP && ipv4.Transport.Protocol != "ss2022") {
				return xrayProjection{}, errors.New("glivela: fixed leg of landing group route is not authorized")
			}
			seenGrants[grant.ID], usedRoutes[grant.Route.ID] = true, true
			if grant.Deployable() {
				projection.grants = append(projection.grants, grant)
			}
			continue
		}
		if grant.RelayPoolID != "" {
			seenGrants[grant.ID], usedRoutes[grant.Route.ID] = true, true
			if !grant.Deployable() {
				continue
			}
			pool, hasPool := projection.relayPools[grant.PoolKey()]
			if !hasPool || pool.GrantID != grant.ID || pool.AccountID != grant.AccountID || pool.PoolID != grant.RelayPoolID || pool.EgressID != grant.EgressID || pool.UDP != grant.UDP {
				return xrayProjection{}, errors.New("glivela: conflicting Xray relay pool grant")
			}
			projection.grants = append(projection.grants, grant)
			continue
		}
		peer, hasPeer := projection.peers[grant.PeerKey()]
		// A disabled historical grant can outlive the retirement of its
		// transport. It still owns its (disabled) credential and ledger identity.
		_, hasSecondary := projection.peers[grant.IPv4EgressID]
		if !grant.Deployable() && (!hasPeer || peer.EgressID == grant.EgressID && grant.IPv4EgressID != "" && !hasSecondary) {
			seenGrants[grant.ID], usedRoutes[grant.Route.ID] = true, true
			continue
		}
		if !hasPeer || peer.EgressID != grant.EgressID {
			return xrayProjection{}, errors.New("glivela: conflicting Xray route grant")
		}
		seenGrants[grant.ID], usedRoutes[grant.Route.ID] = true, true
		if grant.Deployable() {
			projection.grants = append(projection.grants, grant)
		}
		if grant.IPv4EgressID != "" {
			secondary := projection.peers[grant.IPv4EgressID]
			if err := ValidateCompositePeers(grant, peer, secondary); err != nil {
				return xrayProjection{}, err
			}
			for _, endpoint := range projection.realityEndpoints {
				if endpoint.InboundTag == grant.InboundTag && (endpoint.ListenAddress == peer.Address || endpoint.ListenAddress == secondary.Address || endpoint.IPv4ListenAddress != "" && (endpoint.IPv4ListenAddress == peer.Address || endpoint.IPv4ListenAddress == secondary.Address)) {
					return xrayProjection{}, errors.New("glivela: composite landing transport is the entry machine")
				}
			}
		}
	}
	for _, material := range plan.Credentials {
		if material.Credential.Kind == RouteCredential && material.Credential.Enabled && !usedRoutes[material.Credential.ID] {
			return xrayProjection{}, errors.New("glivela: orphaned routed credential")
		}
	}
	return projection, nil
}

func routeOutboundTag(grantID string) string {
	return "meridian-route-" + Identity(grantID)[:32]
}

func validPort(port int) bool { return port > 0 && port <= 65535 }

func privateServiceIPv4(address netip.Addr) bool {
	cgnat := netip.MustParsePrefix("100.64.0.0/10")
	return address.Is4() && (address.IsPrivate() || cgnat.Contains(address))
}

func validRealityTarget(value string) bool {
	host, port, err := net.SplitHostPort(value)
	if err != nil || !validShareHost(host) {
		return false
	}
	number, err := strconv.Atoi(port)
	return err == nil && validPort(number)
}

func validShareHost(value string) bool {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 253 || strings.ContainsAny(value, "/?#@\x00\r\n") {
		return false
	}
	if net.ParseIP(value) != nil {
		return true
	}
	return validServerName(value)
}

func validServerName(value string) bool {
	if value == "" || len(value) > 253 || strings.Trim(value, ".") != value {
		return false
	}
	for _, label := range strings.Split(value, ".") {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, r := range label {
			if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-') {
				return false
			}
		}
	}
	return true
}

func validShortID(value string) bool {
	if len(value) > 16 || len(value)%2 != 0 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil && value == strings.ToLower(value)
}

func escapeLinkFragment(value string) string {
	replacer := strings.NewReplacer("%", "%25", "#", "%23", "?", "%3F", " ", "%20")
	return replacer.Replace(value)
}
