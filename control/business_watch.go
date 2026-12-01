package control

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"time"

	glivela "github.com/petauron/glivela"
	pb "github.com/petauron/glivela/internal/controlpb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
	"google.golang.org/protobuf/types/known/wrapperspb"
)

type businessSignalKind uint8

const (
	businessSignalNone businessSignalKind = iota
	businessSignalTelemetry
	businessSignalState
)

type businessWatchScope string

const (
	businessScopeLegacy   businessWatchScope = ""
	businessScopeState    businessWatchScope = "state"
	businessScopeTopology businessWatchScope = "topology"

	businessScopeMetadataKey = "glivela-business-scope"

	defaultBusinessStateCoalesce       = 150 * time.Millisecond
	defaultBusinessTelemetryInterval   = 5 * time.Second
	defaultBusinessLegacyFreshInterval = 25 * time.Second
)

var supportedBusinessEventScopes = []string{
	string(businessScopeState),
	string(businessScopeTopology),
}

type panelEventsServer struct {
	pb.UnimplementedPanelEventsServer
	store          *Store
	administrators []string
}

func (s *panelEventsServer) WatchBusiness(_ *emptypb.Empty, stream grpc.ServerStreamingServer[wrapperspb.BytesValue]) error {
	certificate, leaf, err := nodePeer(stream.Context())
	if err != nil {
		return err
	}
	if !slices.Contains(s.administrators, certificate) {
		return status.Error(codes.PermissionDenied, "management authorization required")
	}
	scope, ok := parseBusinessWatchScopeMetadata(stream.Context())
	if !ok {
		return status.Error(codes.InvalidArgument, "invalid business event scope")
	}
	ctx, cancel := context.WithDeadline(stream.Context(), leaf.NotAfter)
	defer cancel()
	return s.store.watchBusinessWithScope(ctx, scope, func(payload []byte) error {
		return stream.Send(wrapperspb.Bytes(payload))
	})
}

func parseBusinessWatchScopeValue(raw string) (businessWatchScope, bool) {
	switch raw {
	case "":
		return businessScopeLegacy, true
	case string(businessScopeState):
		return businessScopeState, true
	case string(businessScopeTopology):
		return businessScopeTopology, true
	default:
		return businessScopeLegacy, false
	}
}

func parseBusinessWatchQuery(rawQuery string) (businessWatchScope, bool) {
	if rawQuery == "" {
		return businessScopeLegacy, true
	}
	values, err := url.ParseQuery(rawQuery)
	if err != nil || len(values) != 1 {
		return businessScopeLegacy, false
	}
	scopes, ok := values["scope"]
	if !ok || len(scopes) != 1 || scopes[0] == "" {
		return businessScopeLegacy, false
	}
	return parseBusinessWatchScopeValue(scopes[0])
}

func parseBusinessWatchScopeMetadata(ctx context.Context) (businessWatchScope, bool) {
	md, ok := metadata.FromIncomingContext(ctx)
	if !ok {
		return businessScopeLegacy, true
	}
	values := md.Get(businessScopeMetadataKey)
	if len(values) == 0 {
		return businessScopeLegacy, true
	}
	if len(values) != 1 || values[0] == "" {
		return businessScopeLegacy, false
	}
	return parseBusinessWatchScopeValue(values[0])
}

func (s *Store) signalBusinessChangeLocked() {
	s.businessStateGen++
	if s.businessChanged != nil {
		close(s.businessChanged)
		s.businessChanged = nil
	}
}

func (s *Store) signalBusinessTelemetryLocked() {
	s.businessTelemetryGen++
	if s.businessChanged != nil {
		close(s.businessChanged)
		s.businessChanged = nil
	}
}

func (s *Store) applyBusinessSignalLocked(signal businessSignalKind) {
	switch signal {
	case businessSignalState:
		s.signalBusinessChangeLocked()
	case businessSignalTelemetry:
		s.signalBusinessTelemetryLocked()
	}
}

func (s *Store) businessSignalState() (uint64, uint64, <-chan struct{}) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.businessChanged == nil {
		s.businessChanged = make(chan struct{})
	}
	return s.businessStateGen, s.businessTelemetryGen, s.businessChanged
}

