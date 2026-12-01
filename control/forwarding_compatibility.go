package control

import (
	"errors"

	glivela "github.com/petauron/glivela"
)

var errRetiredForwarding = errors.New("control: checkpoint uses retired forwarding; restore it with a matching Glivela release and migrate its routes before upgrading")

// Validate the executable state independently of the immutable archive. Old
// archive records and subscription aliases are still readable as history.
func validateSupportedForwarding(m glivela.ImportMaterial, nodes map[string]Node) error {
	for _, transport := range m.ServerTransports {
		if transport.Peer.Relay != nil || transport.RelayListener != nil {
			return errRetiredForwarding
		}
	}
	for _, route := range m.PooledRoutes {
		if route.PendingLegacyCutover || route.RetiringLegacyTransport {
			return errRetiredForwarding
		}
	}
	for _, account := range m.Plan.Accounts {
		for _, grant := range account.Grants {
			if m.DeletedRoutes[grant.ID] {
				continue
			}
			if grant.ClientChainID != "" {
				return errRetiredForwarding
			}
			if m.ServerTransportVersion == 0 {
				_, imported := m.References.Nodes[grant.EgressID]
				if !imported && m.ManagedRouteLandings[grant.ID] == "" {
					return errRetiredForwarding
				}
			}
		}
	}
	for _, node := range nodes {
		if m.ServerTransportVersion == 0 && node.Desired.Entry != nil {
			for _, peer := range node.Desired.Entry.Peers {
				if peer.Transport.ClientListenerID != "" {
					return errRetiredForwarding
				}
			}
		}
	}
	return nil
}

func validateSupportedCutover(cutover SocketCutover) error {
	for _, consumer := range cutover.Consumers {
		switch consumer.Kind {
		case "two-hop-source", "two-hop-transport", "pooled-route-landing", "pooled-route-relay":
		default:
			return errRetiredForwarding
		}
	}
	return nil
}

func validateSupportedEntry(desired Desired) error {
	if desired.Entry == nil {
		return nil
	}
	if len(desired.Entry.ClientLinks) != 0 {
		return errRetiredForwarding
	}
	for _, peer := range desired.Entry.Peers {
		if peer.Relay != nil {
			return errRetiredForwarding
		}
	}
	if desired.EntryNetwork != nil {
		for _, peer := range desired.EntryNetwork.Peers {
			if peer.RelayIdentity != nil || peer.ClientChainID != "" {
				return errRetiredForwarding
			}
		}
	}
	for _, grant := range desired.Entry.Grants {
		if grant.ClientChainID != "" {
			return errRetiredForwarding
		}
	}
	return nil
}
