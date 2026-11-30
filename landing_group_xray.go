package glivela

import (
	"errors"
	"strconv"
	"strings"
)

// EntryLandingRoute is the ordered, admitted path set for the original grant.
// In staging these outbounds can be probed, while user traffic still uses the
// fixed grant until the operator confirms the cutover.
type EntryLandingRoute struct {
	GrantID string          `json:"grantId"`
	Active  bool            `json:"active,omitempty"`
	Primary EntryLandingLeg `json:"primary,omitzero"`
	IPv4    EntryLandingLeg `json:"ipv4,omitzero"`
}

type EntryLandingLeg struct {
	GroupID    string             `json:"groupId,omitempty"`
	Candidates []EntryLandingPath `json:"candidates,omitempty"`
}

type EntryLandingPath struct {
	LandingID   string `json:"landingId"`
	RelayEdgeID string `json:"relayEdgeId,omitempty"`
	Address     string `json:"address"`
	Source      string `json:"source,omitempty"`
	Key         string `json:"key"`
	ExpectedIP  string `json:"expectedIp"`
}

type LandingPathTarget struct {
	GrantID   string
	GroupID   string
	LandingID string
	EdgeID    string
}

func LandingGroupPathTag(grantID string, ipv4 bool, index int) string {
	leg := "-v6-"
	if ipv4 {
		leg = "-v4-"
	}
	return "landing-group-path-" + Identity(grantID)[:20] + leg + strconv.Itoa(index) + "-"
}

func (plan XrayPlan) LandingGroupPathTargets() map[string]LandingPathTarget {
	result := map[string]LandingPathTarget{}
	for _, route := range plan.LandingRoutes {
		for i, leg := range []EntryLandingLeg{route.Primary, route.IPv4} {
			for j, path := range leg.Candidates {
				result[LandingGroupPathTag(route.GrantID, i == 1, j)] = LandingPathTarget{route.GrantID, leg.GroupID, path.LandingID, path.RelayEdgeID}
			}
		}
	}
	return result
}

func validateEntryLandingRoutes(plan XrayPlan, edges map[string]EntryRelayEdge) (map[string]EntryLandingRoute, error) {
	result := make(map[string]EntryLandingRoute, len(plan.LandingRoutes))
	if len(plan.LandingRoutes) == 0 {
		return result, nil
	}
	invalid := errors.New("glivela: invalid entry landing group routes")
	if len(plan.LandingRoutes) > 1024 {
		return nil, invalid
	}
	for _, endpoint := range plan.RealityEndpoints {
		if strings.HasPrefix(endpoint.InboundTag, "landing-group-hop-") {
			return nil, invalid
		}
	}
	for _, endpoint := range plan.HysteriaEndpoints {
		if strings.HasPrefix(endpoint.InboundTag, "landing-group-hop-") {
			return nil, invalid
		}
	}
	grants := make(map[string]RouteGrant, len(plan.Grants))
	for _, grant := range plan.Grants {
		grants[grant.ID] = grant
	}
	pathCount := 0
	for _, route := range plan.LandingRoutes {
		grant := grants[route.GrantID]
		if grant.ID == "" || grant.ClientChainID != "" || result[route.GrantID].GrantID != "" ||
			route.Primary.GroupID == "" && route.IPv4.GroupID == "" ||
			route.IPv4.GroupID != "" && (grant.IPv4EgressID == "" || route.IPv4.GroupID == route.Primary.GroupID) {
			return nil, invalid
		}
		for i, leg := range []EntryLandingLeg{route.Primary, route.IPv4} {
			if leg.GroupID == "" {
				if len(leg.Candidates) != 0 {
					return nil, invalid
				}
				continue
			}
			pathCount += len(leg.Candidates)
			if !ValidIdentifier(leg.GroupID) || !strings.HasPrefix(leg.GroupID, "landing-group-") || pathCount > 2048 || !grant.Deployable() && len(leg.Candidates) > 0 {
				return nil, invalid
			}
			seen := map[[2]string]bool{}
			rank := map[string]int{}
			for _, path := range leg.Candidates {
				key := [2]string{path.LandingID, path.RelayEdgeID}
				if !ValidIdentifier(path.LandingID) || path.LandingID == grant.EntryID || seen[key] ||
					!ValidEIHKey(path.Key) || !PublicTransportIPv4(path.Address) && !PublicTransportIPv6(path.Address) ||
					!PublicTransportIPv4(path.ExpectedIP) && !PublicTransportIPv6(path.ExpectedIP) ||
					grant.IPv4EgressID != "" && (i == 1) != PublicTransportIPv4(path.ExpectedIP) {
					return nil, invalid
				}
				if idx, ok := rank[path.LandingID]; ok && idx != len(rank)-1 {
					return nil, invalid
				} else if !ok {
					rank[path.LandingID] = len(rank)
					if len(rank) > MaxLandingGroupMembers {
						return nil, invalid
					}
				}
				seen[key] = true
				if grant.RelayPoolID != "" {
					edge := edges[path.RelayEdgeID]
					if edge.ID == "" || path.Source != "" || edge.RelayNodeID == path.LandingID || edge.Address == path.Address {
						return nil, invalid
					}
				} else if path.RelayEdgeID != "" || path.Address == path.Source ||
					(!PublicTransportIPv4(path.Source) || !PublicTransportIPv4(path.Address)) &&
						(!PublicTransportIPv6(path.Source) || !PublicTransportIPv6(path.Address)) {
					return nil, invalid
				}
			}
		}
		result[route.GrantID] = route
	}
	return result, nil
}