func (s *Store) businessStateCoalesceDuration() time.Duration {
	if s.businessStateCoalesce > 0 {
		return s.businessStateCoalesce
	}
	return defaultBusinessStateCoalesce
}

func (s *Store) businessTelemetryIntervalDuration() time.Duration {
	if s.businessTelemetryInterval > 0 {
		return s.businessTelemetryInterval
	}
	return defaultBusinessTelemetryInterval
}

func (s *Store) businessLegacyFreshIntervalDuration() time.Duration {
	if s.businessLegacyFreshInterval > 0 {
		return s.businessLegacyFreshInterval
	}
	return defaultBusinessLegacyFreshInterval
}

type observatoryPathKey struct {
	poolID      string
	relayNodeID string
	egressID    string
	outboundTag string
}

func classifyObservatorySignal(oldReport, curReport *EntryObservatoryReport) businessSignalKind {
	if (oldReport == nil) != (curReport == nil) {
		return businessSignalState
	}
	if oldReport == nil {
		return businessSignalNone
	}
	if len(oldReport.Paths) != len(curReport.Paths) {
		return businessSignalState
	}
	oldPaths := make(map[observatoryPathKey]ObservatoryPathStatus, len(oldReport.Paths))
	for _, p := range oldReport.Paths {
		oldPaths[observatoryPathKey{p.PoolID, p.RelayNodeID, p.EgressID, p.OutboundTag}] = p
	}
	telemetry := !curReport.SampledAt.Equal(oldReport.SampledAt)
	for _, c := range curReport.Paths {
		o, ok := oldPaths[observatoryPathKey{c.PoolID, c.RelayNodeID, c.EgressID, c.OutboundTag}]
		if !ok || o.Alive != c.Alive {
			return businessSignalState
		}
		if o.DelayMS != c.DelayMS ||
			o.AverageMS != c.AverageMS ||
			o.MinMS != c.MinMS ||
			o.MaxMS != c.MaxMS ||
			o.AllSamples != c.AllSamples ||
			o.FailedSamples != c.FailedSamples ||
			o.LastErrorReason != c.LastErrorReason {
			telemetry = true
		}
	}
	if telemetry {
		return businessSignalTelemetry
	}
	return businessSignalNone
}

// sameVisibleEntryHealth reports whether old and current project the exact same
// entry health fields (regardless of healthy vs unhealthy state), differing at
// most in heartbeat timestamps.
func sameVisibleEntryHealth(old, current *EntryHealthReport) bool {
	if old == nil || current == nil {
		return old == current
	}
	if !samePeerIdentityPtr(old.Source, current.Source) || len(old.Peers) != len(current.Peers) {
		return false
	}
	for key, after := range current.Peers {
		before, ok := old.Peers[key]
		if !ok || before.Identity != after.Identity {
			return false
		}
		a, b := before.Status, after.Status
		if a.State != b.State ||
			a.Revision != b.Revision ||
			a.LinkState != b.LinkState ||
			a.Stage != b.Stage ||
			a.Reason != b.Reason ||
			a.TCP != b.TCP ||
			a.UDP != b.UDP ||
			a.ExitIP != b.ExitIP ||
			!a.StartedAt.Equal(b.StartedAt) ||
			!a.AllowedUntil.Equal(b.AllowedUntil) ||
			a.ConsecutiveFailures != b.ConsecutiveFailures {
			return false
		}
	}
	return true
}

func classifyTrafficSignal(oldTraffic, curTraffic *EntryTraffic) businessSignalKind {
	if (oldTraffic == nil) != (curTraffic == nil) {
		return businessSignalState
	}
	if oldTraffic == nil {
		return businessSignalNone
	}
	if oldTraffic.StartedAt != curTraffic.StartedAt || len(oldTraffic.Counters) != len(curTraffic.Counters) {
		return businessSignalState
	}
	telemetry := false
	for k, cv := range curTraffic.Counters {
		ov, ok := oldTraffic.Counters[k]
		if !ok {
			return businessSignalState
		}
		if cv.Upload < ov.Upload || cv.Download < ov.Download {
			return businessSignalState
		}
		if cv.Upload > ov.Upload || cv.Download > ov.Download {
			telemetry = true
		}
	}
	if telemetry {
		return businessSignalTelemetry
	}
	return businessSignalNone
}

