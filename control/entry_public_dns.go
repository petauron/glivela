package control

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"time"

	glivela "github.com/petauron/glivela"
	"github.com/petauron/glivela/landing"
)

type entryDNSError struct {
	hostname string
	problem  string
}

func (e *entryDNSError) Error() string {
	return fmt.Sprintf("control: DNS for %s: %s", e.hostname, e.problem)
}

func entryChangeError(err error, fallback string) string {
	var dns *entryDNSError
	if errors.As(err, &dns) {
		return dns.Error()
	}
	return fallback
}

type entryDNSView struct {
	EntryID    string   `json:"entryId"`
	HostID     string   `json:"hostId,omitempty"`
	Server     string   `json:"server"`
	ServerName []string `json:"serverNames"`
	LocalSite  bool     `json:"localSite"`
	DNSProblem string   `json:"dnsProblem,omitempty"`
}

func (s *Store) entryDNSSnapshot(id string) (glivela.ImportEndpoint, string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.entryDNSSnapshotLocked(id)
}

func (s *Store) entryDNSSnapshotLocked(id string) (glivela.ImportEndpoint, string, bool) {
	if s.business == nil || s.business.faulted || s.business.material.Ownership == nil {
		return glivela.ImportEndpoint{}, "", false
	}
	material := s.business.material
	for _, endpoint := range material.Endpoints {
		if endpoint.Reality.EntryID == id && !endpoint.Retired && endpoint.VLESSEnabled {
			return endpoint, material.References.Applications[id].NodeID, true
		}
	}
	return glivela.ImportEndpoint{}, "", false
}

func (s *Store) inspectEntryDNS(ctx context.Context, id string, check bool) (entryDNSView, error) {
	endpoint, hostID, ok := s.entryDNSSnapshot(id)
	if !ok {
		return entryDNSView{}, errors.New("control: active VLESS entry required")
	}
	view := entryDNSView{EntryID: id, HostID: hostID, Server: endpoint.Reality.AdvertiseHost, ServerName: endpoint.Reality.ServerNames, LocalSite: localEntrySite(endpoint)}
	if check {
		if err := s.verifyEntryDNS(ctx, endpoint, nil); err != nil {
			view.DNSProblem = err.Error()
		}
	}
	return view, nil
}

func localEntrySite(endpoint glivela.ImportEndpoint) bool {
	_, port, err := net.SplitHostPort(endpoint.Reality.Target)
	return err == nil && net.JoinHostPort(endpoint.TargetIP, port) == glivela.ManagedLocalTLSTarget
}

func (s *Store) initialAccountDNS(ctx context.Context, entries []string) (map[string]uint64, error) {
	s.mu.Lock()
	var endpoints []glivela.ImportEndpoint
	if s.business != nil && !s.business.faulted && s.business.material.Ownership != nil &&
		s.business.material.Ownership.Origin == "native" && len(s.business.material.Plan.Accounts) == 0 {
		for _, endpoint := range s.business.material.Endpoints {
			if !endpoint.Retired && endpoint.VLESSEnabled && localEntrySite(endpoint) && slices.Contains(entries, endpoint.Reality.EntryID) {
				endpoints = append(endpoints, endpoint)
			}
		}
	}
	s.mu.Unlock()
	checked := make(map[string]uint64, len(endpoints))
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	for _, endpoint := range endpoints {
		if err := s.verifyEntryDNS(ctx, endpoint, nil); err != nil {
			return nil, err
		}
		checked[endpoint.Reality.EntryID] = endpoint.DesiredRevision
	}
	return checked, nil
}

// DNS is a provisioning check. No DNS query runs under the Store lock or while
// serving subscriptions. A temporary DNS failure leaves staged entries staged.
func (s *Store) verifyEntryDNS(ctx context.Context, endpoint glivela.ImportEndpoint, expected []netip.Addr) error {
	if !localEntrySite(endpoint) {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	server := endpoint.Reality.AdvertiseHost
	if expected == nil {
		for _, raw := range []string{endpoint.Reality.ListenAddress, endpoint.Reality.IPv4ListenAddress} {
			address, err := netip.ParseAddr(raw)
			if err == nil && landing.PublicIP(address) {
				expected = append(expected, address.Unmap())
			}
		}
	}
	advertised, err := s.entryDNSAddresses(ctx, server)
	if err != nil {
		return err
	}
	if len(expected) > 0 {
		if err := matchEntryDNS(server, advertised, expected); err != nil {
			return err
		}
	}
	for _, name := range endpoint.Reality.ServerNames {
		if name == server {
			continue
		}
		addresses, err := s.entryDNSAddresses(ctx, name)
		if err != nil {
			return err
		}
		if err := matchEntryDNS(name, addresses, advertised); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) entryDNSAddresses(ctx context.Context, host string) ([]netip.Addr, error) {
	var addresses []netip.Addr
	if literal, err := netip.ParseAddr(host); err == nil {
		addresses = []netip.Addr{literal}
	} else {
		lookup := s.lookupEntryDNS
		if lookup == nil {
			lookup = func(ctx context.Context, host string) ([]netip.Addr, error) {
				return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
			}
		}
		addresses, err = lookup(ctx, host)
		if err != nil {
			var dnsErr *net.DNSError
			if errors.As(err, &dnsErr) && dnsErr.IsNotFound {
				return nil, &entryDNSError{host, "no public A or AAAA records"}
			}
			return nil, &entryDNSError{host, "lookup incomplete; retry after DNS is ready"}
		}
	}
	public := make([]netip.Addr, 0, len(addresses))
	for _, ip := range addresses {
		ip = ip.Unmap()
		if !landing.PublicIP(ip) {
			return nil, &entryDNSError{host, "answer contains a non-public address"}
		}
		if !slices.Contains(public, ip) {
			public = append(public, ip)
		}
	}
	if len(public) == 0 {
		return nil, &entryDNSError{host, "no public A or AAAA records"}
	}
	return public, nil
}

func matchEntryDNS(host string, actual, expected []netip.Addr) error {
	for _, ip := range expected {
		if !slices.Contains(actual, ip) {
			record := "AAAA"
			if ip.Is4() {
				record = "A"
			}
			return &entryDNSError{host, fmt.Sprintf("missing %s for %s", record, ip)}
		}
	}
	if len(actual) != len(expected) {
		return &entryDNSError{host, "contains addresses outside the selected ingress"}
	}
	return nil
}