// One health-aware balancer per member implements strict member ordering. A
// member with several relay paths can use any healthy path to the same exit.
// Each fallback either enters the next member's private routing rule or blocks.
func renderLandingGroupLeg(grant RouteGrant, leg EntryLandingLeg, ipv4 bool, outbounds, rules, balancers *[]any, observedSelectors *[]string) (field, tag string) {
	if len(leg.Candidates) == 0 {
		return "outboundTag", "blocked"
	}
	for idx, path := range leg.Candidates {
		tag := LandingGroupPathTag(grant.ID, ipv4, idx)
		*observedSelectors = append(*observedSelectors, tag)
		outbound := map[string]any{
			"tag": tag, "protocol": "shadowsocks",
			"settings": map[string]any{"servers": []any{map[string]any{
				"address": path.Address, "port": RelayPoolPort, "method": SS2022Method, "password": path.Key,
			}}},
		}
		if path.RelayEdgeID != "" {
			outbound["streamSettings"] = map[string]any{"sockopt": map[string]any{"dialerProxy": RelayEdgeOutboundTag(path.RelayEdgeID)}}
		} else {
			outbound["sendThrough"] = path.Source
		}
		if grant.IPv4EgressID != "" {
			if ipv4 {
				outbound["targetStrategy"] = "ForceIPv4"
			} else {
				outbound["targetStrategy"] = "ForceIPv6"
			}
		}
		if grant.UDP {
			outbound["mux"] = map[string]any{"enabled": true, "concurrency": -1, "xudpConcurrency": 1, "xudpProxyUDP443": "reject"}
		}
		*outbounds = append(*outbounds, outbound)
	}
	fallback := "blocked"
	first := ""
	for end := len(leg.Candidates); end > 0; {
		start := end - 1
		for start > 0 && leg.Candidates[start-1].LandingID == leg.Candidates[end-1].LandingID {
			start--
		}
		selectors := make([]string, 0, end-start)
		for idx := start; idx < end; idx++ {
			selectors = append(selectors, LandingGroupPathTag(grant.ID, ipv4, idx))
		}
		first = "bal-" + selectors[0]
		*balancers = append(*balancers, map[string]any{
			"tag": first, "selector": selectors, "fallbackTag": fallback,
			"strategy": map[string]any{"type": "leastPing"},
		})
		if start > 0 {
			internal := "landing-group-hop-" + selectors[0]
			*outbounds = append(*outbounds, map[string]any{"tag": internal, "protocol": "loopback", "settings": map[string]any{"inboundTag": internal}})
			*rules = append(*rules,
				map[string]any{"type": "field", "inboundTag": []string{internal}, "user": []string{grant.Route.User}, "balancerTag": first},
				map[string]any{"type": "field", "inboundTag": []string{internal}, "outboundTag": "blocked"},
			)
			fallback = internal
		}
		end = start
	}
	return "balancerTag", first
}