func (s *Store) classifyExchangeBusinessSignalLocked(certificate string, old, current Node, next map[string]Node, poolChanged bool, now time.Time) businessSignalKind {
	if poolChanged {
		return businessSignalState
	}
	if old.ReportedAt.IsZero() != current.ReportedAt.IsZero() || runtimeFresh(old, now) != runtimeFresh(current, now) {
		return businessSignalState
	}
	if old.PublicationSuspended != current.PublicationSuspended ||
		old.Desired.Revision != current.Desired.Revision ||
		old.Desired.ConfigSHA256 != current.Desired.ConfigSHA256 ||
		old.MaxLandingRenderVersion != current.MaxLandingRenderVersion ||
		old.MaxEntryRenderVersion != current.MaxEntryRenderVersion ||
		old.LandingGroupCapable != current.LandingGroupCapable ||
		!reflect.DeepEqual(old.EntryQuota, current.EntryQuota) {
		return businessSignalState
	}
	if (old.Receipt == nil) != (current.Receipt == nil) {
		return businessSignalState
	}
	for cert, after := range next {
		before := s.nodes[cert]
		if cert == certificate {
			before = old
		}
		if !sameRouteChecks(before.Checks, after.Checks) {
			return businessSignalState
		}
	}
	if s.needsAvailabilityCommitLocked(next, now) {
		return businessSignalState
	}
	if current.Receipt == nil {
		return businessSignalNone
	}
	if old.Receipt.AppliedReceipt != current.Receipt.AppliedReceipt ||
		old.Receipt.MaxLandingRenderVersion != current.Receipt.MaxLandingRenderVersion ||
		old.Receipt.MaxEntryRenderVersion != current.Receipt.MaxEntryRenderVersion ||
		old.Receipt.LandingGroupCapable != current.Receipt.LandingGroupCapable ||
		!samePeerIdentityPtr(old.Receipt.ManagementIdentity, current.Receipt.ManagementIdentity) ||
		!sameVisibleEntryHealth(old.Receipt.EntryHealth, current.Receipt.EntryHealth) {
		return businessSignalState
	}
	obsSignal := classifyObservatorySignal(old.Receipt.Observatory, current.Receipt.Observatory)
	trafficSignal := classifyTrafficSignal(old.Receipt.Traffic, current.Receipt.Traffic)
	if obsSignal == businessSignalState || trafficSignal == businessSignalState {
		return businessSignalState
	}
	if obsSignal == businessSignalTelemetry || trafficSignal == businessSignalTelemetry {
		return businessSignalTelemetry
	}
	return businessSignalNone
}

func marshalBusinessEvent(view BusinessInventory) ([]byte, error) {
	raw, err := json.Marshal(struct {
		BusinessInventory
		BusinessEventStream bool     `json:"businessEventStream"`
		BusinessEventScopes []string `json:"businessEventScopes"`
	}{view, true, supportedBusinessEventScopes})
	if len(raw) > maxMessage {
		return nil, errors.New("control: business inventory too large")
	}
	return raw, err
}

type businessTelemetryRouteEvent struct {
	ID                string                  `json:"id"`
	TrafficSample     *RouteTrafficSample     `json:"trafficSample,omitempty"`
	CumulativeTraffic *RouteCumulativeTraffic `json:"cumulativeTraffic,omitempty"`
	Cleared           bool                    `json:"cleared,omitempty"`
	SettledIdle       bool                    `json:"settledIdle,omitempty"`
}

func cloneRouteCumulativeTraffic(src *RouteCumulativeTraffic) *RouteCumulativeTraffic {
	if src == nil {
		return nil
	}
	copyVal := *src
	return &copyVal
}

type businessTelemetryEvent struct {
	BusinessEventStream bool                          `json:"businessEventStream"`
	BusinessEventKind   string                        `json:"businessEventKind"`
	Routes              []businessTelemetryRouteEvent `json:"routes,omitempty"`
	ObservatoryPaths    []EntryObservatoryPathView    `json:"observatoryPaths,omitempty"`
}

func marshalBusinessTelemetryEvent(routes []businessTelemetryRouteEvent, observatory []EntryObservatoryPathView) ([]byte, error) {
	raw, err := json.Marshal(businessTelemetryEvent{
		BusinessEventStream: true,
		BusinessEventKind:   "telemetry",
		Routes:              routes,
		ObservatoryPaths:    observatory,
	})
	if len(raw) > maxMessage {
		return nil, errors.New("control: business telemetry event too large")
	}
	return raw, err
}

type observatoryViewKey struct {
	entryID     string
	grantID     string
	poolID      string
	relayNodeID string
	egressID    string
	outboundTag string
}

func observatoryKeyOf(p EntryObservatoryPathView) observatoryViewKey {
	return observatoryViewKey{
		entryID:     p.EntryID,
		grantID:     p.GrantID,
		poolID:      p.PoolID,
		relayNodeID: p.RelayNodeID,
		egressID:    p.EgressID,
		outboundTag: p.OutboundTag,
	}
}

func sameObservatoryMetrics(a, b EntryObservatoryPathView) bool {
	return a.Alive == b.Alive &&
		a.DelayMS == b.DelayMS &&
		a.AverageMS == b.AverageMS &&
		a.MinMS == b.MinMS &&
		a.MaxMS == b.MaxMS &&
		a.AllSamples == b.AllSamples &&
		a.FailedSamples == b.FailedSamples &&
		a.LastErrorReason == b.LastErrorReason
}

func collectObservatoryDelta(last map[observatoryViewKey]EntryObservatoryPathView, paths []EntryObservatoryPathView, freshInterval time.Duration) []EntryObservatoryPathView {
	var delta []EntryObservatoryPathView
	for _, path := range paths {
		key := observatoryKeyOf(path)
		prev, hadPrev := last[key]
		if !hadPrev || !sameObservatoryMetrics(prev, path) || path.SampledAt.Sub(prev.SampledAt) >= freshInterval {
			delta = append(delta, path)
			last[key] = path
		}
	}
	slices.SortFunc(delta, func(a, b EntryObservatoryPathView) int {
		if c := strings.Compare(a.EntryID, b.EntryID); c != 0 {
			return c
		}
		if c := strings.Compare(a.PoolID, b.PoolID); c != 0 {
			return c
		}
		if c := strings.Compare(a.RelayNodeID, b.RelayNodeID); c != 0 {
			return c
		}
		if c := strings.Compare(a.EgressID, b.EgressID); c != 0 {
			return c
		}
		if c := strings.Compare(a.OutboundTag, b.OutboundTag); c != 0 {
			return c
		}
		return strings.Compare(a.GrantID, b.GrantID)
	})
	return delta
}

func sameSettledSample(a, b RouteTrafficSample) bool {
	return a.StartedAt == b.StartedAt &&
		a.Revision == b.Revision &&
		a.UploadBytes == b.UploadBytes &&
		a.DownloadBytes == b.DownloadBytes
}

func sampleLifecycleChanged(prev map[string]RouteTrafficSample, routes []BusinessRoute) bool {
	seen := 0
	for _, route := range routes {
		oldSample, hadPrev := prev[route.ID]
		if route.TrafficSample == nil {
			if hadPrev {
				return true
			}
			continue
		}
		if !hadPrev {
			return true
		}
		seen++
		cur := *route.TrafficSample
		if cur.StartedAt != oldSample.StartedAt ||
			cur.Revision != oldSample.Revision ||
			cur.UploadBytes < oldSample.UploadBytes ||
			cur.DownloadBytes < oldSample.DownloadBytes {
			return true
		}
	}
	return seen != len(prev)
}

// businessStructuralView returns a cloned copy of view with heartbeat-only
// timestamps (and, for scoped streams, telemetry-only counters) normalized so
// watchBusiness can detect meaningful structural/state transitions without
// modifying the real view sent on the wire or used to compute deadlines.
func businessStructuralView(view BusinessInventory, includeTelemetry bool) BusinessInventory {
	out := view
	if len(view.Runtimes) > 0 {
		out.Runtimes = slices.Clone(view.Runtimes)
		for i := range out.Runtimes {
			out.Runtimes[i].ReportedAt = time.Time{}
		}
	}
	if len(view.Accounts) > 0 {
		out.Accounts = slices.Clone(view.Accounts)
		for i := range out.Accounts {
			if !includeTelemetry && len(out.Accounts[i].Usage) > 0 {
				out.Accounts[i].Usage = slices.Clone(out.Accounts[i].Usage)
				for j := range out.Accounts[i].Usage {
					out.Accounts[i].Usage[j].Observed = 0
				}
			}
			if len(out.Accounts[i].Traffic) > 0 {
				traffic := make(map[string]glivela.ImportTrafficCounters, len(out.Accounts[i].Traffic))
				for k, v := range out.Accounts[i].Traffic {
					v.ObservedAt = ""
					v.WatermarkObservedAt = ""
					if !includeTelemetry {
						v.UploadBytes = 0
						v.DownloadBytes = 0
						v.RawUploadBytes = 0
						v.RawDownloadBytes = 0
					}
					traffic[k] = v
				}
				out.Accounts[i].Traffic = traffic
			}
		}
	}
	if len(view.ObservatoryPaths) > 0 {
		out.ObservatoryPaths = slices.Clone(view.ObservatoryPaths)
		for i := range out.ObservatoryPaths {
			out.ObservatoryPaths[i].SampledAt = time.Time{}
			if !includeTelemetry {
				out.ObservatoryPaths[i].DelayMS = 0
				out.ObservatoryPaths[i].AverageMS = 0
				out.ObservatoryPaths[i].MinMS = 0
				out.ObservatoryPaths[i].MaxMS = 0
				out.ObservatoryPaths[i].AllSamples = 0
				out.ObservatoryPaths[i].FailedSamples = 0
				out.ObservatoryPaths[i].LastErrorReason = ""
			}
		}
	}
	if len(view.Routes) > 0 {
		out.Routes = slices.Clone(view.Routes)
		for i := range out.Routes {
			if !includeTelemetry {
				out.Routes[i].TrafficSample = nil
				out.Routes[i].CumulativeTraffic = nil
			} else {
				if out.Routes[i].TrafficSample != nil {
					s := *out.Routes[i].TrafficSample
					s.SampledAt = time.Time{}
					out.Routes[i].TrafficSample = &s
				}
				if out.Routes[i].CumulativeTraffic != nil {
					c := *out.Routes[i].CumulativeTraffic
					c.LastActiveAt = ""
					out.Routes[i].CumulativeTraffic = &c
				}
			}
		}
	}
	return out
}

func (s *Store) businessEventSnapshot() ([]byte, error) {
	return marshalBusinessEvent(s.Business())
}

// Freshness and scheduled resume can change without an arriving receipt.
func businessEventDeadline(view BusinessInventory, now time.Time) time.Time {
	var next time.Time
	consider := func(at time.Time) {
		if at.After(now) && (next.IsZero() || at.Before(next)) {
			next = at
		}
	}
	for _, runtime := range view.Runtimes {
		consider(runtime.ReportedAt.Add(time.Minute + time.Nanosecond))
	}
	for _, availability := range view.Availability.Nodes {
		consider(availability.ResumeAt)
	}
	for _, pool := range view.RelayPools {
		for _, member := range pool.Members {
			consider(member.DrainResumeAt)
		}
	}
	for _, route := range view.Routes {
		if route.TrafficSample != nil {
			consider(route.TrafficSample.SampledAt.Add(time.Minute + time.Nanosecond))
		}
	}
	for _, account := range view.Accounts {
		consider(time.UnixMilli(account.Account.Plan.ExpiryTime))
	}
	return next
}

func earliestTime(candidates ...time.Time) time.Time {
	var next time.Time
	for _, at := range candidates {
		if !at.IsZero() && (next.IsZero() || at.Before(next)) {
			next = at
		}
	}
	return next
}

func (s *Store) watchBusiness(ctx context.Context, send func([]byte) error) error {
	return s.watchBusinessWithScope(ctx, businessScopeLegacy, send)
}

func (s *Store) watchBusinessWithScope(ctx context.Context, scope businessWatchScope, send func([]byte) error) error {
	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()

	stateCoalesce := s.businessStateCoalesceDuration()
	telemetryInterval := s.businessTelemetryIntervalDuration()
	legacyFreshInterval := s.businessLegacyFreshIntervalDuration()

	initialized := false
	var lastStructural []byte
	var lastLegacyDigest []byte
	var nextExpiry time.Time
	var stateGenSeen, telemetryGenSeen uint64
	var statePendingSince time.Time
	telemetryPending := false
	var lastTelemetryCheckAt time.Time

	lastRouteSamples := map[string]RouteTrafficSample{}
	settledRoutes := map[string]RouteTrafficSample{}
	pendingIdleSettle := map[string]bool{}
	lastObservatory := map[observatoryViewKey]EntryObservatoryPathView{}
	var idleSettleAt time.Time

	lastLegacySamples := map[string]RouteTrafficSample{}
	lastLegacyObservatory := map[observatoryViewKey]time.Time{}
	var legacyFreshAt time.Time

	for ctx.Err() == nil {
		// Subscribe before reading so a concurrent update cannot strand a waiter.
		curStateGen, curTelemetryGen, changed := s.businessSignalState()
		now := time.Now().UTC()

		if initialized {
			if curStateGen != stateGenSeen {
				if statePendingSince.IsZero() {
					statePendingSince = now
				}
				stateGenSeen = curStateGen
			}
			if curTelemetryGen != telemetryGenSeen {
				if scope != businessScopeState || len(lastObservatory) > 0 {
					telemetryPending = true
				}
				telemetryGenSeen = curTelemetryGen
			}
		}

		stateDue := !initialized || (!statePendingSince.IsZero() && !now.Before(statePendingSince.Add(stateCoalesce)))
		deadlineDue := !nextExpiry.IsZero() && !now.Before(nextExpiry)
		telemetryDue := (scope != businessScopeState || len(lastObservatory) > 0) && telemetryPending && (lastTelemetryCheckAt.IsZero() || !now.Before(lastTelemetryCheckAt.Add(telemetryInterval)))
		settleDue := scope == businessScopeTopology && !idleSettleAt.IsZero() && !now.Before(idleSettleAt)
		legacyFreshDue := scope == businessScopeLegacy && !legacyFreshAt.IsZero() && !now.Before(legacyFreshAt)

		if stateDue || deadlineDue || telemetryDue || settleDue || legacyFreshDue {
			var view BusinessInventory
			var snapshotNow time.Time
			view, snapshotNow, nextExpiry = s.businessWatchSnapshot()

			structural, err := json.Marshal(businessStructuralView(view, false))
			if err != nil {
				return err
			}

			sendFull := !initialized || !bytes.Equal(lastStructural, structural)
			var legacyDigest []byte
			if scope == businessScopeLegacy {
				legacyDigest, err = json.Marshal(businessStructuralView(view, true))
				if err != nil {
					return err
				}
				if !sendFull && sampleLifecycleChanged(lastLegacySamples, view.Routes) {
					sendFull = true
				}
				if !sendFull && telemetryDue && !bytes.Equal(lastLegacyDigest, legacyDigest) {
					sendFull = true
				}
				if !sendFull && legacyFreshDue {
					for _, route := range view.Routes {
						if route.TrafficSample == nil {
							continue
						}
						if prev, ok := lastLegacySamples[route.ID]; !ok || route.TrafficSample.SampledAt.After(prev.SampledAt) {
							sendFull = true
							break
						}
					}
					if !sendFull {
						for _, path := range view.ObservatoryPaths {
							if prevAt, ok := lastLegacyObservatory[observatoryKeyOf(path)]; !ok || path.SampledAt.After(prevAt) {
								sendFull = true
								break
							}
						}
					}
				}
			}

			if sendFull {
				raw, err := marshalBusinessEvent(view)
				if err != nil {
					return err
				}
				if err := send(raw); err != nil {
					return err
				}
				initialized = true
				lastStructural = structural
				statePendingSince = time.Time{}
				telemetryPending = false
				lastTelemetryCheckAt = snapshotNow
				stateGenSeen = curStateGen
				telemetryGenSeen = curTelemetryGen

				if scope == businessScopeState || scope == businessScopeTopology {
					clear(lastObservatory)
					for _, path := range view.ObservatoryPaths {
						lastObservatory[observatoryKeyOf(path)] = path
					}
				}
				if scope == businessScopeTopology {
					nextSettled := make(map[string]RouteTrafficSample, len(settledRoutes))
					clear(lastRouteSamples)
					clear(pendingIdleSettle)
					for _, route := range view.Routes {
						if route.TrafficSample == nil {
							continue
						}
						cur := *route.TrafficSample
						lastRouteSamples[route.ID] = cur
						if settled, ok := settledRoutes[route.ID]; ok && sameSettledSample(settled, cur) {
							nextSettled[route.ID] = cur
						} else {
							pendingIdleSettle[route.ID] = true
						}
					}
					settledRoutes = nextSettled
					if len(pendingIdleSettle) > 0 {
						idleSettleAt = snapshotNow.Add(telemetryInterval)
					} else {
						idleSettleAt = time.Time{}
					}
				}

				if scope == businessScopeLegacy {
					lastLegacyDigest = legacyDigest
					clear(lastLegacySamples)
					for _, route := range view.Routes {
						if route.TrafficSample != nil {
							lastLegacySamples[route.ID] = *route.TrafficSample
						}
					}
					clear(lastLegacyObservatory)
					for _, path := range view.ObservatoryPaths {
						lastLegacyObservatory[observatoryKeyOf(path)] = path.SampledAt
					}
					if len(lastLegacySamples) > 0 || len(lastLegacyObservatory) > 0 {
						legacyFreshAt = snapshotNow.Add(legacyFreshInterval)
					} else {
						legacyFreshAt = time.Time{}
					}
				}
			} else {
				if stateDue {
					statePendingSince = time.Time{}
				}
				if scope == businessScopeTopology {
					lifecycleChanged := sampleLifecycleChanged(lastRouteSamples, view.Routes)
					if telemetryDue || settleDue || deadlineDue || lifecycleChanged {
						var delta []businessTelemetryRouteEvent
						seen := make(map[string]bool, len(view.Routes))
						for _, route := range view.Routes {
							seen[route.ID] = true
							prev, hadPrev := lastRouteSamples[route.ID]
							if route.TrafficSample == nil {
								if hadPrev {
									delta = append(delta, businessTelemetryRouteEvent{ID: route.ID, Cleared: true})
									delete(lastRouteSamples, route.ID)
									delete(settledRoutes, route.ID)
									delete(pendingIdleSettle, route.ID)
								}
								continue
							}
							cur := *route.TrafficSample
							if !hadPrev || cur.StartedAt != prev.StartedAt || cur.Revision != prev.Revision || cur.UploadBytes < prev.UploadBytes || cur.DownloadBytes < prev.DownloadBytes {
								sampleCopy := cur
								delta = append(delta, businessTelemetryRouteEvent{ID: route.ID, TrafficSample: &sampleCopy, CumulativeTraffic: cloneRouteCumulativeTraffic(route.CumulativeTraffic)})
								lastRouteSamples[route.ID] = cur
								delete(settledRoutes, route.ID)
								pendingIdleSettle[route.ID] = true
							} else if (telemetryDue || settleDue) && (cur.UploadBytes != prev.UploadBytes || cur.DownloadBytes != prev.DownloadBytes) {
								sampleCopy := cur
								delta = append(delta, businessTelemetryRouteEvent{ID: route.ID, TrafficSample: &sampleCopy, CumulativeTraffic: cloneRouteCumulativeTraffic(route.CumulativeTraffic)})
								lastRouteSamples[route.ID] = cur
								delete(settledRoutes, route.ID)
								pendingIdleSettle[route.ID] = true
							} else if (telemetryDue || settleDue) && pendingIdleSettle[route.ID] && cur.SampledAt.After(prev.SampledAt) {
								sampleCopy := cur
								delta = append(delta, businessTelemetryRouteEvent{ID: route.ID, TrafficSample: &sampleCopy, CumulativeTraffic: cloneRouteCumulativeTraffic(route.CumulativeTraffic), SettledIdle: true})
								lastRouteSamples[route.ID] = cur
								settledRoutes[route.ID] = cur
								delete(pendingIdleSettle, route.ID)
							}
						}
						for id := range lastRouteSamples {
							if !seen[id] {
								delta = append(delta, businessTelemetryRouteEvent{ID: id, Cleared: true})
								delete(lastRouteSamples, id)
								delete(settledRoutes, id)
								delete(pendingIdleSettle, id)
							}
						}
						slices.SortFunc(delta, func(a, b businessTelemetryRouteEvent) int {
							return strings.Compare(a.ID, b.ID)
						})

						var obsDelta []EntryObservatoryPathView
						if telemetryDue {
							obsDelta = collectObservatoryDelta(lastObservatory, view.ObservatoryPaths, legacyFreshInterval)
						}

						if len(delta) > 0 || len(obsDelta) > 0 {
							raw, err := marshalBusinessTelemetryEvent(delta, obsDelta)
							if err != nil {
								return err
							}
							if err := send(raw); err != nil {
								return err
							}
						}
						if telemetryDue {
							telemetryPending = false
							lastTelemetryCheckAt = snapshotNow
						}
						if len(pendingIdleSettle) > 0 {
							idleSettleAt = snapshotNow.Add(telemetryInterval)
						} else {
							idleSettleAt = time.Time{}
						}
					}
				} else if scope == businessScopeState {
					if telemetryDue {
						if obsDelta := collectObservatoryDelta(lastObservatory, view.ObservatoryPaths, legacyFreshInterval); len(obsDelta) > 0 {
							raw, err := marshalBusinessTelemetryEvent(nil, obsDelta)
							if err != nil {
								return err
							}
							if err := send(raw); err != nil {
								return err
							}
						}
						telemetryPending = false
						lastTelemetryCheckAt = snapshotNow
					}
				} else if scope == businessScopeLegacy {
					if telemetryDue {
						telemetryPending = false
						lastTelemetryCheckAt = snapshotNow
					}
					if legacyFreshDue {
						if len(lastLegacySamples) > 0 || len(lastLegacyObservatory) > 0 {
							legacyFreshAt = snapshotNow.Add(legacyFreshInterval)
						} else {
							legacyFreshAt = time.Time{}
						}
					}
				}
			}
		}

		var stateWake, telemetryWake time.Time
		if !statePendingSince.IsZero() {
			stateWake = statePendingSince.Add(stateCoalesce)
		}
		if (scope != businessScopeState || len(lastObservatory) > 0) && telemetryPending {
			telemetryWake = lastTelemetryCheckAt.Add(telemetryInterval)
		}
		nextWakeup := earliestTime(nextExpiry, stateWake, telemetryWake, idleSettleAt, legacyFreshAt)
		if err := waitForBusinessEvent(ctx, changed, nextWakeup, keepalive.C, send); err != nil {
			return err
		}
	}
	return ctx.Err()
}

func waitForBusinessEvent(ctx context.Context, changed <-chan struct{}, deadline time.Time, keepalive <-chan time.Time, send func([]byte) error) error {
	var expiry <-chan time.Time
	if !deadline.IsZero() {
		timer := time.NewTimer(time.Until(deadline))
		defer timer.Stop()
		expiry = timer.C
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-changed:
			return nil
		case <-expiry:
			return nil
		case <-keepalive:
			// An empty frame only keeps the connection alive. It never reads state.
			if err := send(nil); err != nil {
				return err
			}
		}
	}
}

func (s *Store) serveBusinessEvents(w http.ResponseWriter, r *http.Request, scope businessWatchScope) {
	writer := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	ctx, cancel := context.WithDeadline(r.Context(), r.TLS.PeerCertificates[0].NotAfter)
	defer cancel()
	started := false
	err := s.watchBusinessWithScope(ctx, scope, func(payload []byte) error {
		deadlineErr := writer.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if deadlineErr != nil && !errors.Is(deadlineErr, http.ErrNotSupported) {
			return deadlineErr
		}
		started = true
		var err error
		if len(payload) == 0 {
			_, err = fmt.Fprint(w, ": keepalive\n\n")
		} else {
			_, err = fmt.Fprintf(w, "data: %s\n\n", payload)
		}
		if err != nil {
			return err
		}
		if err := writer.Flush(); err != nil {
			return err
		}
		if deadlineErr == nil {
			return writer.SetWriteDeadline(time.Time{})
		}
		return nil
	})
	if err != nil && !started && ctx.Err() == nil {
		http.Error(w, "business events unavailable", http.StatusServiceUnavailable)
	}
}
