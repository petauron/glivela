import { latencyKey, type RouteLatency } from "./RouteLatency";
import type { AgentView } from "@/types";
import { pooledRouteAwaitingAdmission } from "./route-delivery";
import {
  buildEndpointNodeMap,
  groupRuntimesByPhysicalHost,
  isSuspensionActive,
  physicalHostDisplayName,
  runtimePhysicalHostId,
  summarizePhysicalHost,
} from "./control-format";
import type {
  EntryObservatoryPathView,
  EntryRelayConfig,
  Inventory,
  LandingGroup,
  ObservatoryConfig,
  RelayPoolMember,
  RelayPoolMemberView,
  RelayPoolStrategy,
  RelayPoolView,
  Route,
  RouteTrafficSample,
  Runtime,
  SocketCutoverPlan,
} from "./control-types";

export const RELAY_POOL_PORT = 24000;
export const MAX_IDENTIFIER_LENGTH = 128;
export const MAX_DISPLAY_NAME_RUNES = 512;
export const MAX_DRAIN_REASON_RUNES = 128;
export const MIN_OBSERVATORY_INTERVAL_SEC = 10;
export const MAX_OBSERVATORY_INTERVAL_SEC = 300;
export const DEFAULT_OBSERVATORY_CONFIG: ObservatoryConfig = {
  destination: "https://www.gstatic.com/generate_204",
  intervalSec: 10,
  sampling: 3,
  timeoutSec: 5,
};
export const DEFAULT_POOL_STRATEGY: RelayPoolStrategy = {
  expected: 1,
  maxRttMs: 500,
  tolerance: 0.05,
};

export type ObservatorySampleState = "healthy" | "unhealthy" | "stale" | "no-sample";

export type EvaluatedObservatorySample = {
  state: ObservatorySampleState;
  stale: boolean;
  delayMs?: number;
  averageMs?: number;
  minMs?: number;
  maxMs?: number;
  allSamples: number;
  failedSamples: number;
  lastErrorReason?: string;
  sampledAt?: string;
  ageMs?: number;
  outboundTag?: string;
};

export type FullPathStatus = {
  id: string;
  route: Route;
  entryId: string;
  poolId: string;
  relayNodeId: string;
  egressId: string;
  memberOrder: number;
  // Layer 1: Desired configuration
  desiredRouteEnabled: boolean;
  memberDrained: boolean;
  drainReason?: string;
  drainResumeAt?: string;
  nodeSuspended: boolean;
  // Layer 2: Control-plane admission & node applied receipts
  admitted: boolean;
  entryRuntimeReady: boolean;
  relayRuntimeReady: boolean;
  landingRuntimeReady: boolean;
  entryDesiredRev: string;
  entryAppliedRev: string;
  relayDesiredRev: string;
  relayAppliedRev: string;
  landingDesiredRev: string;
  landingAppliedRev: string;
  // Layer 3: Low-frequency Observatory telemetry sample
  telemetry: EvaluatedObservatorySample;
  // Layer 3b: Per-leg TCP handshake probes (Leg 1: entry -> relay:24000, Leg 2: relay -> landing:24000)
  leg1Latency?: RouteLatency;
  leg2Latency?: RouteLatency;
  leg1ProbeKey?: string;
  leg2ProbeKey?: string;
};

export type PooledRouteSummary = {
  route: Route;
  pool?: RelayPoolView;
  paths: FullPathStatus[];
  admittedCount: number;
  totalMembers: number;
  healthyCount: number;
  unhealthyCount: number;
  staleCount: number;
  noSampleCount: number;
  bestDelayMs?: number;
  blockedByEmptyPool: boolean;
  awaitingAdmission: boolean;
};

export type RouteTopologyKind = "pooled" | "legacy-three-hop" | "two-hop";

export type TopologyFilter = "all" | "pooled" | "two-hop" | "attention";

export type TopologySelection =
  | { kind: "entry"; id: string }
  | { kind: "pool"; id: string }
  | { kind: "member"; poolId: string; nodeId: string }
  | { kind: "legacy-relay"; id: string }
  | { kind: "legacy-route"; id: string }
  | { kind: "legacy-branch"; relayId: string; side: "entry" | "landing"; endpointId: string }
  | { kind: "landing"; id: string; corridorId?: string }
  | { kind: "two-hop"; id: string }
  | { kind: "path"; id: string }
  | null;

export type TopologyEntryNode = {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  runtime?: Runtime;
  suspended: boolean;
  relayConfig?: EntryRelayConfig;
  observatory: ObservatoryConfig;
  customObservatory: boolean;
  routeCount: number;
  pooledRouteCount: number;
  legacyThreeHopCount: number;
  twoHopRouteCount: number;
};

export type TopologyMemberSlot = {
  poolId: string;
  nodeId: string;
  name: string;
  order: number;
  x: number;
  y: number;
  width: number;
  height: number;
  member: RelayPoolMemberView;
  runtime?: Runtime;
};

export type TopologyPoolNode = {
  id: string;
  name: string;
  pool: RelayPoolView;
  x: number;
  y: number;
  width: number;
  height: number;
  members: TopologyMemberSlot[];
  activeMemberCount: number;
  revocationPending: number;
  admittedRouteCount: number;
  pendingCutoverCount: number;
};

export type TopologyLegacyRelayNode = {
  id: string;
  relayNodeId: string;
  name: string;
  pendingPoolIds: string[];
  routeIds: string[];
  x: number;
  y: number;
  width: number;
  height: number;
  runtime?: Runtime;
  suspended: boolean;
};

export type TopologyLandingNode = {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  runtime?: Runtime;
  suspended: boolean;
  incomingTwoHop: number;
  incomingPooled: number;
  incomingLegacyThreeHop: number;
};

export type TopologyTwoHopEdge = {
  id: string;
  route: Route;
  entryId: string;
  landingId: string;
  isIpv4Split: boolean;
  desiredEnabled: boolean;
  entryReady: boolean;
  landingReady: boolean;
  suspended: boolean;
  latencyState: "ready" | "slow" | "unreachable" | "stale" | "no-sample" | "unavailable";
  latencyMs?: number;
  checkedAt?: string;
  latency?: RouteLatency;
  latencyProbeKey?: string;
  groupProbeDelays?: number[];
  corridorY: number;
  corridorLeftX: number;
  corridorRightX: number;
  d: string;
  labelX: number;
  labelY: number;
};

export type TopologyLegacyEdge = {
  id: string;
  route: Route;
  entryId: string;
  legacyRelayNodeId: string;
  relayNodeId: string;
  landingId: string;
  pendingRelayPoolId?: string;
  desiredEnabled: boolean;
  entryReady: boolean;
  relayReady: boolean;
  landingReady: boolean;
  suspended: boolean;
};

type TopologyConnection = { d: string; labelX: number; labelY: number };

export type TwoHopStatusCounts = {
  healthyCount: number;
  slowCount: number;
  unhealthyCount: number;
  staleOrEmptyCount: number;
  inactiveCount: number;
};

export type TopologyTwoHopGroup = TopologyConnection & {
  landingId: string;
  edges: TopologyTwoHopEdge[];
  branches: string;
  corridorY: number;
  corridorLeftX: number;
  corridorRightX: number;
  labelText: string;
  pillWidth: number;
  status: TwoHopStatusCounts;
};

export type TopologyLegacyBranch = TopologyConnection & {
  id: string;
  relayId: string;
  side: "entry" | "landing";
  endpointId: string;
  edges: TopologyLegacyEdge[];
  pendingCount: number;
  labelHidden: boolean;
};

export type TopologyEntryPoolEdge = {
  id: string;
  entryId: string;
  poolId: string;
  routes: Route[];
  desiredEnabledCount: number;
  admittedRelayCount: number;
  blocked: boolean;
  entryReady: boolean;
  d: string;
  labelX: number;
  labelY: number;
};

export type TopologyPoolLandingEdge = {
  id: string;
  path: FullPathStatus;
  d: string;
  labelX: number;
  labelY: number;
};

export type TopologyCorridorSummary = TwoHopStatusCounts & {
  dense: boolean;
  tracksCollapsed: boolean;
  summaryY: number;
  totalCount: number;
};

export function summarizeTwoHopEdges(edges: readonly TopologyTwoHopEdge[]): TwoHopStatusCounts {
  let healthyCount = 0;
  let slowCount = 0;
  let unhealthyCount = 0;
  let staleOrEmptyCount = 0;
  let inactiveCount = 0;
  for (const edge of edges) {
    if (!edge.desiredEnabled || edge.suspended || edge.latencyState === "unavailable") {
      inactiveCount++;
    } else if (edge.latencyState === "ready" || edge.latencyState === "slow") {
      healthyCount++;
      if (edge.latencyState === "slow") slowCount++;
    } else if (edge.latencyState === "unreachable") {
      unhealthyCount++;
    } else {
      staleOrEmptyCount++;
    }
  }
  return { healthyCount, slowCount, unhealthyCount, staleOrEmptyCount, inactiveCount };
}

export const TWO_HOP_INLINE_LABEL_LIMIT = 4;
export const TWO_HOP_GROUP_INLINE_LABEL_LIMIT = 12;

// Conservative proportional-font width estimator (in CSS/SVG px) so wide uppercase ASCII
// characters (e.g. W/M) and CJK ideographs never overflow cards or collide with badges.
function isRegionalIndicator(cp: number): boolean {
  return cp >= 0x1f1e6 && cp <= 0x1f1ff;
}

function splitSvgGlyphs(value: string): string[] {
  const chars = Array.from(value);
  const glyphs: string[] = [];
  for (let i = 0; i < chars.length; i += 1) {
    const cur = chars[i];
    const next = chars[i + 1];
    if (
      next &&
      isRegionalIndicator(cur.codePointAt(0) ?? 0) &&
      isRegionalIndicator(next.codePointAt(0) ?? 0)
    ) {
      glyphs.push(cur + next);
      i += 1;
    } else {
      glyphs.push(cur);
    }
  }
  return glyphs;
}

function estimateSvgGlyphWidth(glyph: string, fontSizePx: number): number {
  const cp = glyph.codePointAt(0) ?? 0;
  if (glyph.length > 2 && isRegionalIndicator(cp)) {
    return fontSizePx * 1.18;
  }
  if (cp > 0x2e7f) {
    return fontSizePx * 1.04;
  }
  if (glyph === "W" || glyph === "M" || glyph === "@" || glyph === "%") {
    return fontSizePx * 0.96;
  }
  if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x30 && cp <= 0x39)) {
    return fontSizePx * 0.74;
  }
  if ("ilI1tfrj.,:;-|! `'\"()[]/".includes(glyph)) {
    return fontSizePx * 0.38;
  }
  return fontSizePx * 0.6;
}

export function estimateSvgTextWidth(value: string, fontSizePx: number): number {
  let width = 0;
  for (const glyph of splitSvgGlyphs(value)) {
    width += estimateSvgGlyphWidth(glyph, fontSizePx);
  }
  return width;
}

export function truncateSvgText(value: string, maxPx: number, fontSizePx: number): string {
  if (estimateSvgTextWidth(value, fontSizePx) <= maxPx) return value;
  const ellipsisPx = fontSizePx * 0.95;
  const budget = Math.max(0, maxPx - ellipsisPx);
  let width = 0;
  let out = "";
  for (const glyph of splitSvgGlyphs(value)) {
    const next = estimateSvgGlyphWidth(glyph, fontSizePx);
    if (width + next > budget) break;
    width += next;
    out += glyph;
  }
  return `${out.trimEnd()}…`;
}

// In dense top corridors where horizontal bridge lanes sit only ~2-3 SVG units apart,
// resolve pointer clicks strictly inside the shared horizontal bridge span by nearest
// centerline Y; curved left/right transitions outside [commonLeftX, commonRightX] keep their own edge ID.
export function findNearestDenseTwoHopEdge(
  edges: readonly TopologyTwoHopEdge[],
  svgX: number,
  svgY: number,
): TopologyTwoHopEdge | null {
  if (edges.length === 0) return null;
  let commonLeftX = Number.NEGATIVE_INFINITY;
  let commonRightX = Number.POSITIVE_INFINITY;
  for (const edge of edges) {
    if (edge.corridorLeftX > commonLeftX) commonLeftX = edge.corridorLeftX;
    if (edge.corridorRightX < commonRightX) commonRightX = edge.corridorRightX;
  }
  if (svgX < commonLeftX || svgX > commonRightX) return null;
  let best: TopologyTwoHopEdge | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const edge of edges) {
    const dist = Math.abs(edge.corridorY - svgY);
    if (dist < bestDist) {
      bestDist = dist;
      best = edge;
    }
  }
  return best && bestDist <= 14 ? best : null;
}

export function findNearestTwoHopGroup(
  groups: readonly TopologyTwoHopGroup[],
  svgX: number,
  svgY: number,
): TopologyTwoHopGroup | null {
  if (groups.length === 0) return null;
  let commonLeftX = Number.NEGATIVE_INFINITY;
  let commonRightX = Number.POSITIVE_INFINITY;
  for (const group of groups) {
    if (group.corridorLeftX > commonLeftX) commonLeftX = group.corridorLeftX;
    if (group.corridorRightX < commonRightX) commonRightX = group.corridorRightX;
  }
  if (svgX < commonLeftX || svgX > commonRightX) return null;
  let best: TopologyTwoHopGroup | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const group of groups) {
    const dist = Math.abs(group.labelY - svgY);
    if (dist < bestDist) {
      bestDist = dist;
      best = group;
    }
  }
  return best && bestDist <= 14 ? best : null;
}

function stripEndpointPort(endpoint?: string): string {
  if (!endpoint) return "";
  const trimmed = endpoint.trim();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end > 1) return trimmed.slice(1, end);
  }
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon > 0 && trimmed.indexOf(":") === lastColon) {
    return trimmed.slice(0, lastColon);
  }
  return trimmed;
}

export type TwoHopLatencyIndex = Map<string, RouteLatency[]>;

export function indexTwoHopLatencies(latencies: Map<string, RouteLatency>): TwoHopLatencyIndex {
  const index: TwoHopLatencyIndex = new Map();
  for (const item of latencies.values()) {
    const bucketKey = latencyKey(item.entryId, item.landingId, item.port);
    const bucket = index.get(bucketKey);
    if (bucket) bucket.push(item);
    else index.set(bucketKey, [item]);
  }
  return index;
}

// Match route-latencies for both unsourced IPv4 (entry/landing/port) and sourced IPv6
// bound-server-transport probes (entry/landing/port/source/address) without guessing on ambiguity.
export function findTwoHopLatency(
  latencies: Map<string, RouteLatency>,
  route: Route,
  landingId: string,
  port: number,
  index?: TwoHopLatencyIndex,
): RouteLatency | undefined {
  const bucketKey = latencyKey(route.entryId, landingId, port);
  let candidates = (
    index
      ? index.get(bucketKey) ?? []
      : [...latencies.values()].filter(
          (item) => item.entryId === route.entryId && item.landingId === landingId && item.port === port,
        )
  ).filter((item) => {
    // Backend two-hop probes are only ever unsourced or IPv6-sourced; exclude IPv4-sourced
    // RelayPool port-24000 probes so dual-role nodes never cross-contaminate two-hop lookup.
    const src = item.source?.trim() ?? "";
    return src === "" || src.includes(":");
  });
  if (candidates.length === 0) return undefined;
  if (route.landingAddress) {
    const exact = candidates.filter((item) => stripEndpointPort(item.address) === route.landingAddress);
    if (exact.length > 0) {
      candidates = exact;
    } else {
      const unaddressed = candidates.filter((item) => !stripEndpointPort(item.address));
      if (unaddressed.length === 0) return undefined;
      candidates = unaddressed;
    }
  }
  if (candidates.length === 1) return candidates[0];
  if (route.ingressFamily) {
    const wantIpv6 = route.ingressFamily === "ipv6";
    const byFamily = candidates.filter((item) => {
      const host = stripEndpointPort(item.address) || item.source || "";
      return host !== "" && host.includes(":") === wantIpv6;
    });
    if (byFamily.length > 0) candidates = byFamily;
  }
  if (candidates.length === 1) return candidates[0];
  if (!route.landingAddress && route.ingressFamily !== "ipv6") {
    return latencies.get(bucketKey);
  }
  return undefined;
}

export type RelayPoolLegLatencies = {
  leg1?: RouteLatency;
  leg2?: RouteLatency;
  leg1ProbeKey?: string;
  leg2ProbeKey?: string;
};

// Match sourced per-leg TCP probes on port 24000 for a pooled three-hop path:
// Leg 1 (entry -> relay:24000) and Leg 2 (relay -> fixed landing:24000),
// mirroring backend resolveRelayMemberHops without guessing on ambiguity.
export function findRelayPoolLegLatencies(
  latencies: Map<string, RouteLatency>,
  route: Route,
  member: Pick<RelayPoolMemberView, "nodeId" | "ingressIpv4" | "ingressIpv6" | "egressIpv4" | "egressIpv6">,
  entryRelayConfigs?: Record<string, EntryRelayConfig>,
  index?: TwoHopLatencyIndex,
  entryRuntime?: Pick<Runtime, "publicIpv4" | "publicIpv6">,
): RelayPoolLegLatencies {
  if (member.nodeId === route.entryId || member.nodeId === route.egressId) {
    return {};
  }
  const lookupSourced = (fromId: string, toId: string): RouteLatency[] => {
    const bucketKey = latencyKey(fromId, toId, RELAY_POOL_PORT);
    const raw = index
      ? index.get(bucketKey) ?? []
      : [...latencies.values()].filter(
          (item) => item.entryId === fromId && item.landingId === toId && item.port === RELAY_POOL_PORT,
        );
    return raw.filter((item) => {
      const src = item.source?.trim() ?? "";
      const addr = stripEndpointPort(item.address);
      return src !== "" && addr !== "" && src !== addr && src.includes(":") === addr.includes(":");
    });
  };

  const ingressV4 = member.ingressIpv4?.trim() ?? "";
  const ingressV6 = member.ingressIpv6?.trim() ?? "";
  const egressV4 = member.egressIpv4?.trim() ?? "";
  const egressV6 = member.egressIpv6?.trim() ?? "";
  const landingAddr = stripEndpointPort(route.landingAddress);

  // Mirror backend resolveRelayMemberHops fail-closed hop compatibility: if either hop
  // lacks a compatible family address, this member cannot serve the route and must not
  // borrow another route's live physical probe.
  if (landingAddr) {
    const wantLandingV6 = landingAddr.includes(":");
    const expectedEgress = wantLandingV6 ? egressV6 : egressV4;
    if (expectedEgress === "" || expectedEgress === landingAddr) {
      return {};
    }
  } else if (egressV4 === "" && egressV6 === "") {
    return {};
  }

  const entryCfg = entryRelayConfigs?.[route.entryId];
  const effSrcV4 = entryCfg?.sourceIpv4?.trim() || entryRuntime?.publicIpv4?.trim() || "";
  const effSrcV6 = entryCfg?.sourceIpv6?.trim() || entryRuntime?.publicIpv6?.trim() || "";
  const hasEntrySourceInfo = effSrcV4 !== "" || effSrcV6 !== "";
  const allowV4 = !route.ingressFamily || route.ingressFamily === "ipv4";
  const allowV6 = !route.ingressFamily || route.ingressFamily === "ipv6";
  const v6Compat = allowV6 && ingressV6 !== "" && (!hasEntrySourceInfo || (effSrcV6 !== "" && effSrcV6 !== ingressV6));
  const v4Compat = allowV4 && ingressV4 !== "" && (!hasEntrySourceInfo || (effSrcV4 !== "" && effSrcV4 !== ingressV4));
  if (!v6Compat && !v4Compat) {
    return {};
  }

  // Leg 1: entry -> relay:24000
  let leg1Candidates = lookupSourced(route.entryId, member.nodeId);
  if (route.ingressFamily === "ipv4" || route.ingressFamily === "ipv6") {
    const wantIpv6 = route.ingressFamily === "ipv6";
    leg1Candidates = leg1Candidates.filter((item) => stripEndpointPort(item.address).includes(":") === wantIpv6);
  }
  leg1Candidates = leg1Candidates.filter((item) => {
    const addr = stripEndpointPort(item.address);
    return addr.includes(":") ? ingressV6 !== "" && addr === ingressV6 : ingressV4 !== "" && addr === ingressV4;
  });
  if (hasEntrySourceInfo) {
    leg1Candidates = leg1Candidates.filter((item) => {
      const src = item.source?.trim() ?? "";
      return src.includes(":") ? effSrcV6 !== "" && src === effSrcV6 : effSrcV4 !== "" && src === effSrcV4;
    });
  }
  if (leg1Candidates.length > 1 && !route.ingressFamily) {
    const v6 = leg1Candidates.filter((item) => stripEndpointPort(item.address).includes(":"));
    if (v6.length > 0) leg1Candidates = v6;
  }
  const leg1 = leg1Candidates.length === 1 ? leg1Candidates[0] : undefined;

  // Leg 2: relay -> fixed landing:24000
  let leg2Candidates = lookupSourced(member.nodeId, route.egressId);
  if (landingAddr) {
    const wantIpv6 = landingAddr.includes(":");
    const expectedEgress = wantIpv6 ? egressV6 : egressV4;
    leg2Candidates = leg2Candidates.filter(
      (item) => stripEndpointPort(item.address) === landingAddr && item.source?.trim() === expectedEgress,
    );
  } else {
    leg2Candidates = leg2Candidates.filter((item) => {
      const addr = stripEndpointPort(item.address);
      const expectedEgress = addr.includes(":") ? egressV6 : egressV4;
      return expectedEgress !== "" && expectedEgress !== addr && item.source?.trim() === expectedEgress;
    });
  }
  const leg2 = leg2Candidates.length === 1 ? leg2Candidates[0] : undefined;

  return {
    leg1,
    leg2,
    leg1ProbeKey: leg1 ? latencyKey(leg1.entryId, leg1.landingId, leg1.port, leg1.source, leg1.address) : undefined,
    leg2ProbeKey: leg2 ? latencyKey(leg2.entryId, leg2.landingId, leg2.port, leg2.source, leg2.address) : undefined,
  };
}

export function evaluateTwoHopLatencyState(
  lat: RouteLatency | undefined,
  now: number,
  latencyFailed: boolean,
): TopologyTwoHopEdge["latencyState"] {
  if (lat?.state === "unavailable") return "unavailable";
  const checkedMs = lat?.checkedAt ? Date.parse(lat.checkedAt) : NaN;
  const isStale = latencyFailed || lat?.state === "stale" || (Number.isFinite(checkedMs) && now - checkedMs > 120_000);
  if (isStale) return "stale";
  if (lat?.state === "unreachable") return "unreachable";
  if (lat?.latencyMs != null && Number.isFinite(lat.latencyMs)) return lat.latencyMs > 100 ? "slow" : "ready";
  return "no-sample";
}

export type TopologyModel = {
  width: number;
  height: number;
  corridorBottomY: number;
  columns: {
    entryX: number;
    poolX: number;
    landingX: number;
  };
  corridor: TopologyCorridorSummary;
  entries: TopologyEntryNode[];
  pools: TopologyPoolNode[];
  legacyRelays: TopologyLegacyRelayNode[];
  landings: TopologyLandingNode[];
  twoHopEdges: TopologyTwoHopEdge[];
  twoHopGroups: TopologyTwoHopGroup[];
  legacyEdges: TopologyLegacyEdge[];
  legacyBranches: TopologyLegacyBranch[];
  entryPoolEdges: TopologyEntryPoolEdge[];
  poolLandingEdges: TopologyPoolLandingEdge[];
  allFullPaths: FullPathStatus[];
};

export type InspectedCutoverState = {
  seq: number;
  pending: boolean;
  failed?: string;
  invalidated?: string;
  plan?: SocketCutoverPlan;
  inspectedRevision?: string;
};

// Matches Go model.go ValidIdentifier: 1..128 ASCII [a-zA-Z0-9_-], no dots.
export function isValidIdentifier(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function runeLength(value: string): number {
  return Array.from(value).length;
}

// Matches Go model.go validDisplayName (non-empty trimmed, <= 512 runes, no CR/LF/NUL).
export function isValidDisplayName(value: string): boolean {
  return value !== "" && value.trim() === value && runeLength(value) <= MAX_DISPLAY_NAME_RUNES && !/[\r\n\0]/.test(value);
}

// Matches Go relay_pool.go DrainReason check (<= 128 runes, trimmed, no CR/LF/NUL).
export function isValidDrainReason(value: string): boolean {
  return value.trim() === value && runeLength(value) <= MAX_DRAIN_REASON_RUNES && !/[\r\n\0]/.test(value);
}

export function isZeroTimestamp(value?: string): boolean {
  return !value || value.startsWith("0001-");
}

export function routeTopologyKind(route: Route): RouteTopologyKind {
  if (route.relayPoolId) return "pooled";
  if (route.relayId || route.pendingLegacyCutover) return "legacy-three-hop";
  return "two-hop";
}

// Matches control/socket_cutover.go cutoverConsumerMigratable().
export function isCutoverConsumerMigratable(kind: string): boolean {
  return kind === "two-hop-source" || kind === "two-hop-transport" || kind === "legacy-three-hop-landing";
}

export function cutoverConsumerKindLabel(kind: string): string {
  switch (kind) {
    case "two-hop-source":
      return "双跳代理共享监听源授权";
    case "two-hop-transport":
      return "双跳代理服务端传输";
    case "legacy-three-hop-landing":
      return "旧三跳下游落地";
    case "legacy-three-hop-relay":
      return "旧三跳中转入站（需先迁移旧三跳）";
    case "pooled-route-landing":
      return "三跳代理固定出口（中转池）";
    case "pooled-route-relay":
      return "三跳代理中继入站（中转池）";
    default:
      return kind;
  }
}

export function canStartSocketCutover(
  inspected: InspectedCutoverState | undefined,
  currentTargetRevision: string,
): { allowed: boolean; reason: string; migratableCount: number } {
  if (!inspected) {
    return { allowed: false, reason: "请先执行占用检查，确认全部受影响消费方后再开启切窗。", migratableCount: 0 };
  }
  if (inspected.pending) {
    return { allowed: false, reason: "正在重新检查端口 24000 占用与消费方范围，请稍候…", migratableCount: 0 };
  }
  if (inspected.invalidated) {
    return { allowed: false, reason: inspected.invalidated, migratableCount: 0 };
  }
  if (inspected.failed) {
    return { allowed: false, reason: `最近一次占用检查失败（${inspected.failed}），请重新检查确认影响范围后再开启切窗。`, migratableCount: 0 };
  }
  if (!inspected.plan || !inspected.plan.scopeDigest) {
    return { allowed: false, reason: "缺少有效的切窗范围摘要，请重新检查占用与影响范围。", migratableCount: 0 };
  }
  if (inspected.inspectedRevision !== currentTargetRevision) {
    return { allowed: false, reason: "目标节点修订号已变更，请重新检查占用与影响范围。", migratableCount: 0 };
  }
  if (!inspected.plan.occupied) {
    return { allowed: false, reason: "该地址端口 24000 当前未被单用户监听占用，无需切窗。", migratableCount: 0 };
  }
  if (inspected.plan.deferred || inspected.plan.blockingConsumers.length > 0) {
    return { allowed: false, reason: "存在未就绪、暂停或阻塞的消费方，切窗被延后。", migratableCount: 0 };
  }
  const migratableCount = inspected.plan.consumers.filter((c) => isCutoverConsumerMigratable(c.kind)).length;
  if (migratableCount === 0) {
    return { allowed: false, reason: "当前占用监听上没有可迁移的受影响消费方，控制面将拒绝启动切窗。", migratableCount: 0 };
  }
  return { allowed: true, reason: "", migratableCount };
}

export function findPoolAtSvgPoint<
  T extends { id: string; x: number; y: number; width: number; height: number },
>(
  pools: readonly T[],
  svgX: number,
  svgY: number,
  padding = 6,
): T | null {
  for (const pool of pools) {
    if (
      svgX >= pool.x - padding &&
      svgX <= pool.x + pool.width + padding &&
      svgY >= pool.y - padding &&
      svgY <= pool.y + pool.height + padding
    ) {
      return pool;
    }
  }
  return null;
}

export function isRelayPoolCandidateRuntime(runtime?: Runtime): runtime is Runtime & { certificateId: string } {
  return !!runtime && runtime.role === "landing" && !!runtime.certificateId?.trim();
}

export type RelayHostAddresses = { ipv4: string[]; ipv6: string[] };
export type RelayAddressAgent = Pick<AgentView, "id"> & Partial<Pick<AgentView, "networkCandidates" | "status" | "credentialRevoked">>;

export function relayHostAddressesByNode(
  inventory: Pick<Inventory, "nodes" | "runtimes">,
  agents: readonly RelayAddressAgent[],
): Map<string, RelayHostAddresses> {
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
  const bindings = new Map(inventory.nodes.map((node) => [node.id, node.centerAgentId]));
  const addresses = new Map<string, RelayHostAddresses>();
  for (const runtime of inventory.runtimes) {
    if (!isRelayPoolCandidateRuntime(runtime)) continue;
    const hostId = runtime.hostId || runtime.id;
    const agent = agentsById.get(bindings.get(hostId) || hostId);
    if (!agent?.networkCandidates || agent.status === "disabled" || agent.credentialRevoked) continue;

    // Vastora reports canonical addresses assigned to the host's own interfaces.
    const publicAddresses = new Set(
      agent.networkCandidates.filter((candidate) => candidate.kind === "public").map((candidate) => candidate.address),
    );
    if (publicAddresses.size === 0) continue;
    const ipv4: string[] = [];
    const ipv6: string[] = [];
    for (const address of publicAddresses) {
      (address.includes(":") ? ipv6 : ipv4).push(address);
    }
    addresses.set(runtime.id, { ipv4, ipv6 });
  }
  return addresses;
}

export function buildDefaultRelayPoolMember(runtime?: Runtime, addresses?: RelayHostAddresses): RelayPoolMember | null {
  if (!isRelayPoolCandidateRuntime(runtime)) return null;
  const egressIp = runtime.egressIp?.trim();
  const publicIpv4 = runtime.publicIpv4?.trim() || (addresses?.ipv4.length === 1 ? addresses.ipv4[0] : undefined);
  const publicIpv6 = runtime.publicIpv6?.trim() || (addresses?.ipv6.length === 1 ? addresses.ipv6[0] : undefined);
  return {
    nodeId: runtime.id,
    certificateId: runtime.certificateId.trim(),
    ingressIpv4: publicIpv4 || undefined,
    ingressIpv6: publicIpv6 || undefined,
    egressIpv4: egressIp && !egressIp.includes(":") ? egressIp : publicIpv4 || undefined,
    egressIpv6: egressIp && egressIp.includes(":") ? egressIp : publicIpv6 || undefined,
  };
}

export function normalizeRelayPoolMember(member: RelayPoolMember | RelayPoolMemberView): RelayPoolMember {
  const payload: RelayPoolMember = {
    nodeId: member.nodeId.trim(),
    certificateId: member.certificateId.trim(),
  };
  if (member.ingressIpv4?.trim()) payload.ingressIpv4 = member.ingressIpv4.trim();
  if (member.ingressIpv6?.trim()) payload.ingressIpv6 = member.ingressIpv6.trim();
  if (member.egressIpv4?.trim()) payload.egressIpv4 = member.egressIpv4.trim();
  if (member.egressIpv6?.trim()) payload.egressIpv6 = member.egressIpv6.trim();
  if (member.drained) {
    payload.drained = true;
    const reason = member.drainReason?.trim();
    if (reason) payload.drainReason = reason;
    if (member.drainResumeAt && !isZeroTimestamp(member.drainResumeAt)) {
      payload.drainResumeAt = member.drainResumeAt;
    }
  }
  return payload;
}

// Strict allowlisted RouteChange payload builder so Go's DisallowUnknownFields()
// never rejects view-only BusinessRoute fields on toggle or deletion.
export function buildRouteChangePayload(
  row: Route,
  overrides: {
    enabled?: boolean;
    udp?: boolean;
    hideNative?: boolean;
    delete?: boolean;
    expectedRevision: string;
  },
) {
  const payload: Record<string, unknown> = {
    id: row.id,
    accountId: row.accountId,
    entryId: row.entryId,
    egressId: row.egressId,
    enabled: overrides.enabled ?? row.enabled,
    hideNative: overrides.hideNative ?? row.hideNative,
    expectedRevision: overrides.expectedRevision,
  };
  if (row.ipv4EgressId) payload.ipv4EgressId = row.ipv4EgressId;
  if (row.relayPoolId) payload.relayPoolId = row.relayPoolId;
  const nextUdp = overrides.udp !== undefined ? overrides.udp : row.udp;
  if (nextUdp !== undefined) payload.udp = nextUdp;
  if (overrides.delete) payload.delete = true;
  return payload;
}

export function buildRelayPoolChangePayload(params: {
  id: string;
  name: string;
  revision: string;
  expectedRevision: string;
  strategy: RelayPoolStrategy;
  members: (RelayPoolMember | RelayPoolMemberView)[];
  delete?: boolean;
}) {
  const strategy: RelayPoolStrategy = {
    expected: params.strategy.expected,
    maxRttMs: params.strategy.maxRttMs,
  };
  if (params.strategy.tolerance !== undefined && Number.isFinite(params.strategy.tolerance) && params.strategy.tolerance > 0) {
    strategy.tolerance = params.strategy.tolerance;
  }
  const body: Record<string, unknown> = {
    pool: {
      id: params.id.trim(),
      name: params.name.trim(),
      revision: params.revision || "0",
      strategy,
      members: params.delete ? [] : params.members.map(normalizeRelayPoolMember),
    },
    expectedRevision: params.expectedRevision,
  };
  if (params.delete) body.delete = true;
  return body;
}

export function buildEntryRelayConfigPayload(
  entryId: string,
  expectedRevision: string,
  expectedConfigRevision: string,
  config: EntryRelayConfig,
) {
  const next: Omit<EntryRelayConfig, "revision"> = {};
  if (config.sourceIpv4?.trim()) next.sourceIpv4 = config.sourceIpv4.trim();
  if (config.sourceIpv6?.trim()) next.sourceIpv6 = config.sourceIpv6.trim();
  if (config.observatory) {
    next.observatory = {
      destination: config.observatory.destination.trim(),
      intervalSec: Math.round(config.observatory.intervalSec),
      sampling: Math.round(config.observatory.sampling),
      timeoutSec: Math.round(config.observatory.timeoutSec),
    };
  }
  return {
    entryId,
    expectedRevision,
    expectedConfigRevision: expectedConfigRevision || "0",
    config: next,
  };
}

export function validatePoolDraft(draft: {
  id: string;
  name: string;
  strategy: RelayPoolStrategy;
  members: RelayPoolMember[];
}): string {
  if (!isValidIdentifier(draft.id.trim())) {
    return "中转池 ID 仅允许 1-128 位字母、数字、下划线或连字符（不含点号或空格）。";
  }
  const name = draft.name.trim();
  if (!isValidDisplayName(name)) {
    return `请填写有效的中转池名称（1-${MAX_DISPLAY_NAME_RUNES} 个字符，不含换行或控制字符）。`;
  }
  if (!Number.isInteger(draft.strategy.expected) || draft.strategy.expected < 1 || draft.strategy.expected > 64) {
    return "参与分流的路径数必须是 1 到 64 的整数。";
  }
  if (!Number.isInteger(draft.strategy.maxRttMs) || draft.strategy.maxRttMs < 50 || draft.strategy.maxRttMs > 30000) {
    return "探测延迟上限必须是 50 到 30000 毫秒之间的整数。";
  }
  const tol = draft.strategy.tolerance ?? 0;
  if (!Number.isFinite(tol) || tol < 0 || tol > 1) {
    return "探测失败率上限必须在 0 到 1 之间。";
  }
  const seen = new Set<string>();
  for (const member of draft.members) {
    if (!member.nodeId || !member.certificateId) return "每个中转成员都必须选择已登记的落地节点及其证书。";
    if (seen.has(member.nodeId)) return `中转成员 ${member.nodeId} 重复，请移除重复项。`;
    seen.add(member.nodeId);
    if (!member.ingressIpv4?.trim() && !member.ingressIpv6?.trim()) {
      return `中转成员 ${member.nodeId} 至少需要填写一个公网入站地址（IPv4 或 IPv6）。`;
    }
    if (!member.egressIpv4?.trim() && !member.egressIpv6?.trim()) {
      return `中转成员 ${member.nodeId} 至少需要填写一个出站源地址（IPv4 或 IPv6）。`;
    }
  }
  return "";
}

export function validateObservatoryDraft(config: ObservatoryConfig): string {
  const dest = config.destination.trim();
  if (!dest || utf8ByteLength(dest) > 512) return "请填写有效的 HTTP/HTTPS 探测目标 URL（不超过 512 字节）。";
  try {
    const parsed = new URL(dest);
    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !parsed.host || parsed.username || parsed.password || parsed.hash) {
      return "探测目标仅支持无鉴权信息与片段的 http:// 或 https:// 地址。";
    }
  } catch {
    return "探测目标 URL 格式无效。";
  }
  if (!Number.isInteger(config.intervalSec) || config.intervalSec < MIN_OBSERVATORY_INTERVAL_SEC || config.intervalSec > MAX_OBSERVATORY_INTERVAL_SEC) {
    return `探测间隔必须在 ${MIN_OBSERVATORY_INTERVAL_SEC} 到 ${MAX_OBSERVATORY_INTERVAL_SEC} 秒之间。`;
  }
  if (!Number.isInteger(config.sampling) || config.sampling < 1 || config.sampling > 10) {
    return "窗口采样次数（sampling）必须在 1 到 10 之间。";
  }
  if (!Number.isInteger(config.timeoutSec) || config.timeoutSec < 1 || config.timeoutSec > 30 || config.timeoutSec > config.intervalSec) {
    return "单次探测超时必须在 1 到 30 秒之间，且不能大于探测间隔。";
  }
  return "";
}

export function effectiveEntryObservatory(entryId: string, configs?: Record<string, EntryRelayConfig>): { config: ObservatoryConfig; custom: boolean } {
  const custom = configs?.[entryId]?.observatory;
  return custom ? { config: custom, custom: true } : { config: DEFAULT_OBSERVATORY_CONFIG, custom: false };
}

export function observatoryStaleThresholdMs(entryId: string, configs?: Record<string, EntryRelayConfig>): number {
  const { config } = effectiveEntryObservatory(entryId, configs);
  // Entry polls local Xray Observatory at most every 15s; require at least 60s
  // or 3x probe interval before marking telemetry stale to avoid false alarms.
  return Math.max(60_000, Math.max(15, config.intervalSec) * 3 * 1000);
}

export function evaluateObservatorySample(
  sample: EntryObservatoryPathView | undefined,
  entryId: string,
  configs: Record<string, EntryRelayConfig> | undefined,
  now: number,
): EvaluatedObservatorySample {
  if (!sample || isZeroTimestamp(sample.sampledAt)) {
    return { state: "no-sample", stale: false, allSamples: 0, failedSamples: 0 };
  }
  const sampledMs = Date.parse(sample.sampledAt);
  if (!Number.isFinite(sampledMs)) {
    return { state: "no-sample", stale: false, allSamples: 0, failedSamples: 0 };
  }
  const ageMs = Math.max(0, now - sampledMs);
  const stale = ageMs > observatoryStaleThresholdMs(entryId, configs);
  return {
    state: stale ? "stale" : sample.alive ? "healthy" : "unhealthy",
    stale,
    delayMs: sample.delayMs,
    averageMs: sample.averageMs,
    minMs: sample.minMs,
    maxMs: sample.maxMs,
    allSamples: sample.allSamples ?? 0,
    failedSamples: sample.failedSamples ?? 0,
    lastErrorReason: sample.lastErrorReason,
    sampledAt: sample.sampledAt,
    ageMs,
    outboundTag: sample.outboundTag,
  };
}

export function landingGroupPathSamples(
  paths: readonly EntryObservatoryPathView[] | undefined,
  route: Route,
  group: LandingGroup,
): EntryObservatoryPathView[] {
  const binding = route.landingGroup;
  if (!binding?.applied || (binding.primaryGroupId !== group.id && binding.ipv4GroupId !== group.id) || !paths?.length) return [];
  const members = new Set(group.members.map((member) => member.nodeId));
  return paths.filter((path) =>
    path.entryId === route.entryId &&
    path.grantId === route.id &&
    path.poolId === group.id &&
    members.has(path.egressId) &&
    Boolean(path.relayNodeId) === Boolean(route.relayPoolId),
  );
}

export function degradedLandingGroups(
  route: Route,
  groups: ReadonlyMap<string, LandingGroup>,
): LandingGroup[] {
  const binding = route.landingGroup;
  if (!binding?.active || !binding.applied) return [];
  const degraded: LandingGroup[] = [];
  for (const [groupId, readyIds] of [
    [binding.primaryGroupId, binding.primaryReadyIds],
    [binding.ipv4GroupId, binding.ipv4ReadyIds],
  ] as const) {
    const group = groupId ? groups.get(groupId) : undefined;
    const primary = group?.members[0];
    if (group && primary && !readyIds.includes(primary.nodeId) &&
        group.members.some((member) => readyIds.includes(member.nodeId))) {
      degraded.push(group);
    }
  }
  return degraded;
}

export function findRouteObservatorySample(
  paths: EntryObservatoryPathView[] | undefined,
  route: Route,
  relayNodeId: string,
  group?: LandingGroup,
): EntryObservatoryPathView | undefined {
  if (!paths?.length || !route.relayPoolId) return undefined;
  if (route.landingGroup?.active && route.landingGroup.primaryGroupId) {
    const samples = group ? landingGroupPathSamples(paths, route, group)
      .filter((path) => path.relayNodeId === relayNodeId) : [];
    return samples.find((path) => path.alive) ?? samples[0];
  }
  const exact = paths.find(
    (p) =>
      p.grantId === route.id &&
      p.entryId === route.entryId &&
      p.poolId === route.relayPoolId &&
      p.relayNodeId === relayNodeId &&
      p.egressId === route.egressId,
  );
  if (exact) return exact;
  return paths.find(
    (p) =>
      (!p.grantId || p.grantId === route.id) &&
      p.entryId === route.entryId &&
      p.poolId === route.relayPoolId &&
      p.relayNodeId === relayNodeId &&
      p.egressId === route.egressId,
  );
}

export function summarizePooledRoute(
  route: Route,
  inventory: Inventory,
  now: number,
  latencies?: Map<string, RouteLatency>,
  latencyIndex?: TwoHopLatencyIndex,
): PooledRouteSummary {
  const pool = (inventory.relayPools ?? []).find((item) => item.id === route.relayPoolId);
  const group = route.landingGroup?.active
    ? inventory.landingGroups?.find((item) => item.id === route.landingGroup?.primaryGroupId)
    : undefined;
  const samples = group
    ? inventory.observatoryPaths?.filter((path) => !isSuspensionActive(inventory.availability?.nodes[path.egressId], now))
    : inventory.observatoryPaths;
  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  const entryRt = runtimesById.get(route.entryId);
  const landingRt = runtimesById.get(route.egressId);
  const admittedSet = new Set(route.activeRelayIds ?? []);
  const paths: FullPathStatus[] = [];

  if (pool) {
    pool.members.forEach((member, index) => {
      const relayRt = runtimesById.get(member.nodeId);
      const sample = findRouteObservatorySample(samples, route, member.nodeId, group);
      const telemetry = evaluateObservatorySample(sample, route.entryId, inventory.entryRelayConfigs, now);
      const nodeSuspended = member.nodeSuspended || isSuspensionActive(inventory.availability?.nodes[member.nodeId], now);
      const admitted =
        route.activeRelayIds !== undefined
          ? admittedSet.has(member.nodeId)
          : (route.activeRelays ?? 0) > 0 && !member.drained && !nodeSuspended && member.runtimeReady;
      const legLatencies =
        latencies && route.enabled && admitted && !member.drained && !nodeSuspended
          ? findRelayPoolLegLatencies(latencies, route, member, inventory.entryRelayConfigs, latencyIndex, entryRt)
          : undefined;
      paths.push({
        id: `${route.id}/${member.nodeId}`,
        route,
        entryId: route.entryId,
        poolId: pool.id,
        relayNodeId: member.nodeId,
        egressId: route.egressId,
        memberOrder: index + 1,
        desiredRouteEnabled: route.enabled,
        memberDrained: member.drained,
        drainReason: member.drainReason,
        drainResumeAt: member.drainResumeAt,
        nodeSuspended,
        admitted,
        entryRuntimeReady: entryRt?.runtimeReady ?? false,
        relayRuntimeReady: member.runtimeReady,
        landingRuntimeReady: landingRt?.runtimeReady ?? false,
        entryDesiredRev: entryRt?.revision ?? "0",
        entryAppliedRev: entryRt?.appliedRevision ?? "0",
        relayDesiredRev: relayRt?.revision ?? "0",
        relayAppliedRev: relayRt?.appliedRevision ?? "0",
        landingDesiredRev: landingRt?.revision ?? "0",
        landingAppliedRev: landingRt?.appliedRevision ?? "0",
        telemetry,
        leg1Latency: legLatencies?.leg1,
        leg2Latency: legLatencies?.leg2,
        leg1ProbeKey: legLatencies?.leg1ProbeKey,
        leg2ProbeKey: legLatencies?.leg2ProbeKey,
      });
    });
  }

  let healthyCount = 0;
  let unhealthyCount = 0;
  let staleCount = 0;
  let noSampleCount = 0;
  let bestDelayMs: number | undefined;
  for (const path of paths) {
    if (!path.admitted) continue;
    if (path.telemetry.state === "healthy") {
      healthyCount++;
      if (path.telemetry.delayMs != null && (bestDelayMs === undefined || path.telemetry.delayMs < bestDelayMs)) {
        bestDelayMs = path.telemetry.delayMs;
      }
    } else if (path.telemetry.state === "unhealthy") {
      unhealthyCount++;
    } else if (path.telemetry.state === "stale") {
      staleCount++;
    } else {
      noSampleCount++;
    }
  }
  const admittedCount = route.activeRelayIds ? route.activeRelayIds.length : route.activeRelays ?? 0;
  const awaitingAdmission = route.enabled && admittedCount === 0 && pooledRouteAwaitingAdmission(route, pool);
  return {
    route,
    pool,
    paths,
    admittedCount,
    totalMembers: pool?.members.length ?? 0,
    healthyCount,
    unhealthyCount,
    staleCount,
    noSampleCount,
    bestDelayMs,
    blockedByEmptyPool: route.enabled && admittedCount === 0 && !awaitingAdmission,
    awaitingAdmission,
  };
}

export function formatSampleAge(sampledAt: string | undefined, now: number): string {
  if (!sampledAt || isZeroTimestamp(sampledAt)) return "尚无样本";
  const ts = Date.parse(sampledAt);
  if (!Number.isFinite(ts)) return "尚无样本";
  const sec = Math.max(0, Math.floor((now - ts) / 1000));
  if (sec < 5) return "刚刚";
  if (sec < 60) return `${sec} 秒前`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  return `${Math.floor(sec / 3600)} 小时前`;
}

export function formatRevisionReceipt(desired: string | undefined, applied: string | undefined, ready: boolean): string {
  const d = desired && desired !== "0" ? `R${desired}` : "R—";
  const a = applied && applied !== "0" ? `R${applied}` : "无回执";
  if (ready && desired && applied === desired) return `已应用 ${a}`;
  if (applied && applied !== "0" && desired && applied !== desired) return `回执 ${a} / 期望 ${d}`;
  return ready ? `已应用 ${d}` : `待回执（期望 ${d}）`;
}

export function cutoverPhaseLabel(phase: string): string {
  switch (phase) {
    case "starting":
      return "切窗启动中";
    case "listener-pending":
      return "等待目标端口 24000 回执";
    case "entries-applying":
      return "正在切换入口配置";
    case "entries-pending":
      return "等待入口应用回执";
    case "rollback-applying":
      return "正在回滚切窗";
    case "rollback-pending":
      return "等待回滚回执";
    case "completed":
      return "已完成";
    case "rolled-back":
      return "已回滚";
    default:
      return phase;
  }
}

export function buildTopologyModel(params: {
  inventory: Inventory;
  names: Map<string, string>;
  latencies: Map<string, RouteLatency>;
  now: number;
  latencyFailed: boolean;
  filter: TopologyFilter;
  entryFilter?: string;
}): TopologyModel {
  const { inventory, names, latencies, now, latencyFailed, filter, entryFilter } = params;
  const nodeName = (id: string) => names.get(id) ?? id;
  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  const poolsAll = inventory.relayPools ?? [];
  const routesRaw = inventory.routes.filter((r) => !entryFilter || r.entryId === entryFilter);
  const landingGroups = new Map((inventory.landingGroups ?? []).map((group) => [group.id, group]));
  const pathsByRoute = new Map<string, EntryObservatoryPathView[]>();
  if (landingGroups.size) {
    for (const path of inventory.observatoryPaths ?? []) {
      if (!path.grantId || !landingGroups.has(path.poolId)) continue;
      const bucket = pathsByRoute.get(path.grantId);
      if (bucket) bucket.push(path);
      else pathsByRoute.set(path.grantId, [path]);
    }
  }

  const latencyIndex = indexTwoHopLatencies(latencies);
  const summaryByRouteId = new Map<string, PooledRouteSummary>();
  for (const route of routesRaw) {
    if (routeTopologyKind(route) === "pooled") {
      summaryByRouteId.set(route.id, summarizePooledRoute(route, inventory, now, latencies, latencyIndex));
    }
  }

  const routeMatchesFilter = (route: Route): boolean => {
    const kind = routeTopologyKind(route);
    if (filter === "pooled") return kind === "pooled" || kind === "legacy-three-hop";
    if (filter === "two-hop") return kind === "two-hop";
    if (filter === "attention") {
      if (kind === "pooled") {
        const s = summaryByRouteId.get(route.id);
        if (!s) return true;
        return (
          s.blockedByEmptyPool ||
          s.awaitingAdmission ||
          s.unhealthyCount > 0 ||
          s.staleCount > 0 ||
          s.noSampleCount > 0 ||
          !!route.retiringLegacyTransport ||
          !route.enabled ||
          route.state !== "verified"
        );
      }
      if (kind === "legacy-three-hop") {
        return !!route.pendingLegacyCutover || !route.enabled || route.state !== "verified";
      }
      const primaryLat = findTwoHopLatency(latencies, route, route.egressId, route.port, latencyIndex);
      const splitLat =
        route.ipv4EgressId && route.ipv4EgressId !== route.egressId
          ? findTwoHopLatency(latencies, route, route.ipv4EgressId, route.ipv4Port ?? 0, latencyIndex)
          : undefined;
      const latNeedsAttention = (lat: RouteLatency | undefined) => {
        const state = evaluateTwoHopLatencyState(lat, now, latencyFailed);
        return state !== "ready" && state !== "slow";
      };
      return (
        !route.enabled ||
        route.state !== "verified" ||
        latNeedsAttention(primaryLat) ||
        (!!route.ipv4EgressId && route.ipv4EgressId !== route.egressId && latNeedsAttention(splitLat))
      );
    }
    return true;
  };

  const routes = routesRaw.filter(routeMatchesFilter);
  const twoHopRoutes = routes.filter((r) => routeTopologyKind(r) === "two-hop");
  const legacyThreeHopRoutes = routes.filter((r) => routeTopologyKind(r) === "legacy-three-hop");
  const pooledRoutes = routes.filter((r) => routeTopologyKind(r) === "pooled");

  const entryIds = new Set<string>();
  if (filter === "all") {
    for (const rt of inventory.runtimes) {
      if (rt.role === "entry" && (!entryFilter || rt.id === entryFilter)) entryIds.add(rt.id);
    }
  }
  for (const route of routes) entryIds.add(route.entryId);

  const referencedPools = new Set([
    ...pooledRoutes.map((route) => route.relayPoolId),
    ...legacyThreeHopRoutes.map((route) => route.pendingRelayPoolId),
  ]);
  const visiblePools =
    filter === "two-hop"
      ? []
      : filter === "attention"
        ? poolsAll.filter(
            (p) =>
              referencedPools.has(p.id) ||
              (!entryFilter &&
                ((p.revocation && !p.revocation.complete) ||
                  p.members.some((m) => m.drained || m.nodeSuspended || !m.runtimeReady))),
          )
        : filter === "pooled" || entryFilter ? poolsAll.filter((p) => referencedPools.has(p.id)) : poolsAll;

  const landingIds = new Set<string>();
  for (const route of routes) {
    landingIds.add(route.egressId);
    if (route.ipv4EgressId) landingIds.add(route.ipv4EgressId);
  }
  if (filter === "all" && !entryFilter) {
    const relayOnlySet = new Set(poolsAll.flatMap((p) => p.members.map((m) => m.nodeId)));
    for (const rt of inventory.runtimes) {
      if (rt.role === "landing" && (!relayOnlySet.has(rt.id) || landingIds.has(rt.id))) {
        landingIds.add(rt.id);
      }
    }
  }

  // Sort pool / three-hop participating entries and landings first so active relay-pool
  // flows align horizontally near the top of the viewport instead of sitting far below two-hop-only nodes.
  const entryTier = (id: string) => {
    if (pooledRoutes.some((r) => r.entryId === id) || legacyThreeHopRoutes.some((r) => r.entryId === id)) return 0;
    if (twoHopRoutes.some((r) => r.entryId === id)) return 1;
    return 2;
  };
  const landingTier = (id: string) => {
    if (pooledRoutes.some((r) => r.egressId === id) || legacyThreeHopRoutes.some((r) => r.egressId === id)) return 0;
    if (twoHopRoutes.some((r) => r.egressId === id || r.ipv4EgressId === id)) return 1;
    return 2;
  };

  const sortedEntryIds = [...entryIds].sort((a, b) => entryTier(a) - entryTier(b) || nodeName(a).localeCompare(nodeName(b)));
  const sortedLandingIds = [...landingIds].sort((a, b) => landingTier(a) - landingTier(b) || nodeName(a).localeCompare(nodeName(b)));

  // Fixed 1:1 CSS-pixel SVG coordinate geometry (capped at max-width: 1040px in CSS so wide screens never magnify text)
  const width = 1040;
  const colEntryX = 20;
  const entryW = 216;
  const entryH = 64;
  const colPoolX = 356;
  const poolW = 328;
  const colLandingX = 804;
  const landingW = 216;
  const landingH = 64;
  const baseCorridorLeftX = colPoolX - 24; // 332, strictly left of middle column
  const baseCorridorRightX = colPoolX + poolW + 24; // 708, strictly right of middle column

  // Count total two-hop segments and distinct landing exits so each exit group gets a readable,
  // non-overlapping horizontal track above topStartY without crushing many exits into a fixed 44px strip.
  let totalTwoHopLanes = 0;
  const twoHopLandingIds = new Set<string>();
  for (const route of twoHopRoutes) {
    totalTwoHopLanes += 1;
    twoHopLandingIds.add(route.egressId);
    if (route.ipv4EgressId && route.ipv4EgressId !== route.egressId) {
      totalTwoHopLanes += 1;
      twoHopLandingIds.add(route.ipv4EgressId);
    }
  }
  const denseTwoHop = totalTwoHopLanes > TWO_HOP_INLINE_LABEL_LIMIT;
  const twoHopDestCount = twoHopLandingIds.size;
  const tracksCollapsed = denseTwoHop && twoHopDestCount > TWO_HOP_GROUP_INLINE_LABEL_LIMIT;
  const corridorSummaryY = 38;
  const laneStartY = denseTwoHop ? 62 : 42;
  const laneStepY = 17;
  const groupTrackStepY = twoHopDestCount <= 6 ? 26 : 14;
  const denseCorridorSpan = tracksCollapsed
    ? 36
    : Math.max(26, (twoHopDestCount - 1) * groupTrackStepY);
  const corridorBottomY =
    totalTwoHopLanes === 0
      ? 30
      : denseTwoHop
        ? laneStartY + denseCorridorSpan + 12
        : laneStartY + (totalTwoHopLanes - 1) * laneStepY + 12;
  const topStartY = totalTwoHopLanes === 0 ? 38 : denseTwoHop ? corridorBottomY + 14 : corridorBottomY + 16;
  const rowGap = 10;

  const entries: TopologyEntryNode[] = sortedEntryIds.map((id, index) => {
    const rt = runtimesById.get(id);
    const { config, custom } = effectiveEntryObservatory(id, inventory.entryRelayConfigs);
    const entryRoutes = routes.filter((r) => r.entryId === id);
    return {
      id,
      name: nodeName(id),
      x: colEntryX,
      y: topStartY + index * (entryH + rowGap),
      width: entryW,
      height: entryH,
      runtime: rt,
      suspended: isSuspensionActive(inventory.availability?.nodes[id], now),
      relayConfig: inventory.entryRelayConfigs?.[id],
      observatory: config,
      customObservatory: custom,
      routeCount: entryRoutes.length,
      pooledRouteCount: entryRoutes.filter((r) => routeTopologyKind(r) === "pooled").length,
      legacyThreeHopCount: entryRoutes.filter((r) => routeTopologyKind(r) === "legacy-three-hop").length,
      twoHopRouteCount: entryRoutes.filter((r) => routeTopologyKind(r) === "two-hop").length,
    };
  });

  const poolDefById = new Map(poolsAll.map((p) => [p.id, p]));
  const isPooledRouteAdmitted = (route: Route): boolean => {
    if (!route.relayPoolId) return false;
    const pool = poolDefById.get(route.relayPoolId);
    if (!pool) return false;
    if (route.activeRelayIds !== undefined) {
      const admittedSet = new Set(route.activeRelayIds);
      return pool.members.some((member) => admittedSet.has(member.nodeId));
    }
    return (
      (route.activeRelays ?? 0) > 0 &&
      pool.members.some((member) => !member.drained && !member.nodeSuspended && member.runtimeReady)
    );
  };

  const fullPoolAdmitted = new Map<string, Set<string>>();
  const fullPoolPending = new Map<string, number>();
  for (const route of inventory.routes) {
    const kind = routeTopologyKind(route);
    if (kind === "pooled" && route.relayPoolId) {
      if (isPooledRouteAdmitted(route)) {
        const set = fullPoolAdmitted.get(route.relayPoolId);
        if (set) set.add(route.id);
        else fullPoolAdmitted.set(route.relayPoolId, new Set([route.id]));
      }
    } else if (kind === "legacy-three-hop" && route.pendingLegacyCutover && route.pendingRelayPoolId) {
      fullPoolPending.set(route.pendingRelayPoolId, (fullPoolPending.get(route.pendingRelayPoolId) ?? 0) + 1);
    }
  }

  let middleCursorY = topStartY;
  const pools: TopologyPoolNode[] = visiblePools.map((pool) => {
    const headerH = 44;
    const memberH = 28;
    const memberGap = 6;
    const footerPad = 10;
    const bodyH = pool.members.length > 0 ? pool.members.length * memberH + (pool.members.length - 1) * memberGap : 26;
    const h = headerH + bodyH + footerPad;
    const y = middleCursorY;
    middleCursorY += h + 14;
    const members: TopologyMemberSlot[] = pool.members.map((member, idx) => ({
      poolId: pool.id,
      nodeId: member.nodeId,
      name: nodeName(member.nodeId),
      order: idx + 1,
      x: colPoolX + 12,
      y: y + headerH + idx * (memberH + memberGap),
      width: poolW - 24,
      height: memberH,
      member,
      runtime: runtimesById.get(member.nodeId),
    }));
    const revPending = (pool.revocation?.pendingEntries.length ?? 0) + (pool.revocation?.pendingLandings.length ?? 0);
    return {
      id: pool.id,
      name: pool.name,
      pool,
      x: colPoolX,
      y,
      width: poolW,
      height: h,
      members,
      activeMemberCount: pool.members.filter((m) => !m.drained && !m.nodeSuspended && m.runtimeReady).length,
      revocationPending: revPending,
      admittedRouteCount: fullPoolAdmitted.get(pool.id)?.size ?? 0,
      pendingCutoverCount: fullPoolPending.get(pool.id) ?? 0,
    };
  });

  // Group legacy single-relay 3-hop routes in the middle column beneath relay pools
  const legacyGroupMap = new Map<string, { relayNodeId: string; pendingPoolIds: Set<string>; routeIds: string[] }>();
  for (const route of legacyThreeHopRoutes) {
    const relayNodeId = route.relayId || `legacy-${route.id}`;
    const existing = legacyGroupMap.get(relayNodeId) ?? { relayNodeId, pendingPoolIds: new Set<string>(), routeIds: [] };
    if (route.pendingRelayPoolId) existing.pendingPoolIds.add(route.pendingRelayPoolId);
    existing.routeIds.push(route.id);
    legacyGroupMap.set(relayNodeId, existing);
  }
  const legacyRelays: TopologyLegacyRelayNode[] = [...legacyGroupMap.values()]
    .sort((a, b) => nodeName(a.relayNodeId).localeCompare(nodeName(b.relayNodeId)))
    .map((group) => {
      const h = 56;
      const y = middleCursorY;
      middleCursorY += h + 12;
      return {
        id: `legacy-relay:${group.relayNodeId}`,
        relayNodeId: group.relayNodeId,
        name: nodeName(group.relayNodeId),
        pendingPoolIds: [...group.pendingPoolIds].sort(),
        routeIds: group.routeIds,
        x: colPoolX,
        y,
        width: poolW,
        height: h,
        runtime: runtimesById.get(group.relayNodeId),
        suspended: isSuspensionActive(inventory.availability?.nodes[group.relayNodeId], now),
      };
    });

  const landings: TopologyLandingNode[] = sortedLandingIds.map((id, index) => {
    const rt = runtimesById.get(id);
    const incomingTwoHop = twoHopRoutes.filter((r) => r.egressId === id || r.ipv4EgressId === id).length;
    const incomingPooled = pooledRoutes.filter((r) => r.egressId === id).length;
    const incomingLegacyThreeHop = legacyThreeHopRoutes.filter((r) => r.egressId === id).length;
    return {
      id,
      name: nodeName(id),
      x: colLandingX,
      y: topStartY + index * (landingH + rowGap),
      width: landingW,
      height: landingH,
      runtime: rt,
      suspended: isSuspensionActive(inventory.availability?.nodes[id], now),
      incomingTwoHop,
      incomingPooled,
      incomingLegacyThreeHop,
    };
  });

  const entryById = new Map(entries.map((e) => [e.id, e]));
  const poolById = new Map(pools.map((p) => [p.id, p]));
  const legacyRelayByRelayId = new Map(legacyRelays.map((r) => [r.relayNodeId, r]));
  const landingById = new Map(landings.map((l) => [l.id, l]));

  // Build two-hop direct segmented corridor paths:
  // rise cleanly in left gutter -> strictly horizontal bridge across top corridor (above all middle cards) -> descend cleanly in right gutter.
  // Round-robin lane slots across distinct landings so expanding any single exit spreads its individual lines
  // evenly across the full corridor height while every edge still retains a unique corridorY.
  const rawTwoHopTargets: Array<{
    route: Route;
    entryNode: TopologyEntryNode;
    landingNode: TopologyLandingNode;
    isIpv4Split: boolean;
    port: number;
  }> = [];
  for (const route of twoHopRoutes) {
    const entryNode = entryById.get(route.entryId);
    if (!entryNode) continue;
    const targets: { landingId: string; isIpv4Split: boolean; port: number }[] = [
      { landingId: route.egressId, isIpv4Split: false, port: route.port },
    ];
    if (route.ipv4EgressId && route.ipv4EgressId !== route.egressId) {
      targets.push({ landingId: route.ipv4EgressId, isIpv4Split: true, port: route.ipv4Port ?? 0 });
    }
    for (const target of targets) {
      const landingNode = landingById.get(target.landingId);
      if (!landingNode) continue;
      rawTwoHopTargets.push({ route, entryNode, landingNode, isIpv4Split: target.isIpv4Split, port: target.port });
    }
  }

  const laneSlotByRawIndex = new Map<number, number>();
  if (denseTwoHop) {
    const indicesByLanding = new Map<string, number[]>();
    rawTwoHopTargets.forEach((item, idx) => {
      const bucket = indicesByLanding.get(item.landingNode.id);
      if (bucket) bucket.push(idx);
      else indicesByLanding.set(item.landingNode.id, [idx]);
    });
    const buckets = [...indicesByLanding.values()];
    let slot = 0;
    let round = 0;
    while (slot < rawTwoHopTargets.length) {
      for (const bucket of buckets) {
        if (round < bucket.length) {
          laneSlotByRawIndex.set(bucket[round], slot++);
        }
      }
      round++;
    }
  }

  const twoHopEdges: TopologyTwoHopEdge[] = [];
  rawTwoHopTargets.forEach((item, rawIndex) => {
    const { route, entryNode, landingNode, isIpv4Split, port } = item;
    const laneSlot = laneSlotByRawIndex.get(rawIndex) ?? rawIndex;
    const sx = entryNode.x + entryNode.width;
    const sy = entryNode.y + 14 + (laneSlot % 3) * 10;
    const tx = landingNode.x;
    const ty = landingNode.y + 14 + (laneSlot % 3) * 10;
    const edgeCorridorLeftX = denseTwoHop ? baseCorridorLeftX - (laneSlot % 5) * 4 : baseCorridorLeftX;
    const edgeCorridorRightX = denseTwoHop ? baseCorridorRightX + (laneSlot % 5) * 4 : baseCorridorRightX;
    const corridorY = denseTwoHop
      ? Math.round((laneStartY + (laneSlot / Math.max(1, rawTwoHopTargets.length - 1)) * denseCorridorSpan) * 10) / 10
      : laneStartY + laneSlot * laneStepY;
    const leftCtrlX = Math.round((sx + edgeCorridorLeftX) / 2);
    const rightCtrlX = Math.round((edgeCorridorRightX + tx) / 2);
    // 3-segment SVG path: left rise C -> strictly horizontal bridge L inside corridor -> right descent C
    const d = `M ${sx} ${sy} C ${leftCtrlX} ${sy}, ${leftCtrlX} ${corridorY}, ${edgeCorridorLeftX} ${corridorY} L ${edgeCorridorRightX} ${corridorY} C ${rightCtrlX} ${corridorY}, ${rightCtrlX} ${ty}, ${tx} ${ty}`;
    const labelOffset = ((laneSlot % 3) - 1) * 124;
    const labelX = Math.round((baseCorridorLeftX + baseCorridorRightX) / 2 + labelOffset);
    const labelY = corridorY;
    const lat = findTwoHopLatency(latencies, route, landingNode.id, port, latencyIndex);
    const latencyState = evaluateTwoHopLatencyState(lat, now, latencyFailed);
    const suspended =
      route.state === "temporarily-suspended" ||
      isSuspensionActive(inventory.availability?.nodes[route.entryId], now) ||
      isSuspensionActive(inventory.availability?.nodes[landingNode.id], now);
    const binding = route.landingGroup;
    const group = binding?.active ? landingGroups.get(landingNode.id) : undefined;
    const groupReadyIds = isIpv4Split ? binding?.ipv4ReadyIds : binding?.primaryReadyIds;
    const groupProbeDelays = group && route.enabled && route.state === "verified" && entryNode.runtime?.runtimeReady && !suspended
      ? landingGroupPathSamples(pathsByRoute.get(route.id), route, group)
        .filter((path) => path.alive && groupReadyIds?.includes(path.egressId) &&
          !isSuspensionActive(inventory.availability?.nodes[path.egressId], now) &&
          Number.isFinite(path.delayMs) && path.delayMs >= 0 && now - Date.parse(path.sampledAt) <= 60_000)
        .map((path) => path.delayMs)
      : undefined;
    twoHopEdges.push({
      id: `twohop:${route.id}:${landingNode.id}`,
      route,
      entryId: route.entryId,
      landingId: landingNode.id,
      isIpv4Split,
      desiredEnabled: route.enabled,
      entryReady: entryNode.runtime?.runtimeReady ?? false,
      landingReady: landingNode.runtime?.runtimeReady ?? false,
      suspended,
      latencyState,
      latencyMs: lat?.latencyMs,
      checkedAt: lat?.checkedAt,
      latency: lat,
      groupProbeDelays,
      latencyProbeKey: lat ? latencyKey(lat.entryId, lat.landingId, lat.port, lat.source, lat.address) : undefined,
      corridorY,
      corridorLeftX: edgeCorridorLeftX,
      corridorRightX: edgeCorridorRightX,
      d,
      labelX,
      labelY,
    });
  });

  const corridor: TopologyCorridorSummary = {
    dense: denseTwoHop,
    tracksCollapsed,
    summaryY: corridorSummaryY,
    totalCount: twoHopEdges.length,
    ...summarizeTwoHopEdges(twoHopEdges),
  };

  const twoHopGroups: TopologyTwoHopGroup[] = [];
  if (denseTwoHop) {
    const byLanding = new Map<string, TopologyTwoHopEdge[]>();
    for (const edge of twoHopEdges) {
      const bucket = byLanding.get(edge.landingId);
      if (bucket) bucket.push(edge);
      else byLanding.set(edge.landingId, [edge]);
    }
    const destinations = landings.filter((landing) => byLanding.has(landing.id));
    // Up to 6 exits: each gets a spacious 26px full-width centered track with readable "Exit · N 条" pill.
    // 7..12 exits: 14px track pitch with 2 alternating columns (28px same-column pill pitch, >=24px inter-column air).
    const singleColumnLabels = destinations.length <= 6;
    const groupColOffsets = singleColumnLabels ? [0] : [-94, 94];
    const maxNamePx = singleColumnLabels ? 148 : 92;
    const maxPillWidth = singleColumnLabels ? 224 : 164;
    for (const [index, landing] of destinations.entries()) {
      const edges = byLanding.get(landing.id)!;
      const y =
        destinations.length === 1
          ? Math.round((laneStartY + denseCorridorSpan / 2) * 10) / 10
          : Math.round((laneStartY + (denseCorridorSpan * index) / (destinations.length - 1)) * 10) / 10;
      const trackLeftX = baseCorridorLeftX;
      const trackRightX = destinations.length > 4 ? baseCorridorRightX + (index % 4) * 5 : baseCorridorRightX;
      const ty = landing.y + 18;
      const midX = (trackRightX + landing.x) / 2;
      const branches = [...new Set(edges.map((edge) => edge.entryId))].map((id) => {
        const entry = entryById.get(id)!;
        const sx = entry.x + entry.width;
        const sy = entry.y + 15;
        const cx = (sx + trackLeftX) / 2;
        return `M ${sx} ${sy} C ${cx} ${sy}, ${cx} ${y}, ${trackLeftX} ${y}`;
      });
      const shortName = truncateSvgText(nodeName(landing.id), maxNamePx, 10);
      const labelText = `${shortName} · ${edges.length} 条`;
      const pillWidth = Math.max(76, Math.min(maxPillWidth, Math.ceil(estimateSvgTextWidth(labelText, 10) + 22)));
      twoHopGroups.push({
        landingId: landing.id,
        edges,
        branches: branches.join(" "),
        corridorY: y,
        corridorLeftX: trackLeftX,
        corridorRightX: baseCorridorRightX,
        labelText,
        pillWidth,
        status: summarizeTwoHopEdges(edges),
        d: `M ${trackLeftX} ${y} H ${trackRightX} C ${midX} ${y}, ${midX} ${ty}, ${landing.x} ${ty}`,
        labelX: width / 2 + groupColOffsets[index % groupColOffsets.length],
        labelY: y,
      });
    }
  }

  // Keep complete legacy routes for detail, with one drawn branch per shared segment.
  const bezierPoint = (t: number, p0: number, p1: number, p2: number, p3: number) => {
    const u = 1 - t;
    return Math.round((u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3) * 10) / 10;
  };
  const legacyEdges: TopologyLegacyEdge[] = [];
  const legacyBranchMap = new Map<
    string,
    { branch: TopologyLegacyBranch; sx: number; sy: number; midX: number; tx: number; ty: number }
  >();
  for (const route of legacyThreeHopRoutes) {
    const entryNode = entryById.get(route.entryId);
    const relayKey = route.relayId || `legacy-${route.id}`;
    const legacyRelayNode = legacyRelayByRelayId.get(relayKey);
    const landingNode = landingById.get(route.egressId);
    if (!entryNode || !legacyRelayNode || !landingNode) continue;
    const suspended =
      route.state === "temporarily-suspended" ||
      isSuspensionActive(inventory.availability?.nodes[route.entryId], now) ||
      isSuspensionActive(inventory.availability?.nodes[relayKey], now) ||
      isSuspensionActive(inventory.availability?.nodes[route.egressId], now);
    const edge: TopologyLegacyEdge = {
      id: `legacy:${route.id}`,
      route,
      entryId: route.entryId,
      legacyRelayNodeId: legacyRelayNode.id,
      relayNodeId: relayKey,
      landingId: route.egressId,
      pendingRelayPoolId: route.pendingRelayPoolId,
      desiredEnabled: route.enabled,
      entryReady: entryNode.runtime?.runtimeReady ?? false,
      relayReady: legacyRelayNode.runtime?.runtimeReady ?? false,
      landingReady: landingNode.runtime?.runtimeReady ?? false,
      suspended,
    };
    legacyEdges.push(edge);
    const recordBranch = (side: TopologyLegacyBranch["side"], endpointId: string, sx: number, sy: number, tx: number, ty: number) => {
      const id = `${legacyRelayNode.id}:${side}:${endpointId}`;
      let entry = legacyBranchMap.get(id);
      if (!entry) {
        const midX = (sx + tx) / 2;
        const defaultT = side === "entry" ? 0.24 : 0.76;
        entry = {
          sx,
          sy,
          midX,
          tx,
          ty,
          branch: {
            id,
            relayId: legacyRelayNode.id,
            side,
            endpointId,
            edges: [],
            pendingCount: 0,
            d: `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`,
            labelX: bezierPoint(defaultT, sx, midX, midX, tx),
            labelY: bezierPoint(defaultT, sy, sy, ty, ty),
            labelHidden: false,
          },
        };
        legacyBranchMap.set(id, entry);
      }
      entry.branch.edges.push(edge);
      if (route.pendingLegacyCutover) entry.branch.pendingCount++;
    };
    const ry = legacyRelayNode.y + legacyRelayNode.height / 2;
    recordBranch("entry", entryNode.id, entryNode.x + entryNode.width, entryNode.y + entryNode.height - 14, legacyRelayNode.x, ry);
    recordBranch("landing", landingNode.id, legacyRelayNode.x + legacyRelayNode.width, ry, landingNode.x, landingNode.y + landingNode.height - 14);
  }

  // Place legacy branch pills along each Bézier curve with 2D collision avoidance (pill is 44x18; enforce 46x20 spacing).
  // Branches sharing an entry/landing toward adjacent legacy relays shift horizontally to opposite ends of the gutter;
  // in dense meshes where no slot is collision-free, hide the unselected pill so click targets never cover each other.
  const placedLegacyPills: Record<TopologyLegacyBranch["side"], Array<{ x: number; y: number }>> = {
    entry: [],
    landing: [],
  };
  const legacyBranches: TopologyLegacyBranch[] = [];
  for (const item of legacyBranchMap.values()) {
    const candidates = item.branch.side === "entry" ? [0.24, 0.78, 0.2, 0.82, 0.5] : [0.76, 0.22, 0.8, 0.18, 0.5];
    const placed = placedLegacyPills[item.branch.side];
    let matched = false;
    for (const t of candidates) {
      const cx = bezierPoint(t, item.sx, item.midX, item.midX, item.tx);
      const cy = bezierPoint(t, item.sy, item.sy, item.ty, item.ty);
      if (!placed.some((p) => Math.abs(p.x - cx) < 46 && Math.abs(p.y - cy) < 20)) {
        item.branch.labelX = cx;
        item.branch.labelY = cy;
        item.branch.labelHidden = false;
        placed.push({ x: cx, y: cy });
        matched = true;
        break;
      }
    }
    if (!matched) {
      item.branch.labelHidden = true;
    }
    legacyBranches.push(item.branch);
  }

  // Build Entry -> RelayPool trunk edges
  const entryPoolMap = new Map<string, Route[]>();
  const allFullPaths: FullPathStatus[] = [];
  for (const route of pooledRoutes) {
    if (!route.relayPoolId) continue;
    const key = `${route.entryId}::${route.relayPoolId}`;
    entryPoolMap.set(key, [...(entryPoolMap.get(key) ?? []), route]);
    const summary = summaryByRouteId.get(route.id);
    if (summary) allFullPaths.push(...summary.paths);
  }

  const entryPoolEdges: TopologyEntryPoolEdge[] = [];
  let epIdx = 0;
  for (const [key, epRoutes] of entryPoolMap) {
    const [entryId, poolId] = key.split("::");
    const entryNode = entryById.get(entryId);
    const poolNode = poolById.get(poolId);
    if (!entryNode || !poolNode) continue;
    const sx = entryNode.x + entryNode.width;
    const sy = entryNode.y + entryNode.height / 2 + ((epIdx % 3) - 1) * 7;
    const tx = poolNode.x;
    const ty = poolNode.y + 22 + ((epIdx % 3) - 1) * 6;
    const midX = Math.round((sx + tx) / 2);
    const d = `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`;
    const desiredEnabledCount = epRoutes.filter((r) => r.enabled).length;
    const admittedRelayCount = Math.max(0, ...epRoutes.map((r) => r.activeRelayIds?.length ?? r.activeRelays ?? 0));
    entryPoolEdges.push({
      id: `ep:${entryId}:${poolId}`,
      entryId,
      poolId,
      routes: epRoutes,
      desiredEnabledCount,
      admittedRelayCount,
      blocked: desiredEnabledCount > 0 && admittedRelayCount === 0,
      entryReady: entryNode.runtime?.runtimeReady ?? false,
      d,
      labelX: midX,
      labelY: Math.round((sy + ty) / 2) - 4,
    });
    epIdx++;
  }

  // Build Pool Member -> Fixed Landing full-path edges
  const poolLandingEdges: TopologyPoolLandingEdge[] = [];
  const memberOutgoingIndex = new Map<string, number>();
  for (const path of allFullPaths) {
    const poolNode = poolById.get(path.poolId);
    const landingNode = landingById.get(path.egressId);
    if (!poolNode || !landingNode) continue;
    const memberSlot = poolNode.members.find((m) => m.nodeId === path.relayNodeId);
    if (!memberSlot) continue;
    const outKey = `${path.poolId}:${path.relayNodeId}`;
    const idx = memberOutgoingIndex.get(outKey) ?? 0;
    memberOutgoingIndex.set(outKey, idx + 1);
    const sx = memberSlot.x + memberSlot.width;
    const sy = memberSlot.y + memberSlot.height / 2;
    const tx = landingNode.x;
    const ty = landingNode.y + landingNode.height / 2 + ((idx % 3) - 1) * 8;
    const midX = Math.round((sx + tx) / 2);
    const d = `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`;
    poolLandingEdges.push({
      id: path.id,
      path,
      d,
      labelX: midX,
      labelY: Math.round((sy + ty) / 2) - 4,
    });
  }

  const bottomEntry = entries.length ? entries[entries.length - 1].y + entryH : topStartY + 80;
  const bottomMiddle = middleCursorY > topStartY ? middleCursorY : topStartY + 80;
  const bottomLanding = landings.length ? landings[landings.length - 1].y + landingH : topStartY + 80;
  const height = Math.max(220, Math.max(bottomEntry, bottomMiddle, bottomLanding) + 24);

  return {
    width,
    height,
    corridorBottomY,
    columns: {
      entryX: colEntryX,
      poolX: colPoolX,
      landingX: colLandingX,
    },
    corridor,
    entries,
    pools,
    legacyRelays,
    landings,
    twoHopEdges,
    twoHopGroups,
    legacyEdges,
    legacyBranches,
    entryPoolEdges,
    poolLandingEdges,
    allFullPaths,
  };
}

export function isPathSelectedOrConnected(selection: TopologySelection, path: FullPathStatus): boolean {
  if (!selection) return true;
  switch (selection.kind) {
    case "entry":
      return path.entryId === selection.id;
    case "pool":
      return path.poolId === selection.id;
    case "member":
      return path.poolId === selection.poolId && path.relayNodeId === selection.nodeId;
    case "landing":
      return path.egressId === selection.id;
    case "path":
      return path.id === selection.id;
    case "two-hop":
    case "legacy-relay":
    case "legacy-route":
    case "legacy-branch":
      return false;
  }
}

export function isTwoHopSelectedOrConnected(selection: TopologySelection, edge: TopologyTwoHopEdge): boolean {
  if (!selection) return true;
  switch (selection.kind) {
    case "entry":
      return edge.entryId === selection.id;
    case "landing":
      return edge.landingId === selection.id;
    case "two-hop":
      return edge.id === selection.id;
    default:
      return false;
  }
}

export function isLegacyEdgeSelectedOrConnected(selection: TopologySelection, edge: TopologyLegacyEdge): boolean {
  if (!selection) return true;
  switch (selection.kind) {
    case "entry":
      return edge.entryId === selection.id;
    case "landing":
      return edge.landingId === selection.id;
    case "legacy-relay":
      return edge.legacyRelayNodeId === selection.id;
    case "legacy-route":
      return edge.id === selection.id;
    case "legacy-branch":
      return edge.legacyRelayNodeId === selection.relayId &&
        (selection.side === "entry" ? edge.entryId : edge.landingId) === selection.endpointId;
    case "pool":
      return !!edge.pendingRelayPoolId && edge.pendingRelayPoolId === selection.id;
    default:
      return false;
  }
}

export function isEntryPoolSelectedOrConnected(selection: TopologySelection, edge: TopologyEntryPoolEdge, allPaths: FullPathStatus[]): boolean {
  if (!selection) return true;
  switch (selection.kind) {
    case "entry":
      return edge.entryId === selection.id;
    case "pool":
      return edge.poolId === selection.id;
    case "member":
      return edge.poolId === selection.poolId;
    case "landing":
      return allPaths.some((p) => p.entryId === edge.entryId && p.poolId === edge.poolId && p.egressId === selection.id);
    case "path":
      return allPaths.some((p) => p.id === selection.id && p.entryId === edge.entryId && p.poolId === edge.poolId);
    case "two-hop":
    case "legacy-relay":
    case "legacy-route":
    case "legacy-branch":
      return false;
  }
}

export type RouteReadinessState =
  | "disabled"
  | "policy-disabled"
  | "temporarily-suspended"
  | "unverified"
  | "verified";

export function routeReadinessState(route: Route, suspended = false): RouteReadinessState {
  if (!route.enabled || route.state === "disabled") return "disabled";
  if (suspended || route.state === "temporarily-suspended") return "temporarily-suspended";
  if (route.state === "policy-disabled") return "policy-disabled";
  if (route.state !== "verified") return "unverified";
  return "verified";
}

export function usesLandingGroup(route: Route, landingId: string): boolean {
  const binding = route.landingGroup;
  return Boolean(binding?.active && [binding.primaryGroupId, binding.ipv4GroupId].includes(landingId));
}

export type DirectOverviewStatusCounts = {
  healthyCount: number;
  verifiedLandingGroupCount: number;
  slowCount: number;
  unhealthyCount: number;
  policyDisabledCount: number;
  suspendedCount: number;
  unverifiedCount: number;
  staleCount: number;
  noSampleCount: number;
  offlineCount: number;
  disabledCount: number;
};

export type RouteOverviewDirectGroup = {
  kind: "direct";
  id: string;
  landingId: string;
  landingName: string;
  edges: TopologyTwoHopEdge[];
  splitEdgeCount: number;
  entryCount: number;
  status: TwoHopStatusCounts;
  overviewStatus: DirectOverviewStatusCounts;
  minLatencyMs?: number;
  maxLatencyMs?: number;
  needsAttention: boolean;
  topologySelection: Exclude<TopologySelection, null>;
};

export type RouteOverviewPooledRouteItem = {
  route: Route;
  entryId: string;
  entryName: string;
  landingId: string;
  landingName: string;
  paths: FullPathStatus[];
  admittedPaths: FullPathStatus[];
  state:
    | "healthy"
    | "unhealthy"
    | "stale"
    | "no-sample"
    | "blocked"
    | "disabled"
    | "policy-disabled"
    | "temporarily-suspended"
    | "unverified";
  bestDelayMs?: number;
  admittedRelayNames: string[];
};

export type RouteOverviewPooledGroup = {
  kind: "pooled";
  id: string;
  poolId: string;
  poolName: string;
  poolNode: TopologyPoolNode;
  routes: RouteOverviewPooledRouteItem[];
  destinations: Array<{ landingId: string; name: string; count: number }>;
  entryCount: number;
  admittedRelayNames: string[];
  healthyRouteCount: number;
  unhealthyRouteCount: number;
  staleRouteCount: number;
  noSampleRouteCount: number;
  blockedRouteCount: number;
  disabledRouteCount: number;
  policyDisabledRouteCount: number;
  suspendedRouteCount: number;
  unverifiedRouteCount: number;
  minLatencyMs?: number;
  maxLatencyMs?: number;
  pendingCutoverCount: number;
  needsAttention: boolean;
  topologySelection: Exclude<TopologySelection, null>;
};

export type RouteOverviewLegacyDestination = {
  landingId: string;
  name: string;
  edges: TopologyLegacyEdge[];
};

export type RouteOverviewLegacyGroup = {
  kind: "legacy";
  id: string;
  legacyRelayId: string;
  relayNodeId: string;
  relayName: string;
  edges: TopologyLegacyEdge[];
  destinations: RouteOverviewLegacyDestination[];
  entryCount: number;
  activeRunningCount: number;
  notReadyCount: number;
  unverifiedCount: number;
  policyDisabledCount: number;
  suspendedCount: number;
  disabledCount: number;
  pendingCount: number;
  pendingPoolNames: string[];
  needsAttention: boolean;
  topologySelection: Exclude<TopologySelection, null>;
};

export type ConfiguredPoolStatusKind =
  | "active"
  | "pending-cutover"
  | "unbound"
  | "unavailable";

export type ConfiguredPoolMemberStatus =
  | "available"
  | "drained"
  | "suspended"
  | "not-ready";

export type RouteOverviewConfiguredPoolMember = {
  slot: TopologyMemberSlot;
  status: ConfiguredPoolMemberStatus;
  admittedByRoutes: boolean;
};

export type RouteOverviewConfiguredPool = {
  id: string;
  poolId: string;
  poolName: string;
  poolNode: TopologyPoolNode;
  statusKind: ConfiguredPoolStatusKind;
  totalMemberCount: number;
  availableMemberCount: number;
  drainedMemberCount: number;
  suspendedMemberCount: number;
  offlineMemberCount: number;
  members: RouteOverviewConfiguredPoolMember[];
  activeGroup?: RouteOverviewPooledGroup;
  switchedRouteCount: number;
  pendingCutoverEdges: TopologyLegacyEdge[];
  pendingDestinations: RouteOverviewLegacyDestination[];
  pendingCutoverCount: number;
  destinations: Array<{ landingId: string; name: string; count: number }>;
  admittedRelayNames: string[];
  minLatencyMs?: number;
  maxLatencyMs?: number;
  topologySelection: Exclude<TopologySelection, null>;
};

export type RouteOverviewGroup =
  | RouteOverviewDirectGroup
  | RouteOverviewPooledGroup
  | RouteOverviewLegacyGroup;

export type RouteOverviewModel = {
  groups: RouteOverviewGroup[];
  configuredPools: RouteOverviewConfiguredPool[];
  directGroupCount: number;
  pooledGroupCount: number;
  legacyGroupCount: number;
  totalRouteCount: number;
  splitPathCount: number;
  attentionGroupCount: number;
  unusedStandbyPoolCount: number;
};

export function buildRouteOverview(
  model: TopologyModel,
  names: Map<string, string>,
  inventory: Inventory,
): RouteOverviewModel {
  const nodeName = (id: string) => names.get(id) ?? id;
  const landingOrder = new Map(model.landings.map((l, idx) => [l.id, idx]));
  const entrySuspendedById = new Map(model.entries.map((e) => [e.id, e.suspended]));
  const landingSuspendedById = new Map(model.landings.map((l) => [l.id, l.suspended]));
  const relayPoolsById = new Map((inventory.relayPools ?? []).map((pool) => [pool.id, pool]));

  // 1. Two-hop direct groups aggregated strictly by fixed landing from model.twoHopEdges.
  //    Route readiness (disabled / suspended / policy-disabled / unverified) ALWAYS takes precedence
  //    over shared-peer probe RTT so quota-limited or unverified grants never appear healthy.
  const directByLanding = new Map<string, TopologyTwoHopEdge[]>();
  for (const edge of model.twoHopEdges) {
    const bucket = directByLanding.get(edge.landingId);
    if (bucket) bucket.push(edge);
    else directByLanding.set(edge.landingId, [edge]);
  }
  const directGroups: RouteOverviewDirectGroup[] = [...directByLanding.entries()]
    .map(([landingId, edges]) => {
      const status = summarizeTwoHopEdges(edges);
      const overviewStatus: DirectOverviewStatusCounts = {
        healthyCount: 0,
        verifiedLandingGroupCount: 0,
        slowCount: 0,
        unhealthyCount: 0,
        policyDisabledCount: 0,
        suspendedCount: 0,
        unverifiedCount: 0,
        staleCount: 0,
        noSampleCount: 0,
        offlineCount: 0,
        disabledCount: 0,
      };
      const samples: number[] = [];
      let splitEdgeCount = 0;
      for (const edge of edges) {
        if (edge.isIpv4Split) splitEdgeCount++;
        const readiness = routeReadinessState(edge.route, edge.suspended);
        if (readiness === "disabled") {
          overviewStatus.disabledCount++;
        } else if (readiness === "temporarily-suspended") {
          overviewStatus.suspendedCount++;
        } else if (readiness === "policy-disabled") {
          overviewStatus.policyDisabledCount++;
        } else if (readiness === "unverified") {
          if (edge.latencyState === "unavailable" || !edge.entryReady || !edge.landingReady) {
            overviewStatus.offlineCount++;
          } else {
            overviewStatus.unverifiedCount++;
          }
        } else if (usesLandingGroup(edge.route, edge.landingId)) {
          overviewStatus.verifiedLandingGroupCount++;
        } else if (edge.latencyState === "unavailable") {
          overviewStatus.offlineCount++;
        } else if (edge.latencyState === "ready" || edge.latencyState === "slow") {
          overviewStatus.healthyCount++;
          if (edge.latencyState === "slow") overviewStatus.slowCount++;
          if (typeof edge.latencyMs === "number") samples.push(Math.round(edge.latencyMs));
        } else if (edge.latencyState === "unreachable") {
          overviewStatus.unhealthyCount++;
        } else if (edge.latencyState === "stale") {
          overviewStatus.staleCount++;
        } else {
          overviewStatus.noSampleCount++;
        }
      }
      return {
        kind: "direct" as const,
        id: `direct:${landingId}`,
        landingId,
        landingName: nodeName(landingId),
        edges,
        splitEdgeCount,
        entryCount: new Set(edges.map((e) => e.entryId)).size,
        status,
        overviewStatus,
        minLatencyMs: samples.length > 0 ? Math.min(...samples) : undefined,
        maxLatencyMs: samples.length > 0 ? Math.max(...samples) : undefined,
        needsAttention:
          overviewStatus.unhealthyCount > 0 ||
          overviewStatus.policyDisabledCount > 0 ||
          overviewStatus.suspendedCount > 0 ||
          overviewStatus.unverifiedCount > 0 ||
          overviewStatus.staleCount > 0 ||
          overviewStatus.noSampleCount > 0 ||
          overviewStatus.offlineCount > 0 ||
          overviewStatus.disabledCount > 0 ||
          overviewStatus.slowCount > 0,
        topologySelection: { kind: "landing" as const, id: landingId },
      };
    })
    .sort((a, b) => b.edges.length - a.edges.length || a.landingName.localeCompare(b.landingName));

  // 2. Active pooled 3-hop groups (strictly pools that actually carry pooled routes;
  //    unused target pools waiting for legacy cutover are NOT listed as active routes).
  const pathsByRouteId = new Map<string, FullPathStatus[]>();
  for (const path of model.allFullPaths) {
    const bucket = pathsByRouteId.get(path.route.id);
    if (bucket) bucket.push(path);
    else pathsByRouteId.set(path.route.id, [path]);
  }
  const pooledRoutesByPool = new Map<string, Map<string, Route>>();
  for (const ep of model.entryPoolEdges) {
    let byId = pooledRoutesByPool.get(ep.poolId);
    if (!byId) {
      byId = new Map<string, Route>();
      pooledRoutesByPool.set(ep.poolId, byId);
    }
    for (const route of ep.routes) {
      byId.set(route.id, route);
    }
  }

  const pooledGroups: RouteOverviewPooledGroup[] = [];
  let unusedStandbyPoolCount = 0;
  for (const poolNode of model.pools) {
    const routesMap = pooledRoutesByPool.get(poolNode.id);
    const activeRoutes = routesMap ? [...routesMap.values()] : [];
    if (activeRoutes.length === 0) {
      if (poolNode.pendingCutoverCount === 0) unusedStandbyPoolCount++;
      continue;
    }

    const routeItems: RouteOverviewPooledRouteItem[] = [];
    const destCounts = new Map<string, number>();
    const admittedRelayIdSet = new Set<string>();
    let healthyRouteCount = 0;
    let unhealthyRouteCount = 0;
    let staleRouteCount = 0;
    let noSampleRouteCount = 0;
    let blockedRouteCount = 0;
    let disabledRouteCount = 0;
    let policyDisabledRouteCount = 0;
    let suspendedRouteCount = 0;
    let unverifiedRouteCount = 0;
    const samples: number[] = [];

    for (const route of activeRoutes) {
      destCounts.set(route.egressId, (destCounts.get(route.egressId) ?? 0) + 1);
      const paths = pathsByRouteId.get(route.id) ?? [];
      const admittedPaths = paths.filter((p) => p.admitted);
      const routeSuspended =
        !!entrySuspendedById.get(route.entryId) || !!landingSuspendedById.get(route.egressId);
      const readiness = routeReadinessState(route, routeSuspended);
      if (readiness === "verified" || readiness === "unverified") {
        for (const p of admittedPaths) admittedRelayIdSet.add(p.relayNodeId);
      }

      const healthyPaths = admittedPaths.filter((p) => p.telemetry.state === "healthy");
      const unhealthyPaths = admittedPaths.filter((p) => p.telemetry.state === "unhealthy");
      const stalePaths = admittedPaths.filter((p) => p.telemetry.state === "stale");
      let state: RouteOverviewPooledRouteItem["state"];
      let bestDelayMs: number | undefined;
      if (readiness === "disabled") {
        state = "disabled";
        disabledRouteCount++;
      } else if (readiness === "temporarily-suspended") {
        state = "temporarily-suspended";
        suspendedRouteCount++;
      } else if (readiness === "policy-disabled") {
        state = "policy-disabled";
        policyDisabledRouteCount++;
      } else if (admittedPaths.length === 0 &&
          !pooledRouteAwaitingAdmission(route, relayPoolsById.get(poolNode.id))) {
        state = "blocked";
        blockedRouteCount++;
      } else if (admittedPaths.length === 0 || readiness === "unverified") {
        state = "unverified";
        unverifiedRouteCount++;
      } else if (healthyPaths.length > 0) {
        state = "healthy";
        healthyRouteCount++;
        const delays = healthyPaths
          .map((p) => p.telemetry.delayMs)
          .filter((d): d is number => typeof d === "number");
        if (delays.length > 0) {
          bestDelayMs = Math.round(Math.min(...delays));
          samples.push(bestDelayMs);
        }
      } else if (unhealthyPaths.length > 0) {
        state = "unhealthy";
        unhealthyRouteCount++;
      } else if (stalePaths.length > 0) {
        state = "stale";
        staleRouteCount++;
      } else {
        state = "no-sample";
        noSampleRouteCount++;
      }
      routeItems.push({
        route,
        entryId: route.entryId,
        entryName: nodeName(route.entryId),
        landingId: route.egressId,
        landingName: nodeName(route.egressId),
        paths,
        admittedPaths,
        state,
        bestDelayMs,
        admittedRelayNames: admittedPaths.map((p) => nodeName(p.relayNodeId)),
      });
    }

    const destinations = [...destCounts.entries()]
      .map(([landingId, count]) => ({ landingId, name: nodeName(landingId), count }))
      .sort(
        (a, b) =>
          b.count - a.count ||
          (landingOrder.get(a.landingId) ?? 999) - (landingOrder.get(b.landingId) ?? 999) ||
          a.name.localeCompare(b.name),
      );
    // Ordered union of relays actually admitted for at least one route in this pool (never raw member runtimeReady)
    const admittedRelayNames = poolNode.members
      .filter((m) => admittedRelayIdSet.has(m.nodeId))
      .map((m) => m.name);

    pooledGroups.push({
      kind: "pooled",
      id: `pool:${poolNode.id}`,
      poolId: poolNode.id,
      poolName: poolNode.name,
      poolNode,
      routes: routeItems,
      destinations,
      entryCount: new Set(activeRoutes.map((r) => r.entryId)).size,
      admittedRelayNames,
      healthyRouteCount,
      unhealthyRouteCount,
      staleRouteCount,
      noSampleRouteCount,
      blockedRouteCount,
      disabledRouteCount,
      policyDisabledRouteCount,
      suspendedRouteCount,
      unverifiedRouteCount,
      minLatencyMs: samples.length > 0 ? Math.min(...samples) : undefined,
      maxLatencyMs: samples.length > 0 ? Math.max(...samples) : undefined,
      pendingCutoverCount: poolNode.pendingCutoverCount,
      needsAttention:
        blockedRouteCount > 0 ||
        unhealthyRouteCount > 0 ||
        policyDisabledRouteCount > 0 ||
        suspendedRouteCount > 0 ||
        unverifiedRouteCount > 0 ||
        staleRouteCount > 0 ||
        noSampleRouteCount > 0 ||
        disabledRouteCount > 0 ||
        poolNode.revocationPending > 0,
      topologySelection: { kind: "pool", id: poolNode.id },
    });
  }
  pooledGroups.sort((a, b) => b.routes.length - a.routes.length || a.poolName.localeCompare(b.poolName));

  // 3. Legacy single-relay 3-hop groups aggregated by actual legacy relay node with per-landing counts
  const legacyByRelay = new Map<string, TopologyLegacyEdge[]>();
  for (const edge of model.legacyEdges) {
    const bucket = legacyByRelay.get(edge.legacyRelayNodeId);
    if (bucket) bucket.push(edge);
    else legacyByRelay.set(edge.legacyRelayNodeId, [edge]);
  }
  const legacyGroups: RouteOverviewLegacyGroup[] = [];
  for (const relay of model.legacyRelays) {
    const edges = legacyByRelay.get(relay.id) ?? [];
    if (edges.length === 0) continue;
    const byLanding = new Map<string, TopologyLegacyEdge[]>();
    let pendingCount = 0;
    let activeRunningCount = 0;
    let notReadyCount = 0;
    let unverifiedCount = 0;
    let policyDisabledCount = 0;
    let suspendedCount = 0;
    let disabledCount = 0;
    for (const edge of edges) {
      const bucket = byLanding.get(edge.landingId);
      if (bucket) bucket.push(edge);
      else byLanding.set(edge.landingId, [edge]);
      if (edge.route.pendingLegacyCutover) pendingCount++;
      const readiness = routeReadinessState(edge.route, edge.suspended);
      if (readiness === "disabled") {
        disabledCount++;
      } else if (readiness === "temporarily-suspended") {
        suspendedCount++;
      } else if (readiness === "policy-disabled") {
        policyDisabledCount++;
      } else if (!edge.entryReady || !edge.relayReady || !edge.landingReady) {
        notReadyCount++;
      } else if (readiness === "unverified") {
        unverifiedCount++;
      } else {
        activeRunningCount++;
      }
    }
    const destinations: RouteOverviewLegacyDestination[] = [...byLanding.entries()]
      .map(([landingId, destEdges]) => ({ landingId, name: nodeName(landingId), edges: destEdges }))
      .sort(
        (a, b) =>
          b.edges.length - a.edges.length ||
          (landingOrder.get(a.landingId) ?? 999) - (landingOrder.get(b.landingId) ?? 999) ||
          a.name.localeCompare(b.name),
      );
    const pendingPoolNames = relay.pendingPoolIds.map(
      (id) => inventory.relayPools?.find((p) => p.id === id)?.name ?? id,
    );
    legacyGroups.push({
      kind: "legacy",
      id: `legacy:${relay.id}`,
      legacyRelayId: relay.id,
      relayNodeId: relay.relayNodeId,
      relayName: relay.name,
      edges,
      destinations,
      entryCount: new Set(edges.map((e) => e.entryId)).size,
      activeRunningCount,
      notReadyCount,
      unverifiedCount,
      policyDisabledCount,
      suspendedCount,
      disabledCount,
      pendingCount,
      pendingPoolNames,
      needsAttention:
        policyDisabledCount > 0 ||
        suspendedCount > 0 ||
        unverifiedCount > 0 ||
        notReadyCount > 0 ||
        disabledCount > 0 ||
        pendingCount > 0,
      topologySelection: { kind: "legacy-relay", id: relay.id },
    });
  }
  legacyGroups.sort((a, b) => b.edges.length - a.edges.length || a.relayName.localeCompare(b.relayName));

  const pooledGroupByPoolId = new Map(pooledGroups.map((g) => [g.poolId, g]));
  const pendingEdgesByPoolId = new Map<string, TopologyLegacyEdge[]>();
  for (const edge of model.legacyEdges) {
    if (!edge.pendingRelayPoolId) continue;
    const bucket = pendingEdgesByPoolId.get(edge.pendingRelayPoolId);
    if (bucket) bucket.push(edge);
    else pendingEdgesByPoolId.set(edge.pendingRelayPoolId, [edge]);
  }

  const configuredPools: RouteOverviewConfiguredPool[] = model.pools.map((poolNode) => {
    const activeGroup = pooledGroupByPoolId.get(poolNode.id);
    const switchedRouteCount = activeGroup?.routes.length ?? 0;
    const pendingCutoverEdges = pendingEdgesByPoolId.get(poolNode.id) ?? [];
    const pendingCutoverCount = pendingCutoverEdges.length;

    const pendingByLanding = new Map<string, TopologyLegacyEdge[]>();
    for (const edge of pendingCutoverEdges) {
      const bucket = pendingByLanding.get(edge.landingId);
      if (bucket) bucket.push(edge);
      else pendingByLanding.set(edge.landingId, [edge]);
    }
    const pendingDestinations: RouteOverviewLegacyDestination[] = [...pendingByLanding.entries()]
      .map(([landingId, destEdges]) => ({ landingId, name: nodeName(landingId), edges: destEdges }))
      .sort(
        (a, b) =>
          b.edges.length - a.edges.length ||
          (landingOrder.get(a.landingId) ?? 999) - (landingOrder.get(b.landingId) ?? 999) ||
          a.name.localeCompare(b.name),
      );

    const admittedIdSet = new Set<string>();
    if (activeGroup) {
      for (const routeItem of activeGroup.routes) {
        for (const p of routeItem.admittedPaths) {
          admittedIdSet.add(p.relayNodeId);
        }
      }
    }

    let drainedMemberCount = 0;
    let suspendedMemberCount = 0;
    let offlineMemberCount = 0;
    const members: RouteOverviewConfiguredPoolMember[] = poolNode.members.map((slot) => {
      let status: ConfiguredPoolMemberStatus;
      if (slot.member.drained) {
        status = "drained";
        drainedMemberCount++;
      } else if (slot.member.nodeSuspended) {
        status = "suspended";
        suspendedMemberCount++;
      } else if (!slot.member.runtimeReady) {
        status = "not-ready";
        offlineMemberCount++;
      } else {
        status = "available";
      }
      return {
        slot,
        status,
        admittedByRoutes: admittedIdSet.has(slot.nodeId),
      };
    });

    const totalMemberCount = poolNode.members.length;
    const availableMemberCount = poolNode.activeMemberCount;

    let statusKind: ConfiguredPoolStatusKind;
    if (switchedRouteCount > 0 && activeGroup) {
      const inactiveBoundCount =
        activeGroup.disabledRouteCount +
        activeGroup.policyDisabledRouteCount +
        activeGroup.suspendedRouteCount;
      const enabledBoundCount = switchedRouteCount - inactiveBoundCount;
      // Probe-only failures (unhealthyRouteCount without blockedRouteCount) must NOT be classified as
      // business-unavailable; only genuine zero-candidate blocking across all enabled bound routes is "unavailable".
      if (enabledBoundCount > 0 && activeGroup.blockedRouteCount === enabledBoundCount) {
        statusKind = "unavailable";
      } else {
        statusKind = "active";
      }
    } else if (pendingCutoverCount > 0) {
      statusKind = availableMemberCount === 0 ? "unavailable" : "pending-cutover";
    } else {
      statusKind = "unbound";
    }

    return {
      id: `pool:${poolNode.id}`,
      poolId: poolNode.id,
      poolName: poolNode.name,
      poolNode,
      statusKind,
      totalMemberCount,
      availableMemberCount,
      drainedMemberCount,
      suspendedMemberCount,
      offlineMemberCount,
      members,
      activeGroup,
      switchedRouteCount,
      pendingCutoverEdges,
      pendingDestinations,
      pendingCutoverCount,
      destinations: activeGroup?.destinations ?? [],
      admittedRelayNames: activeGroup?.admittedRelayNames ?? [],
      minLatencyMs: activeGroup?.minLatencyMs,
      maxLatencyMs: activeGroup?.maxLatencyMs,
      topologySelection: { kind: "pool", id: poolNode.id },
    };
  });

  const poolRank: Record<ConfiguredPoolStatusKind, number> = {
    unavailable: 0,
    active: 1,
    "pending-cutover": 2,
    unbound: 3,
  };
  configuredPools.sort(
    (a, b) =>
      poolRank[a.statusKind] - poolRank[b.statusKind] ||
      b.switchedRouteCount - a.switchedRouteCount ||
      b.pendingCutoverCount - a.pendingCutoverCount ||
      a.poolName.localeCompare(b.poolName),
  );

  const groups: RouteOverviewGroup[] = [...directGroups, ...pooledGroups, ...legacyGroups];
  // Deduplicate totalRouteCount by route.id so cross-exit IPv4 split grants are counted once.
  const uniqueRouteIds = new Set<string>();
  let splitPathCount = 0;
  for (const g of directGroups) {
    splitPathCount += g.splitEdgeCount;
    for (const e of g.edges) uniqueRouteIds.add(e.route.id);
  }
  for (const g of pooledGroups) {
    for (const r of g.routes) uniqueRouteIds.add(r.route.id);
  }
  for (const g of legacyGroups) {
    for (const e of g.edges) uniqueRouteIds.add(e.route.id);
  }

  return {
    groups,
    configuredPools,
    directGroupCount: directGroups.length,
    pooledGroupCount: pooledGroups.length,
    legacyGroupCount: legacyGroups.length,
    totalRouteCount: uniqueRouteIds.size,
    splitPathCount,
    attentionGroupCount: groups.filter((g) => g.needsAttention).length,
    unusedStandbyPoolCount,
  };
}

// ---------------------------------------------------------------------------
// Horizontal Corridor Flow Topology Layout (#250 B-Design, 100% Inventory-Driven)
// ---------------------------------------------------------------------------

export type CorridorKind = "pool" | "fixed-relay" | "direct";
export type CorridorPathTone = "direct" | "relay" | "pooled" | "warning" | "blocked" | "muted";

export type CorridorDualRoleHost = {
  hostKey: string;
  entryId: string;
  landingId: string;
  name: string;
};

export type CorridorEntryGroupBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  tone: "direct" | "relay" | "pooled";
};

export type CorridorEntryCard = {
  key: string;
  entryId: string;
  hostId: string;
  isHostRef?: boolean;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  ready: boolean;
  suspended: boolean;
  sublabel: string;
  rightLabel?: string;
  hideNative: boolean;
  tone: CorridorPathTone;
  dualLandingId?: string;
  routeIds: string[];
};

export type CorridorHubMemberRow = {
  poolId: string;
  nodeId: string;
  hostId: string;
  name: string;
  order: number;
  x: number;
  y: number;
  width: number;
  height: number;
  statusLabel: string;
  tone: "good" | "warning" | "bad" | "muted";
};

export type CorridorHubCard = {
  kind: "pool" | "fixed-relay";
  id: string;
  hostId?: string;
  runtimeId?: string;
  pool?: RelayPoolView;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  badgeText: string;
  statusText: string;
  statusTone: "good" | "warning" | "bad" | "muted";
  subtitle: string;
  transitCount: number;
  blocked: boolean;
  observatoryText?: string;
  pendingCutoverNote?: {
    title: string;
    detail: string;
  };
  members: CorridorHubMemberRow[];
  routeIds: string[];
};

export const CORRIDOR_LANDING_MEMBER_ROW_HEIGHT = 24;

export type CorridorExitCard = {
  key: string;
  landingId: string;
  landingMembers?: { nodeId: string; ready: boolean }[];
  hostId: string;
  isHostRef?: boolean;
  name: string;
  sameHostDirectOut: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  badgeText: string;
  secondaryBadge?: string;
  secondaryBadgeTone?: "direct" | "relay" | "pooled" | "dual" | "warning" | "blocked" | "muted";
  subtitle: string;
  latencyText?: string;
  metaText: string;
  ready: boolean;
  suspended: boolean;
  blocked: boolean;
  tone: CorridorPathTone;
  dualEntryId?: string;
  routeIds: string[];
};

export const ROUTE_TRAFFIC_STALE_MS = 35_000;
export const ROUTE_TRAFFIC_MAX_GAP_MS = 35_000;
const ROUTE_TRAFFIC_FUTURE_TOLERANCE_MS = 15_000;

export type RouteTrafficRateState = "active" | "idle" | "waiting" | "stale" | "unavailable";

export type RouteLiveTraffic = {
  state: RouteTrafficRateState;
  uploadBytesPerSec: number;
  downloadBytesPerSec: number;
  sampledAt?: string;
  windowMs?: number;
};

type ParsedRouteTrafficSample = {
  startedAt: string;
  sampledAt: string;
  sampledAtMs: number;
  revision: string;
  uploadBytes: bigint;
  downloadBytes: bigint;
};

type RouteTrafficMeasurement = {
  uploadBytesPerSec: number;
  downloadBytesPerSec: number;
  windowMs: number;
  sampledAt: string;
  sampledAtMs: number;
};

export type RouteTrafficTrackerEntry = {
  latest: ParsedRouteTrafficSample;
  measurement?: RouteTrafficMeasurement;
};

export type RouteTrafficTrackerState = ReadonlyMap<string, RouteTrafficTrackerEntry>;

export function createEmptyRouteTrafficTracker(): RouteTrafficTrackerState {
  return new Map();
}

function parseDecimalBigInt(raw: string | undefined): bigint | null {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

function parseRouteTrafficSample(
  sample: RouteTrafficSample | undefined,
  nowMs: number,
): ParsedRouteTrafficSample | null {
  if (!sample || typeof sample.startedAt !== "string" || typeof sample.sampledAt !== "string") return null;
  const startedAtMs = Date.parse(sample.startedAt);
  const sampledAtMs = Date.parse(sample.sampledAt);
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(sampledAtMs)) return null;
  if (sampledAtMs < startedAtMs) return null;
  if (sampledAtMs > nowMs + ROUTE_TRAFFIC_FUTURE_TOLERANCE_MS) return null;
  const uploadBytes = parseDecimalBigInt(sample.uploadBytes);
  const downloadBytes = parseDecimalBigInt(sample.downloadBytes);
  if (uploadBytes === null || downloadBytes === null || uploadBytes < 0n || downloadBytes < 0n) return null;
  return {
    startedAt: sample.startedAt,
    sampledAt: sample.sampledAt,
    sampledAtMs,
    revision: sample.revision ?? "",
    uploadBytes,
    downloadBytes,
  };
}

export function advanceRouteTrafficTracker(
  prev: RouteTrafficTrackerState,
  routes: readonly Route[],
  nowMs: number,
): RouteTrafficTrackerState {
  const next = new Map<string, RouteTrafficTrackerEntry>();
  let changed = false;

  for (const route of routes) {
    const parsed = parseRouteTrafficSample(route.trafficSample, nowMs);
    const existing = prev.get(route.id);
    if (!parsed) {
      if (existing) changed = true;
      continue;
    }
    if (!existing) {
      next.set(route.id, { latest: parsed });
      changed = true;
      continue;
    }
    const sameGeneration =
      existing.latest.startedAt === parsed.startedAt && existing.latest.revision === parsed.revision;
    if (!sameGeneration) {
      next.set(route.id, { latest: parsed });
      changed = true;
      continue;
    }
    if (parsed.sampledAtMs < existing.latest.sampledAtMs) {
      // Ignore out-of-order older sample without erasing newer measurement.
      next.set(route.id, existing);
      continue;
    }
    if (parsed.sampledAtMs === existing.latest.sampledAtMs) {
      if (
        parsed.uploadBytes === existing.latest.uploadBytes &&
        parsed.downloadBytes === existing.latest.downloadBytes
      ) {
        // Exact duplicate sample preserves prior measurement until expiry.
        next.set(route.id, existing);
      } else {
        // Conflicting counters at same timestamp: re-baseline cleanly.
        next.set(route.id, { latest: parsed });
        changed = true;
      }
      continue;
    }
    const dtMs = parsed.sampledAtMs - existing.latest.sampledAtMs;
    if (
      dtMs > ROUTE_TRAFFIC_MAX_GAP_MS ||
      parsed.uploadBytes < existing.latest.uploadBytes ||
      parsed.downloadBytes < existing.latest.downloadBytes
    ) {
      // Sampling gap or counter rollback: establish a fresh baseline.
      next.set(route.id, { latest: parsed });
      changed = true;
      continue;
    }
    const upDelta = Number(parsed.uploadBytes - existing.latest.uploadBytes);
    const downDelta = Number(parsed.downloadBytes - existing.latest.downloadBytes);
    if (!Number.isFinite(upDelta) || !Number.isFinite(downDelta) || upDelta < 0 || downDelta < 0) {
      next.set(route.id, { latest: parsed });
      changed = true;
      continue;
    }
    const dtSec = dtMs / 1000;
    next.set(route.id, {
      latest: parsed,
      measurement: {
        uploadBytesPerSec: upDelta / dtSec,
        downloadBytesPerSec: downDelta / dtSec,
        windowMs: dtMs,
        sampledAt: parsed.sampledAt,
        sampledAtMs: parsed.sampledAtMs,
      },
    });
    changed = true;
  }

  if (!changed && next.size === prev.size) {
    return prev;
  }
  return next;
}

export function resolveRouteTraffic(
  tracker: RouteTrafficTrackerState,
  routeId: string,
  nowMs: number,
): RouteLiveTraffic {
  const entry = tracker.get(routeId);
  if (!entry) {
    return { state: "unavailable", uploadBytesPerSec: 0, downloadBytesPerSec: 0 };
  }
  if (
    entry.latest.sampledAtMs > nowMs + ROUTE_TRAFFIC_FUTURE_TOLERANCE_MS ||
    nowMs - entry.latest.sampledAtMs > ROUTE_TRAFFIC_STALE_MS
  ) {
    return {
      state: "stale",
      uploadBytesPerSec: 0,
      downloadBytesPerSec: 0,
      sampledAt: entry.latest.sampledAt,
    };
  }
  if (!entry.measurement) {
    return {
      state: "waiting",
      uploadBytesPerSec: 0,
      downloadBytesPerSec: 0,
      sampledAt: entry.latest.sampledAt,
    };
  }
  if (nowMs - entry.measurement.sampledAtMs > ROUTE_TRAFFIC_STALE_MS) {
    return {
      state: "stale",
      uploadBytesPerSec: 0,
      downloadBytesPerSec: 0,
      sampledAt: entry.measurement.sampledAt,
    };
  }
  const { uploadBytesPerSec, downloadBytesPerSec, sampledAt, windowMs } = entry.measurement;
  if (uploadBytesPerSec > 0 || downloadBytesPerSec > 0) {
    return { state: "active", uploadBytesPerSec, downloadBytesPerSec, sampledAt, windowMs };
  }
  return { state: "idle", uploadBytesPerSec: 0, downloadBytesPerSec: 0, sampledAt, windowMs };
}

export function resolveAllRouteTraffic(
  tracker: RouteTrafficTrackerState,
  routes: readonly Route[],
  nowMs: number,
): Map<string, RouteLiveTraffic> {
  const result = new Map<string, RouteLiveTraffic>();
  for (const route of routes) {
    result.set(route.id, resolveRouteTraffic(tracker, route.id, nowMs));
  }
  return result;
}

export function formatTrafficRate(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "0 B/s";
  if (bytesPerSec < 1024) {
    return `${bytesPerSec < 10 ? bytesPerSec.toFixed(1).replace(/\.0$/, "") : Math.round(bytesPerSec)} B/s`;
  }
  const kib = bytesPerSec / 1024;
  if (kib < 1024) {
    return `${kib < 10 ? kib.toFixed(1) : Math.round(kib)} KB/s`;
  }
  const mib = kib / 1024;
  if (mib < 1024) {
    return `${mib < 10 ? mib.toFixed(2) : mib < 100 ? mib.toFixed(1) : Math.round(mib)} MB/s`;
  }
  const gib = mib / 1024;
  return `${gib.toFixed(2)} GB/s`;
}

export type CorridorPathTrafficState =
  | "active"
  | "idle"
  | "waiting"
  | "stale"
  | "unattributable"
  | "unavailable";

export type CorridorPathTraffic = {
  state: CorridorPathTrafficState;
  uploadBytesPerSec: number;
  downloadBytesPerSec: number;
  sampledAt?: string;
  windowMs?: number;
  attributableRouteCount: number;
  unattributableRouteCount: number;
};

export type CorridorTopologyTrafficSummary = {
  state: CorridorPathTrafficState;
  activePathCount: number;
  uploadBytesPerSec: number;
  downloadBytesPerSec: number;
  sampledAt?: string;
  unattributableRouteCount: number;
};

export type CorridorPathEdge = {
  id: string;
  d: string;
  kind: "direct" | "relay" | "pooled";
  segment?: "branch" | "trunk";
  tone: CorridorPathTone;
  dashed: boolean;
  flowEligible: boolean;
  partial?: boolean;
  traffic: CorridorPathTraffic;
  arrowEnd: boolean;
  entryIds: string[];
  hubId?: string;
  memberNodeIds?: string[];
  landingIds: string[];
  routeIds: string[];
  dualHostMatched: boolean;
  badge?: {
    x: number;
    y: number;
    text: string;
    tone: CorridorPathTone;
  };
};

export type CorridorBlock = {
  id: string;
  kind: CorridorKind;
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  subtitle: string;
  headerBadge?: {
    text: string;
    tone: CorridorPathTone;
  };
  entryGroup?: CorridorEntryGroupBox;
  entries: CorridorEntryCard[];
  hub?: CorridorHubCard;
  directBadge?: { x: number; y: number; width?: number; text: string; tone: CorridorPathTone; partial?: boolean };
  exits: CorridorExitCard[];
  paths: CorridorPathEdge[];
};

export type CorridorDockEntry = {
  id: string;
  name: string;
  ready: boolean;
  suspended: boolean;
  dualLandingId?: string;
};

export type CorridorDockLanding = {
  id: string;
  name: string;
  ready: boolean;
  suspended: boolean;
  poolCapable: boolean;
  dualEntryId?: string;
};

export type CorridorIdleHost = {
  hostId: string;
  primaryKind: "entry" | "landing";
  primaryId: string;
  entryId?: string;
  landingId?: string;
  name: string;
  ready: boolean;
  suspended: boolean;
  statusLabel: string;
  statusTone: "good" | "warning" | "muted";
  poolCapable: boolean;
};

export type CorridorTopologySummary = {
  uniqueHostCount: number;
  activeHostCount: number;
  idleHostCount: number;
  runtimeRoleCount: number;
  entryRoleCount: number;
  landingRoleCount: number;
  dualRoleHosts: CorridorDualRoleHost[];
  totalRouteCount: number;
  directRouteCount: number;
  fixedRelayRouteCount: number;
  pooledRouteCount: number;
  activePoolCount: number;
  blockedPooledRouteCount: number;
  activeEntryCount: number;
  nativeOnlyEntryCount: number;
  activeLandingCount: number;
  standbyLandingCount: number;
  traffic: CorridorTopologyTrafficSummary;
};

export type CorridorTopologyLayout = {
  width: number;
  height: number;
  summary: CorridorTopologySummary;
  corridors: CorridorBlock[];
  idleHosts: CorridorIdleHost[];
  nativeOnlyEntries: CorridorDockEntry[];
  standbyLandings: CorridorDockLanding[];
  topologyModel: TopologyModel;
};

function corridorCubic(x1: number, y1: number, x2: number, y2: number, tension = 0.48): string {
  const dx = (x2 - x1) * tension;
  return `M ${x1} ${y1} C ${(x1 + dx).toFixed(1)} ${y1}, ${(x2 - dx).toFixed(1)} ${y2}, ${x2} ${y2}`;
}

function formatCorridorMs(ms: number): string {
  if (ms > 0 && ms < 0.1) return "<0.1ms";
  if (ms > 0 && ms < 10) return `${ms.toFixed(1)}ms`;
  return `${Math.round(ms)}ms`;
}

function formatCorridorMsRange(values: readonly number[]): string {
  const min = Math.min(...values);
  const max = Math.max(...values);
  return Math.abs(max - min) < 0.05 ? formatCorridorMs(min) : `${formatCorridorMs(min)}–${formatCorridorMs(max)}`;
}

function formatCorridorLatencyRange(edges: readonly TopologyTwoHopEdge[]): string {
  const groupDelays = edges.flatMap((edge) => edge.groupProbeDelays ?? []);
  if (groupDelays.length) return `端到端 ${formatCorridorMsRange(groupDelays)}`;
  const vals = edges
    .map((e) => e.latencyMs)
    .filter((v): v is number => v !== undefined && Number.isFinite(v));
  const anyStale = edges.some((e) => e.latencyState === "stale");
  const anyUnreachable = edges.some((e) => e.latencyState === "unreachable");
  if (vals.length > 0) {
    const range = formatCorridorMsRange(vals);
    return anyStale ? `上次参考 ${range}（样本已过期）` : `参考延迟 ${range}`;
  }
  if (anyUnreachable) return "参考探测不可达";
  if (anyStale) return "参考延迟样本已过期";
  return "尚无延迟采样";
}

function isDirectEdgeFlowEligible(edge: TopologyTwoHopEdge): boolean {
  return (
    routeReadinessState(edge.route, edge.suspended) === "verified" &&
    edge.entryReady &&
    edge.landingReady &&
    edge.latencyState !== "unavailable"
  );
}

function isLegacyEdgeFlowEligible(edge: TopologyLegacyEdge): boolean {
  return (
    routeReadinessState(edge.route, edge.suspended) === "verified" &&
    edge.entryReady &&
    edge.relayReady &&
    edge.landingReady
  );
}

function isPooledRouteFlowEligible(
  summary: PooledRouteSummary,
  runtimesById: Map<string, Runtime>,
  isSuspended: (id: string) => boolean,
): boolean {
  const entrySuspended = isSuspended(summary.route.entryId);
  const egressSuspended = isSuspended(summary.route.egressId);
  const entryReady = Boolean(runtimesById.get(summary.route.entryId)?.runtimeReady) && !entrySuspended;
  const egressReady = Boolean(runtimesById.get(summary.route.egressId)?.runtimeReady) && !egressSuspended;
  return (
    routeReadinessState(summary.route, entrySuspended || egressSuspended) === "verified" &&
    !summary.blockedByEmptyPool &&
    summary.admittedCount > 0 &&
    entryReady &&
    egressReady &&
    summary.paths.some((p) => p.admitted && p.relayRuntimeReady && !p.memberDrained && !p.nodeSuspended)
  );
}

function admittedMemberIdsForSummaries(summaries: readonly PooledRouteSummary[]): string[] {
  const ids = new Set<string>();
  for (const s of summaries) {
    for (const p of s.paths) {
      if (p.admitted) ids.add(p.relayNodeId);
    }
  }
  return [...ids];
}

function aggregateCorridorPathTraffic(
  eligibleRoutes: readonly Route[],
  routeTrafficById: ReadonlyMap<string, RouteLiveTraffic>,
  options: { rejectIpv4Split: boolean },
): CorridorPathTraffic {
  const uniqueRoutes = new Map<string, Route>();
  for (const route of eligibleRoutes) {
    if (!uniqueRoutes.has(route.id)) uniqueRoutes.set(route.id, route);
  }
  if (uniqueRoutes.size === 0) {
    return {
      state: "unavailable",
      uploadBytesPerSec: 0,
      downloadBytesPerSec: 0,
      attributableRouteCount: 0,
      unattributableRouteCount: 0,
    };
  }
  let attributableRouteCount = 0;
  let unattributableRouteCount = 0;
  let uploadBytesPerSec = 0;
  let downloadBytesPerSec = 0;
  let hasFreshMeasured = false;
  let hasWaiting = false;
  let hasStale = false;
  let latestSampledAt: string | undefined;
  let latestSampledAtMs = -Infinity;
  let latestWindowMs: number | undefined;

  const trackSampledAt = (live: RouteLiveTraffic) => {
    if (!live.sampledAt) return;
    const ms = Date.parse(live.sampledAt);
    if (Number.isFinite(ms) && ms > latestSampledAtMs) {
      latestSampledAtMs = ms;
      latestSampledAt = live.sampledAt;
      latestWindowMs = live.windowMs;
    }
  };

  for (const route of uniqueRoutes.values()) {
    if (options.rejectIpv4Split && route.ipv4EgressId) {
      unattributableRouteCount += 1;
      continue;
    }
    attributableRouteCount += 1;
    const live = routeTrafficById.get(route.id);
    if (!live) continue;
    trackSampledAt(live);
    if (live.state === "active" || live.state === "idle") {
      hasFreshMeasured = true;
      uploadBytesPerSec += live.uploadBytesPerSec;
      downloadBytesPerSec += live.downloadBytesPerSec;
    } else if (live.state === "waiting") {
      hasWaiting = true;
    } else if (live.state === "stale") {
      hasStale = true;
    }
  }

  let state: CorridorPathTrafficState;
  if (attributableRouteCount === 0) {
    state = unattributableRouteCount > 0 ? "unattributable" : "unavailable";
  } else if (uploadBytesPerSec > 0 || downloadBytesPerSec > 0) {
    state = "active";
  } else if (hasWaiting) {
    state = "waiting";
  } else if (hasFreshMeasured) {
    state = "idle";
  } else if (hasStale) {
    state = "stale";
  } else {
    state = "unavailable";
  }

  return {
    state,
    uploadBytesPerSec,
    downloadBytesPerSec,
    sampledAt: latestSampledAt,
    windowMs: latestWindowMs,
    attributableRouteCount,
    unattributableRouteCount,
  };
}

export function buildCorridorTopologyLayout(params: {
  inventory: Inventory;
  names: Map<string, string>;
  latencies: Map<string, RouteLatency>;
  now: number;
  latencyFailed: boolean;
  routeTraffic?: ReadonlyMap<string, RouteLiveTraffic>;
}): CorridorTopologyLayout {
  const { inventory, names, latencies, now, latencyFailed } = params;
  const routeTrafficById = params.routeTraffic ?? new Map<string, RouteLiveTraffic>();
  const topologyModel = buildTopologyModel({
    inventory,
    names,
    latencies,
    now,
    latencyFailed,
    filter: "all",
  });
  const attributableRoutesAll = new Map<string, Route>();
  const unattributableRouteIdsAll = new Set<string>();
  const recordPathEligibleRoutes = (eligibleRoutes: readonly Route[]) => {
    for (const route of eligibleRoutes) {
      if (route.ipv4EgressId) {
        unattributableRouteIdsAll.add(route.id);
      } else if (!attributableRoutesAll.has(route.id)) {
        attributableRoutesAll.set(route.id, route);
      }
    }
  };

  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  const endpointNodes = buildEndpointNodeMap(inventory.endpoints);
  const isSuspended = (id: string) => isSuspensionActive(inventory.availability?.nodes[id], now);

  // Verified physical-host grouping (runtime.hostId -> entry endpoint.nodeId -> runtime.id)
  const hostGroups = groupRuntimesByPhysicalHost(inventory);
  const hostGroupById = new Map(hostGroups.map((group) => [group.id, group]));
  const hostIdOf = (id: string): string => {
    const rt = runtimesById.get(id);
    if (rt) return runtimePhysicalHostId(rt, endpointNodes);
    return endpointNodes.get(id) ?? id;
  };
  const nodeName = (id: string): string => {
    const hostId = hostIdOf(id);
    const group = hostGroupById.get(hostId);
    if (group) return physicalHostDisplayName(hostId, group.runtimes, names);
    return names.get(hostId) ?? names.get(id) ?? id;
  };

  const dualRoleHosts: CorridorDualRoleHost[] = [];
  const dualLandingByEntry = new Map<string, string>();
  const dualEntryByLanding = new Map<string, string>();
  for (const group of hostGroups) {
    if (group.entryRuntime && group.landingRuntime) {
      dualRoleHosts.push({
        hostKey: group.id,
        entryId: group.entryRuntime.id,
        landingId: group.landingRuntime.id,
        name: nodeName(group.id),
      });
      dualLandingByEntry.set(group.entryRuntime.id, group.landingRuntime.id);
      dualEntryByLanding.set(group.landingRuntime.id, group.entryRuntime.id);
    }
  }
  dualRoleHosts.sort((a, b) => a.name.localeCompare(b.name));

  // Route classification (zero legacy-cutover planning pools drawn as active paths)
  const directRoutes = inventory.routes.filter((r) => !r.relayId && !r.relayPoolId);
  const fixedRelayRoutes = inventory.routes.filter((r) => !!r.relayId && !r.relayPoolId);
  const pooledRoutes = inventory.routes.filter((r) => !!r.relayPoolId);

  const pooledByPoolId = new Map<string, Route[]>();
  for (const r of pooledRoutes) {
    if (!r.relayPoolId) continue;
    const list = pooledByPoolId.get(r.relayPoolId) ?? [];
    list.push(r);
    pooledByPoolId.set(r.relayPoolId, list);
  }
  const activePoolNodes = topologyModel.pools
    .filter((p) => (pooledByPoolId.get(p.id)?.length ?? 0) > 0)
    .sort(
      (a, b) =>
        (pooledByPoolId.get(b.id)?.length ?? 0) - (pooledByPoolId.get(a.id)?.length ?? 0) ||
        a.name.localeCompare(b.name),
    );

  // Fixed-relay groups (by actual relayNodeId)
  const legacyByRelayId = new Map<string, TopologyLegacyEdge[]>();
  for (const edge of topologyModel.legacyEdges) {
    const list = legacyByRelayId.get(edge.relayNodeId) ?? [];
    list.push(edge);
    legacyByRelayId.set(edge.relayNodeId, list);
  }

  // Two-hop direct edges grouped by landingId
  const twoHopByLandingId = new Map<string, TopologyTwoHopEdge[]>();
  for (const edge of topologyModel.twoHopEdges) {
    const list = twoHopByLandingId.get(edge.landingId) ?? [];
    list.push(edge);
    twoHopByLandingId.set(edge.landingId, list);
  }

  const directLandingsByHostId = new Map<string, string[]>();
  for (const landingId of twoHopByLandingId.keys()) {
    const hostId = hostIdOf(landingId);
    const list = directLandingsByHostId.get(hostId) ?? [];
    list.push(landingId);
    directLandingsByHostId.set(hostId, list);
  }
  for (const list of directLandingsByHostId.values()) {
    list.sort(
      (a, b) =>
        (twoHopByLandingId.get(b)?.length ?? 0) - (twoHopByLandingId.get(a)?.length ?? 0) ||
        nodeName(a).localeCompare(nodeName(b)) ||
        a.localeCompare(b),
    );
  }
  const companionDirectRouteCount = (relayId: string): number =>
    (directLandingsByHostId.get(hostIdOf(relayId)) ?? []).reduce(
      (sum, lid) => sum + (twoHopByLandingId.get(lid)?.length ?? 0),
      0,
    );

  const fixedRelayIds = [...legacyByRelayId.keys()].sort((a, b) => {
    const relayDiff = (legacyByRelayId.get(b)?.length ?? 0) - (legacyByRelayId.get(a)?.length ?? 0);
    if (relayDiff !== 0) return relayDiff;
    const directDiff = companionDirectRouteCount(b) - companionDirectRouteCount(a);
    if (directDiff !== 0) return directDiff;
    return nodeName(a).localeCompare(nodeName(b));
  });
  const fixedRelayHostIds = new Set<string>(fixedRelayIds.map((id) => hostIdOf(id)));
  const poolsById = new Map((inventory.relayPools ?? []).map((p) => [p.id, p]));

  const pureDirectLandingIds = [...twoHopByLandingId.keys()]
    .filter((id) => !fixedRelayHostIds.has(hostIdOf(id)))
    .sort(
      (a, b) =>
        (twoHopByLandingId.get(b)?.length ?? 0) - (twoHopByLandingId.get(a)?.length ?? 0) ||
        nodeName(a).localeCompare(nodeName(b)),
    );
  const emittedDirectLandingIds = new Set<string>();

  // Geometry constants matching crisp B-draft proportions
  const SVG_WIDTH = 1360;
  const CORRIDOR_X = 20;
  const CORRIDOR_W = 1320;
  const ENTRY_GROUP_X = 30;
  const ENTRY_GROUP_W = 292;
  const ENTRY_GROUP_HEADER_H = 34;
  const ENTRY_GROUP_PAD_BOTTOM = 10;
  const ENTRY_X = 40;
  const ENTRY_W = 270;
  const HUB_X = 446;
  const HUB_W = 412;
  const EXIT_X = 1032;
  const EXIT_W = 292;
  const DIRECT_MID_X = 652;
  const RIGHT_BADGE_X = 944;

  const landingGroups = new Map((inventory.landingGroups ?? []).map((group) => [group.id, group]));
  const measureExit = (landingId: string, baseHeight: number) => {
    const group = landingGroups.get(landingId);
    const landingMembers = group?.members.map(({ nodeId }) => ({
      nodeId,
      ready: group.availableMemberIds.includes(nodeId),
    }));
    return { landingMembers, height: baseHeight + (landingMembers?.length ?? 0) * CORRIDOR_LANDING_MEMBER_ROW_HEIGHT };
  };
  const measureExitColumn = (landingIds: readonly string[], baseHeight: number, gap: number) => {
    let height = 0;
    const slots = landingIds.map((landingId, index) => {
      if (index > 0) height += gap;
      const slot = { ...measureExit(landingId, baseHeight), offsetY: height };
      height += slot.height;
      return slot;
    });
    return { height, slots };
  };

  const corridors: CorridorBlock[] = [];
  let cursorY = 56;
  let blockedPooledRouteCount = 0;

  // Track participating entries and landings accurately
  const activeEntryIds = new Set<string>();
  const activeLandingIds = new Set<string>();

  // 1) Active Bound Pool Corridors (only pools with >= 1 actually bound route!)
  const corridorLatencyIndex = indexTwoHopLatencies(latencies);
  for (const poolNode of activePoolNodes) {
    const routes = pooledByPoolId.get(poolNode.id) ?? [];
    const summaries = routes.map((r) => summarizePooledRoute(r, inventory, now, latencies, corridorLatencyIndex));
    const entryGroups = new Map<string, PooledRouteSummary[]>();
    const exitGroups = new Map<string, PooledRouteSummary[]>();
    for (const s of summaries) {
      activeEntryIds.add(s.route.entryId);
      activeLandingIds.add(s.route.egressId);
      const eg = entryGroups.get(s.route.entryId) ?? [];
      eg.push(s);
      entryGroups.set(s.route.entryId, eg);
      const lg = exitGroups.get(s.route.egressId) ?? [];
      lg.push(s);
      exitGroups.set(s.route.egressId, lg);
    }
    for (const m of poolNode.pool.members) activeLandingIds.add(m.nodeId);

    const entryIds = [...entryGroups.keys()].sort((a, b) => nodeName(a).localeCompare(nodeName(b)));
    const exitIds = [...exitGroups.keys()].sort(
      (a, b) => (exitGroups.get(b)?.length ?? 0) - (exitGroups.get(a)?.length ?? 0) || nodeName(a).localeCompare(nodeName(b)),
    );

    const enabledSummaries = summaries.filter((s) => s.route.enabled);
    const blockedCount = enabledSummaries.filter((s) => s.blockedByEmptyPool).length;
    blockedPooledRouteCount += blockedCount;
    const poolAllBlocked = enabledSummaries.length > 0 && blockedCount === enabledSummaries.length;

    const allPaths = summaries.flatMap((s) => s.paths);
    const healthyDelays = allPaths
      .filter((p) => p.admitted && p.desiredRouteEnabled && p.telemetry.state === "healthy" && p.telemetry.delayMs != null)
      .map((p) => p.telemetry.delayMs!);
    const anyUnhealthy = allPaths.some((p) => p.admitted && p.desiredRouteEnabled && p.telemetry.state === "unhealthy");
    const anyStale = allPaths.some((p) => p.admitted && p.desiredRouteEnabled && p.telemetry.state === "stale");
    const observatoryText = poolAllBlocked
      ? "池空阻断（Fail-Closed，不回退直连）"
      : healthyDelays.length > 0
        ? `探测最优 ${Math.min(...healthyDelays)}ms`
        : anyUnhealthy
          ? "探测失败"
          : anyStale
            ? "观测样本已过期"
            : "尚无观测样本";

    const ENTRY_H = 42;
    const ENTRY_GAP = 10;
    const MEMBER_ROW_H = 26;
    const MEMBER_GAP = 6;
    const memberCount = poolNode.pool.members.length;
    const hubH = Math.max(138, 108 + (memberCount > 0 ? memberCount * (MEMBER_ROW_H + MEMBER_GAP) + 8 : 30));
    const entriesInnerH = entryIds.length * ENTRY_H + Math.max(0, entryIds.length - 1) * ENTRY_GAP;
    const entryGroupH = ENTRY_GROUP_HEADER_H + entriesInnerH + ENTRY_GROUP_PAD_BOTTOM;
    const { height: exitsH, slots: exitSlots } = measureExitColumn(exitIds, 82, 14);
    const bodyH = Math.max(entryGroupH, hubH, exitsH);
    const corridorH = 46 + bodyH + 20;
    const bodyTop = cursorY + 42;

    const hubY = bodyTop + Math.round((bodyH - hubH) / 2);
    const entryGroupY = bodyTop + Math.round((bodyH - entryGroupH) / 2);
    const entriesTop = entryGroupY + ENTRY_GROUP_HEADER_H;
    const exitsTop = bodyTop + Math.round((bodyH - exitsH) / 2);

    const memberRows: CorridorHubMemberRow[] = poolNode.pool.members.map((m, idx) => {
      const my = hubY + 102 + idx * (MEMBER_ROW_H + MEMBER_GAP);
      const tone: CorridorHubMemberRow["tone"] = m.drained
        ? "warning"
        : m.nodeSuspended
          ? "warning"
          : m.runtimeReady
            ? "good"
            : "muted";
      const statusLabel = m.drained
        ? "已排空"
        : m.nodeSuspended
          ? "节点暂停"
          : m.runtimeReady
            ? "就绪"
            : "未就绪";
      return {
        poolId: poolNode.id,
        nodeId: m.nodeId,
        hostId: hostIdOf(m.nodeId),
        name: nodeName(m.nodeId),
        order: idx + 1,
        x: HUB_X + 14,
        y: my,
        width: HUB_W - 28,
        height: MEMBER_ROW_H,
        statusLabel,
        tone,
      };
    });

    const hub: CorridorHubCard = {
      kind: "pool",
      id: poolNode.id,
      pool: poolNode.pool,
      name: poolNode.name,
      x: HUB_X,
      y: hubY,
      width: HUB_W,
      height: hubH,
      badgeText: poolAllBlocked
        ? "中转池 · 池空阻断"
        : blockedCount > 0
          ? `动态中转池 · ${blockedCount} 条受阻`
          : "当前运行 · 动态中转池",
      statusText: `${poolNode.activeMemberCount}/${poolNode.pool.members.length} 成员可用`,
      statusTone: poolAllBlocked ? "bad" : blockedCount > 0 ? "warning" : poolNode.activeMemberCount > 0 ? "good" : "warning",
      subtitle: `${routes.length} 条已绑定三跳代理${blockedCount > 0 && !poolAllBlocked ? `（${blockedCount} 条受阻）` : ""} · ${observatoryText}`,
      transitCount: routes.length,
      blocked: poolAllBlocked,
      observatoryText,
      members: memberRows,
      routeIds: routes.map((r) => r.id),
    };

    const entryCards: CorridorEntryCard[] = [];
    const exitCards: CorridorExitCard[] = [];
    const paths: CorridorPathEdge[] = [];

    entryIds.forEach((entryId, idx) => {
      const list = entryGroups.get(entryId) ?? [];
      const rt = runtimesById.get(entryId);
      const suspended = isSuspended(entryId);
      const ready = Boolean(rt?.runtimeReady) && !suspended;
      const enabledList = list.filter((s) => s.route.enabled);
      const branchBlockedCount = enabledList.filter((s) => s.blockedByEmptyPool).length;
      const allEnabledBlocked = enabledList.length > 0 && branchBlockedCount === enabledList.length;
      const partiallyBlocked = branchBlockedCount > 0 && !allEnabledBlocked;
      const anyEligible = list.some((s) => isPooledRouteFlowEligible(s, runtimesById, isSuspended));
      const allDisabled = list.every((s) => !s.route.enabled);
      // Only mark the whole branch red/blocked when ALL enabled routes on it are blocked (guarantees pure blocked lines have 0 dots).
      // Mixed branches with eligible paths stay "pooled" (matching indigo flow dots & legend) while surfacing exact blocked count.
      const tone: CorridorPathTone = allEnabledBlocked
        ? "blocked"
        : allDisabled
          ? "muted"
          : anyEligible
            ? "pooled"
            : "warning";

      const y = entriesTop + idx * (ENTRY_H + ENTRY_GAP);
      const cy = y + ENTRY_H / 2;
      const hubPortY =
        entryIds.length === 1
          ? hubY + hubH / 2
          : hubY + 34 + (idx / Math.max(1, entryIds.length - 1)) * Math.max(24, hubH - 68);

      entryCards.push({
        key: `${poolNode.id}:e:${entryId}`,
        entryId,
        hostId: hostIdOf(entryId),
        name: nodeName(entryId),
        x: ENTRY_X,
        y,
        width: ENTRY_W,
        height: ENTRY_H,
        ready,
        suspended,
        sublabel: allEnabledBlocked
          ? `${list.length} 条经池转发 · 已阻断`
          : partiallyBlocked
            ? `${list.length} 条经池转发 · ${branchBlockedCount} 条受阻`
            : allDisabled
              ? `${list.length} 条经池转发 · 已停用`
              : `${list.length} 条经池转发`,
        hideNative: list.some((s) => s.route.hideNative),
        tone: partiallyBlocked ? "warning" : tone,
        dualLandingId: dualLandingByEntry.get(entryId),
        routeIds: list.map((s) => s.route.id),
      });

      const targetLandings = [...new Set(list.map((s) => s.route.egressId))];
      const eligiblePoolInRoutes = list
        .filter((s) => isPooledRouteFlowEligible(s, runtimesById, isSuspended))
        .map((s) => s.route);
      recordPathEligibleRoutes(eligiblePoolInRoutes);
      paths.push({
        id: `corridor-pool-in-${poolNode.id}-${entryId}`,
        d: corridorCubic(ENTRY_X + ENTRY_W, cy, HUB_X, hubPortY, 0.5),
        kind: "pooled",
        tone,
        dashed: !anyEligible,
        flowEligible: anyEligible,
        traffic: aggregateCorridorPathTraffic(eligiblePoolInRoutes, routeTrafficById, { rejectIpv4Split: true }),
        arrowEnd: false,
        entryIds: [entryId],
        hubId: poolNode.id,
        memberNodeIds: admittedMemberIdsForSummaries(list),
        landingIds: targetLandings,
        routeIds: list.map((s) => s.route.id),
        dualHostMatched: Boolean(dualLandingByEntry.has(entryId) || targetLandings.some((l) => dualEntryByLanding.has(l))),
      });
    });

    exitIds.forEach((landingId, idx) => {
      const list = exitGroups.get(landingId) ?? [];
      const rt = runtimesById.get(landingId);
      const suspended = isSuspended(landingId);
      const ready = Boolean(rt?.runtimeReady) && !suspended;
      const enabledList = list.filter((s) => s.route.enabled);
      const branchBlockedCount = enabledList.filter((s) => s.blockedByEmptyPool).length;
      const allEnabledBlocked = enabledList.length > 0 && branchBlockedCount === enabledList.length;
      const partiallyBlocked = branchBlockedCount > 0 && !allEnabledBlocked;
      const allDisabled = list.every((s) => !s.route.enabled);
      const eligible = list.filter((s) => isPooledRouteFlowEligible(s, runtimesById, isSuspended));
      const anyEligible = eligible.length > 0;
      const tone: CorridorPathTone = allEnabledBlocked
        ? "blocked"
        : allDisabled
          ? "muted"
          : anyEligible
            ? "pooled"
            : "warning";
      const exitTone: CorridorPathTone = partiallyBlocked ? "warning" : tone;
      const liveExitPaths = eligible.flatMap((s) => s.paths.filter((path) =>
        path.admitted && path.relayRuntimeReady && !path.memberDrained && !path.nodeSuspended,
      ));
      const exitDelays = liveExitPaths
        .filter((path) => path.telemetry.state === "healthy")
        .map((path) => path.telemetry.delayMs)
        .filter((ms): ms is number => ms !== undefined && Number.isFinite(ms));
      const latencyText = exitDelays.length > 0
        ? `探测 ${formatCorridorMsRange(exitDelays)}`
        : liveExitPaths.some((path) => path.telemetry.state === "unhealthy")
          ? "探测失败"
          : liveExitPaths.some((path) => path.telemetry.state === "stale")
            ? "延迟采样过期"
            : undefined;

      const { height, landingMembers, offsetY } = exitSlots[idx];
      const y = exitsTop + offsetY;
      const cy = y + height / 2;
      const hubPortY =
        exitIds.length === 1
          ? hubY + hubH / 2
          : hubY + 34 + (idx / Math.max(1, exitIds.length - 1)) * Math.max(24, hubH - 68);
      const dualEntryId = dualEntryByLanding.get(landingId);
      const branchEntries = [...new Set(list.map((s) => s.route.entryId))];

      exitCards.push({
        key: `${poolNode.id}:l:${landingId}`,
        landingId,
        hostId: hostIdOf(landingId),
        name: nodeName(landingId),
        sameHostDirectOut: false,
        x: EXIT_X,
        y,
        width: EXIT_W,
        height,
        landingMembers,
        badgeText: allEnabledBlocked ? "已阻断" : partiallyBlocked ? "部分受阻" : "落地",
        secondaryBadge: partiallyBlocked
          ? `${list.length} 条 · ${branchBlockedCount} 条受阻`
          : `${list.length} 条`,
        secondaryBadgeTone: exitTone,
        subtitle: allEnabledBlocked
          ? "中转池暂无可用候选（Fail-Closed 阻断）"
          : partiallyBlocked
            ? `${list.length} 条中 ${branchBlockedCount} 条暂无可用候选 · ${anyEligible ? "其余经池转发" : "其余待核验或未就绪"}`
            : allDisabled
              ? `${list.length} 条三跳代理均已停用`
              : `来自 ${branchEntries.length} 个入口 · 经中转池`,
        latencyText,
        metaText: ready ? "● 节点就绪" : suspended ? "节点临时暂停" : "节点未就绪",
        ready,
        suspended,
        blocked: allEnabledBlocked,
        tone: exitTone,
        dualEntryId,
        routeIds: list.map((s) => s.route.id),
      });

      const badgeY = hubPortY + (cy - hubPortY) * 0.58;
      const eligiblePoolOutRoutes = eligible.map((s) => s.route);
      recordPathEligibleRoutes(eligiblePoolOutRoutes);
      paths.push({
        id: `corridor-pool-out-${poolNode.id}-${landingId}`,
        d: corridorCubic(HUB_X + HUB_W, hubPortY, EXIT_X - 4, cy, 0.45),
        kind: "pooled",
        tone,
        dashed: !anyEligible,
        flowEligible: anyEligible,
        traffic: aggregateCorridorPathTraffic(eligiblePoolOutRoutes, routeTrafficById, { rejectIpv4Split: true }),
        arrowEnd: true,
        entryIds: branchEntries,
        hubId: poolNode.id,
        memberNodeIds: admittedMemberIdsForSummaries(list),
        landingIds: [landingId],
        routeIds: list.map((s) => s.route.id),
        dualHostMatched: Boolean(dualEntryId || branchEntries.some((e) => dualLandingByEntry.has(e))),
        badge: {
          x: RIGHT_BADGE_X,
          y: badgeY,
          text: allEnabledBlocked
            ? `${list.length} 条 · 阻断`
            : partiallyBlocked
              ? `${list.length} 条 · ${branchBlockedCount} 条受阻`
              : `${list.length} 条`,
          tone: exitTone,
        },
      });
    });

    corridors.push({
      id: `corridor-pool-${poolNode.id}`,
      kind: "pool",
      x: CORRIDOR_X,
      y: cursorY,
      width: CORRIDOR_W,
      height: corridorH,
      title: `中转池走廊 · ${poolNode.name}`,
      subtitle: `${entryIds.length} 个入口 → 经中转池「${poolNode.name}」转发至 ${exitIds.length} 个落地目标（${routes.length} 条）`,
      entryGroup: {
        x: ENTRY_GROUP_X,
        y: entryGroupY,
        width: ENTRY_GROUP_W,
        height: entryGroupH,
        label: `经池入口 · ${entryIds.length} 台`,
        tone: "pooled",
      },
      entries: entryCards,
      hub,
      exits: exitCards,
      paths,
    });
    cursorY += corridorH + 16;
  }

  const pushDirectCorridor = (
    landingId: string,
    edges: readonly TopologyTwoHopEdge[],
    options?: { sameHostRelayId?: string; sharedRelayEntryHostIds?: ReadonlySet<string> },
  ) => {
    if (edges.length === 0) return;
    activeLandingIds.add(landingId);

    const byEntry = new Map<string, TopologyTwoHopEdge[]>();
    for (const e of edges) {
      activeEntryIds.add(e.entryId);
      const list = byEntry.get(e.entryId) ?? [];
      list.push(e);
      byEntry.set(e.entryId, list);
    }
    const sharedRelayEntryHostIds = options?.sharedRelayEntryHostIds;
    const entryIds = [...byEntry.keys()].sort((a, b) => {
      if (sharedRelayEntryHostIds) {
        const aShared = sharedRelayEntryHostIds.has(hostIdOf(a)) ? 0 : 1;
        const bShared = sharedRelayEntryHostIds.has(hostIdOf(b)) ? 0 : 1;
        if (aShared !== bShared) return aShared - bShared;
      }
      return nodeName(a).localeCompare(nodeName(b));
    });

    const ENTRY_H = 40;
    const ENTRY_GAP = 8;
    const { height: exitHeight, landingMembers } = measureExit(landingId, 104);
    const entriesInnerH = entryIds.length * ENTRY_H + Math.max(0, entryIds.length - 1) * ENTRY_GAP;
    const entryGroupH = ENTRY_GROUP_HEADER_H + entriesInnerH + ENTRY_GROUP_PAD_BOTTOM;
    const bodyH = Math.max(entryGroupH, exitHeight + 12);
    const corridorH = 44 + bodyH + 18;
    const bodyTop = cursorY + 40;
    const entryGroupY = bodyTop + Math.round((bodyH - entryGroupH) / 2);
    const entriesTop = entryGroupY + ENTRY_GROUP_HEADER_H;
    const exitY = bodyTop + Math.round((bodyH - exitHeight) / 2);
    const exitMidY = exitY + exitHeight / 2;

    const rt = runtimesById.get(landingId);
    const suspended = isSuspended(landingId);
    const ready = Boolean(rt?.runtimeReady) && !suspended;
    const enabledEdges = edges.filter((e) => e.desiredEnabled);
    const eligibleEdges = edges.filter(isDirectEdgeFlowEligible);
    const anyEligible = eligibleEdges.length > 0;
    const allDisabled = enabledEdges.length === 0;
    const partialWarning = enabledEdges.length > 0 && anyEligible && eligibleEdges.length < enabledEdges.length;
    const corridorTone: CorridorPathTone = allDisabled ? "muted" : anyEligible ? "direct" : "warning";
    const uniqueRouteIds = [...new Set(edges.map((e) => e.route.id))];
    const uniqueRouteCount = uniqueRouteIds.length;
    const verifiedUniqueRouteCount = new Set(eligibleEdges.map((e) => e.route.id)).size;
    const dualEntryId = dualEntryByLanding.get(landingId);
    const sameHostDirectOut = Boolean(options?.sameHostRelayId);

    const directBadgeText = partialWarning
      ? `双跳（${uniqueRouteCount} 条 · ${verifiedUniqueRouteCount} 可用）`
      : `双跳（${uniqueRouteCount} 条）`;
    const directBadgeTone: CorridorPathTone = partialWarning ? "warning" : corridorTone;
    const directBadgeW = Math.max(96, Math.ceil(estimateSvgTextWidth(directBadgeText, 11.5) + 26));
    const mergeLeftX = Math.round(DIRECT_MID_X - directBadgeW / 2);
    const mergeRightX = Math.round(DIRECT_MID_X + directBadgeW / 2);

    const entryCards: CorridorEntryCard[] = [];
    const paths: CorridorPathEdge[] = [];

    entryIds.forEach((entryId, idx) => {
      const list = byEntry.get(entryId) ?? [];
      const ert = runtimesById.get(entryId);
      const eSuspended = isSuspended(entryId);
      const eReady = Boolean(ert?.runtimeReady) && !eSuspended;
      const eligible = list.some(isDirectEdgeFlowEligible);
      const eDisabled = list.every((e) => !e.desiredEnabled);
      const tone: CorridorPathTone = eDisabled ? "muted" : eligible ? "direct" : "warning";
      const latMs = list.find((e) => e.latencyMs != null)?.latencyMs;
      const latStale = list.some((e) => e.latencyState === "stale");
      const hasSplit = list.some((e) => e.isIpv4Split);
      const hideNative = list.some((e) => e.route.hideNative);

      const subParts: string[] = [];
      if (list.length > 1) subParts.push(`${list.length} 条双跳代理`);
      if (hasSplit) subParts.push("IPv4 分流");
      if (hideNative) subParts.push("隐藏单跳 VLESS");

      const y = entriesTop + idx * (ENTRY_H + ENTRY_GAP);
      const cy = y + ENTRY_H / 2;

      entryCards.push({
        key: `direct:${landingId}:e:${entryId}`,
        entryId,
        hostId: hostIdOf(entryId),
        name: nodeName(entryId),
        x: ENTRY_X,
        y,
        width: ENTRY_W,
        height: ENTRY_H,
        ready: eReady,
        suspended: eSuspended,
        sublabel: subParts.join(" · "),
        rightLabel:
          latMs != null
            ? `${latStale ? "上次 " : ""}${formatCorridorMs(latMs)}`
            : eDisabled
              ? "已停用"
              : !eligible
                ? "待核验"
                : undefined,
        hideNative,
        tone,
        dualLandingId: dualLandingByEntry.get(entryId),
        routeIds: [...new Set(list.map((e) => e.route.id))],
      });

      const eligibleDirectRoutes = list.filter(isDirectEdgeFlowEligible).map((e) => e.route);
      recordPathEligibleRoutes(eligibleDirectRoutes);
      paths.push({
        id: `corridor-direct-${landingId}-${entryId}`,
        d: corridorCubic(ENTRY_X + ENTRY_W, cy, mergeLeftX + 1, exitMidY, 0.48),
        kind: "direct",
        segment: "branch",
        tone,
        dashed: !eligible,
        flowEligible: eligible,
        traffic: aggregateCorridorPathTraffic(eligibleDirectRoutes, routeTrafficById, { rejectIpv4Split: true }),
        arrowEnd: false,
        entryIds: [entryId],
        landingIds: [landingId],
        routeIds: [...new Set(list.map((e) => e.route.id))],
        dualHostMatched: Boolean(dualEntryId || dualLandingByEntry.has(entryId)),
      });
    });

    // Exactly one merged right-side trunk + arrowhead entering the fixed direct landing card
    const eligibleTrunkRoutes = eligibleEdges.map((e) => e.route);
    recordPathEligibleRoutes(eligibleTrunkRoutes);
    paths.push({
      id: `corridor-direct-out-${landingId}`,
      d: corridorCubic(mergeRightX - 1, exitMidY, EXIT_X - 4, exitMidY, 0.5),
      kind: "direct",
      segment: "trunk",
      tone: corridorTone,
      dashed: !anyEligible,
      flowEligible: anyEligible,
      partial: partialWarning || undefined,
      traffic: aggregateCorridorPathTraffic(eligibleTrunkRoutes, routeTrafficById, { rejectIpv4Split: true }),
      arrowEnd: true,
      entryIds,
      landingIds: [landingId],
      routeIds: uniqueRouteIds,
      dualHostMatched: Boolean(dualEntryId || entryIds.some((e) => dualLandingByEntry.has(e))),
    });

    const verifiedEnabledCount = eligibleEdges.length;
    const latencyText = formatCorridorLatencyRange(edges);
    const exitCards: CorridorExitCard[] = [
      {
        key: `direct:${landingId}:exit`,
        landingId,
        hostId: hostIdOf(landingId),
        name: nodeName(landingId),
        sameHostDirectOut,
        x: EXIT_X,
        y: exitY,
        width: EXIT_W,
        height: exitHeight,
        landingMembers,
        badgeText: sameHostDirectOut ? "同机落地" : "落地",
        secondaryBadge: partialWarning
          ? `${uniqueRouteCount} 条 · ${verifiedUniqueRouteCount} 可用`
          : `${uniqueRouteCount} 条双跳代理`,
        secondaryBadgeTone: partialWarning ? "warning" : corridorTone,
        subtitle: latencyText,
        latencyText,
        metaText: ready
          ? verifiedEnabledCount === edges.length
            ? sameHostDirectOut
              ? `● 节点就绪 · 与中转枢纽同主机`
              : `● 节点就绪 · 全部 ${uniqueRouteCount} 条已核验启用`
            : `● 节点就绪 · ${verifiedEnabledCount}/${edges.length} 条可用`
          : suspended
            ? "节点临时暂停"
            : "节点未就绪",
        ready,
        suspended,
        blocked: false,
        tone: corridorTone,
        dualEntryId,
        routeIds: uniqueRouteIds,
      },
    ];

    corridors.push({
      id: `corridor-direct-${landingId}`,
      kind: "direct",
      x: CORRIDOR_X,
      y: cursorY,
      width: CORRIDOR_W,
      height: corridorH,
      title: `双跳代理 · ${nodeName(landingId)}`,
      subtitle: `${entryIds.length} 个入口 → ${nodeName(landingId)}（${uniqueRouteCount} 条${sameHostDirectOut ? " · 落地与中转同主机" : ""}）`,
      entryGroup: {
        x: ENTRY_GROUP_X,
        y: entryGroupY,
        width: ENTRY_GROUP_W,
        height: entryGroupH,
        label: `来源入口 · ${entryIds.length} 台`,
        tone: "direct",
      },
      entries: entryCards,
      directBadge: {
        x: DIRECT_MID_X,
        y: exitMidY,
        width: directBadgeW,
        text: directBadgeText,
        tone: directBadgeTone,
        partial: partialWarning || undefined,
      },
      exits: exitCards,
      paths,
    });
    cursorY += corridorH + 16;
  };

  // 2) Active Fixed-Relay Corridors (cleanly separated from any same-host direct-out corridor)
  for (const relayId of fixedRelayIds) {
    const relayEdges = legacyByRelayId.get(relayId) ?? [];
    activeLandingIds.add(relayId);

    const relayByEntry = new Map<string, TopologyLegacyEdge[]>();
    const relayByExit = new Map<string, TopologyLegacyEdge[]>();
    const uniqueRelayRoutesById = new Map<string, Route>();
    for (const e of relayEdges) {
      activeEntryIds.add(e.entryId);
      activeLandingIds.add(e.landingId);
      if (!uniqueRelayRoutesById.has(e.route.id)) uniqueRelayRoutesById.set(e.route.id, e.route);
      const eg = relayByEntry.get(e.entryId) ?? [];
      eg.push(e);
      relayByEntry.set(e.entryId, eg);
      const lg = relayByExit.get(e.landingId) ?? [];
      lg.push(e);
      relayByExit.set(e.landingId, lg);
    }

    const relayEntryIds = [...relayByEntry.keys()].sort((a, b) => nodeName(a).localeCompare(nodeName(b)));
    const exitIds = [...relayByExit.keys()].sort(
      (a, b) => (relayByExit.get(b)?.length ?? 0) - (relayByExit.get(a)?.length ?? 0) || nodeName(a).localeCompare(nodeName(b)),
    );

    const uniqueRelayRoutes = [...uniqueRelayRoutesById.values()];
    const hubRelayRouteCount = uniqueRelayRoutes.length;
    const pendingCutoverRoutes = uniqueRelayRoutes.filter((r) => Boolean(r.pendingLegacyCutover || r.pendingRelayPoolId));
    const pendingPoolIds = [
      ...new Set(uniqueRelayRoutes.map((r) => r.pendingRelayPoolId).filter((id): id is string => Boolean(id))),
    ];
    const pendingPools = pendingPoolIds
      .map((id) => poolsById.get(id))
      .filter((p): p is RelayPoolView => Boolean(p));
    const pendingBoundCount = pendingPools.reduce((sum, p) => sum + (pooledByPoolId.get(p.id)?.length ?? 0), 0);

    let headerBadge: CorridorBlock["headerBadge"];
    let pendingCutoverNote: CorridorHubCard["pendingCutoverNote"];
    if (pendingCutoverRoutes.length > 0) {
      headerBadge = {
        text:
          pendingPools.length > 0
            ? `${pendingCutoverRoutes.length} 条待切换 · 中转池当前 ${pendingBoundCount} 条接入`
            : `${pendingCutoverRoutes.length} 条待切换`,
        tone: "warning",
      };
      if (pendingPools.length === 1) {
        const plannedPool = pendingPools[0];
        const activeMembers = plannedPool.members.filter(
          (m) => !m.drained && !m.nodeSuspended && m.runtimeReady,
        ).length;
        const boundCount = pooledByPoolId.get(plannedPool.id)?.length ?? 0;
        pendingCutoverNote = {
          title: `预置中转池 · ${plannedPool.name}`,
          detail: `${activeMembers}/${plannedPool.members.length} 成员可用 · 当前 ${boundCount} 条接入（仍走固定中转）`,
        };
      } else if (pendingPools.length > 1) {
        pendingCutoverNote = {
          title: `已关联 ${pendingPools.length} 个预置中转池`,
          detail: `${pendingCutoverRoutes.length} 条待切换 · 当前 ${pendingBoundCount} 条接入池化`,
        };
      } else {
        pendingCutoverNote = {
          title: `${pendingCutoverRoutes.length} 条固定中转待切换`,
          detail: "当前仍按固定单中转运行，尚未接入中转池",
        };
      }
    }

    const MULTI_H = 42;
    const MULTI_GAP = 10;
    const HUB_H = pendingCutoverNote ? 192 : 138;

    const entriesInnerH = relayEntryIds.length * MULTI_H + Math.max(0, relayEntryIds.length - 1) * MULTI_GAP;
    const entryGroupH = ENTRY_GROUP_HEADER_H + entriesInnerH + ENTRY_GROUP_PAD_BOTTOM;
    const { height: rightItemsH, slots: exitSlots } = measureExitColumn(exitIds, 82, 16);

    const bodyH = Math.max(entryGroupH, HUB_H + 20, rightItemsH);
    const corridorH = 44 + bodyH + 18;
    const bodyTop = cursorY + 40;
    const entryGroupY = bodyTop + Math.round((bodyH - entryGroupH) / 2);
    const entriesTop = entryGroupY + ENTRY_GROUP_HEADER_H;

    const entryCards: CorridorEntryCard[] = [];
    const exitCards: CorridorExitCard[] = [];
    const paths: CorridorPathEdge[] = [];

    const relayRt = runtimesById.get(relayId);
    const relaySuspended = isSuspended(relayId);
    const relayReady = Boolean(relayRt?.runtimeReady) && !relaySuspended;
    const hubY = bodyTop + Math.round((bodyH - HUB_H) / 2);

    const hub: CorridorHubCard = {
      kind: "fixed-relay",
      id: relayId,
      hostId: hostIdOf(relayId),
      runtimeId: relayId,
      name: nodeName(relayId),
      x: HUB_X,
      y: hubY,
      width: HUB_W,
      height: HUB_H,
      badgeText: "当前运行 · 固定中转枢纽",
      statusText: relayReady ? "● 节点就绪" : relaySuspended ? "节点暂停" : "节点未就绪",
      statusTone: relayReady ? "good" : relaySuspended ? "warning" : "muted",
      subtitle: `经固定单中转转发至 ${exitIds.length} 个固定出口（${hubRelayRouteCount} 条）`,
      transitCount: hubRelayRouteCount,
      blocked: false,
      pendingCutoverNote,
      members: [],
      routeIds: uniqueRelayRoutes.map((r) => r.id),
    };

    relayEntryIds.forEach((entryId, idx) => {
      const rList = relayByEntry.get(entryId) ?? [];
      const rt = runtimesById.get(entryId);
      const suspended = isSuspended(entryId);
      const ready = Boolean(rt?.runtimeReady) && !suspended;
      const relayEligible = rList.some(isLegacyEdgeFlowEligible);
      const relayDisabled = rList.every((e) => !e.desiredEnabled);
      const relayTone: CorridorPathTone = relayDisabled ? "muted" : relayEligible ? "relay" : "warning";

      const y = entriesTop + idx * (MULTI_H + MULTI_GAP);
      const cy = y + MULTI_H / 2;
      const hubPortY =
        relayEntryIds.length === 1
          ? hubY + HUB_H / 2
          : hubY + 34 + (idx / Math.max(1, relayEntryIds.length - 1)) * Math.max(24, HUB_H - 68);

      const hideNative = rList.some((e) => e.route.hideNative);
      const subParts: string[] = [`${rList.length} 条经固定中转`];
      if (hideNative) subParts.push("隐藏单跳 VLESS");

      entryCards.push({
        key: `${relayId}:e:${entryId}`,
        entryId,
        hostId: hostIdOf(entryId),
        name: nodeName(entryId),
        x: ENTRY_X,
        y,
        width: ENTRY_W,
        height: MULTI_H,
        ready,
        suspended,
        sublabel: subParts.join(" · "),
        hideNative,
        tone: relayTone,
        dualLandingId: dualLandingByEntry.get(entryId),
        routeIds: [...new Set(rList.map((e) => e.route.id))],
      });

      const rExits = [...new Set(rList.map((e) => e.landingId))];
      const eligibleRelayInRoutes = rList.filter(isLegacyEdgeFlowEligible).map((e) => e.route);
      recordPathEligibleRoutes(eligibleRelayInRoutes);
      paths.push({
        id: `corridor-relay-in-${relayId}-${entryId}`,
        d: corridorCubic(ENTRY_X + ENTRY_W, cy, HUB_X, hubPortY, 0.5),
        kind: "relay",
        tone: relayTone,
        dashed: !relayEligible,
        flowEligible: relayEligible,
        traffic: aggregateCorridorPathTraffic(eligibleRelayInRoutes, routeTrafficById, { rejectIpv4Split: true }),
        arrowEnd: false,
        entryIds: [entryId],
        hubId: relayId,
        landingIds: rExits,
        routeIds: [...new Set(rList.map((e) => e.route.id))],
        dualHostMatched: Boolean(dualLandingByEntry.has(entryId) || rExits.some((l) => dualEntryByLanding.has(l))),
      });
    });

    const exitY = bodyTop + Math.max(0, Math.round((bodyH - rightItemsH) / 2));
    exitIds.forEach((landingId, idx) => {
      const list = relayByExit.get(landingId) ?? [];
      const rt = runtimesById.get(landingId);
      const suspended = isSuspended(landingId);
      const ready = Boolean(rt?.runtimeReady) && !suspended;
      const eligible = list.some(isLegacyEdgeFlowEligible);
      const allDisabled = list.every((e) => !e.desiredEnabled);
      const tone: CorridorPathTone = allDisabled ? "muted" : eligible ? "relay" : "warning";
      const dualEntryId = dualEntryByLanding.get(landingId);
      const branchEntries = [...new Set(list.map((e) => e.entryId))];
      const { height, landingMembers, offsetY } = exitSlots[idx];
      const y = exitY + offsetY;
      const cy = y + height / 2;
      const hubOutY =
        exitIds.length === 1
          ? hubY + Math.round(HUB_H / 2)
          : hubY + 38 + (idx / Math.max(1, exitIds.length - 1)) * Math.max(24, HUB_H - 76);

      exitCards.push({
        key: `${relayId}:l:${landingId}`,
        landingId,
        hostId: hostIdOf(landingId),
        name: nodeName(landingId),
        sameHostDirectOut: false,
        x: EXIT_X,
        y,
        width: EXIT_W,
        height,
        landingMembers,
        badgeText: "固定出口",
        secondaryBadge: `${list.length} 条固定中转`,
        secondaryBadgeTone: tone,
        subtitle: `来自 ${branchEntries.length} 个入口 · 经固定中转`,
        metaText: ready ? (allDisabled ? "线路已停用" : "● 节点就绪 · 已配置启用") : suspended ? "节点临时暂停" : "节点未就绪",
        ready,
        suspended,
        blocked: false,
        tone,
        dualEntryId,
        routeIds: [...new Set(list.map((e) => e.route.id))],
      });

      const eligibleRelayOutRoutes = list.filter(isLegacyEdgeFlowEligible).map((e) => e.route);
      recordPathEligibleRoutes(eligibleRelayOutRoutes);
      paths.push({
        id: `corridor-relay-out-${relayId}-${landingId}`,
        d: corridorCubic(HUB_X + HUB_W, hubOutY, EXIT_X - 4, cy, 0.45),
        kind: "relay",
        tone,
        dashed: !eligible,
        flowEligible: eligible,
        traffic: aggregateCorridorPathTraffic(eligibleRelayOutRoutes, routeTrafficById, { rejectIpv4Split: true }),
        arrowEnd: true,
        entryIds: branchEntries,
        hubId: relayId,
        landingIds: [landingId],
        routeIds: [...new Set(list.map((e) => e.route.id))],
        dualHostMatched: Boolean(dualEntryId || branchEntries.some((e) => dualLandingByEntry.has(e))),
        badge: {
          x: RIGHT_BADGE_X,
          y: hubOutY + (cy - hubOutY) * 0.6,
          text: `${list.length} 条`,
          tone,
        },
      });
    });

    corridors.push({
      id: `corridor-relay-${relayId}`,
      kind: "fixed-relay",
      x: CORRIDOR_X,
      y: cursorY,
      width: CORRIDOR_W,
      height: corridorH,
      title: `固定中转走廊 · ${nodeName(relayId)}`,
      subtitle: `${relayEntryIds.length} 个入口 → 经固定中转去往 ${exitIds.length} 个固定出口（${hubRelayRouteCount} 条）`,
      headerBadge,
      entryGroup: {
        x: ENTRY_GROUP_X,
        y: entryGroupY,
        width: ENTRY_GROUP_W,
        height: entryGroupH,
        label: `中转入口 · ${relayEntryIds.length} 台`,
        tone: "relay",
      },
      entries: entryCards,
      hub,
      exits: exitCards,
      paths,
    });
    cursorY += corridorH + 16;

    // Companion independent direct-out corridor(s) when the same physical host also terminates direct 2-hop routes
    const companionDirectLandings = directLandingsByHostId.get(hostIdOf(relayId)) ?? [];
    const sharedRelayEntryHostIds = new Set(relayEntryIds.map((id) => hostIdOf(id)));
    for (const companionLandingId of companionDirectLandings) {
      if (emittedDirectLandingIds.has(companionLandingId)) continue;
      const sameHostDirectEdges = twoHopByLandingId.get(companionLandingId);
      if (!sameHostDirectEdges || sameHostDirectEdges.length === 0) continue;
      emittedDirectLandingIds.add(companionLandingId);
      pushDirectCorridor(companionLandingId, sameHostDirectEdges, {
        sameHostRelayId: relayId,
        sharedRelayEntryHostIds,
      });
    }
  }

  // 3) Remaining Direct 2-Hop Corridors (one independent corridor per direct landing)
  for (const landingId of pureDirectLandingIds) {
    if (emittedDirectLandingIds.has(landingId)) continue;
    emittedDirectLandingIds.add(landingId);
    pushDirectCorridor(landingId, twoHopByLandingId.get(landingId) ?? []);
  }

  // Pure presentation pass: keep one primary full host card per physical hostId;
  // mark every additional geometric occurrence of the same physical host as a compact reference.
  const primaryHostIds = new Set<string>();
  for (const corridor of corridors) {
    if (corridor.hub?.kind === "fixed-relay" && corridor.hub.hostId) {
      primaryHostIds.add(corridor.hub.hostId);
    }
  }
  for (const corridor of corridors) {
    for (const ex of corridor.exits) {
      if (ex.sameHostDirectOut || primaryHostIds.has(ex.hostId)) {
        ex.isHostRef = true;
      } else {
        primaryHostIds.add(ex.hostId);
        ex.isHostRef = false;
      }
    }
  }
  for (const corridor of corridors) {
    for (const entry of corridor.entries) {
      if (primaryHostIds.has(entry.hostId)) {
        entry.isHostRef = true;
      } else {
        primaryHostIds.add(entry.hostId);
        entry.isHostRef = false;
      }
    }
  }

  // Unified physical hosts participating vs idle (deduplicated strictly by verified hostId)
  const activeHostIds = new Set<string>();
  for (const entryId of activeEntryIds) activeHostIds.add(hostIdOf(entryId));
  for (const landingId of activeLandingIds) {
    const group = landingGroups.get(landingId);
    if (group) {
      for (const member of group.members) activeHostIds.add(hostIdOf(member.nodeId));
    } else {
      activeHostIds.add(hostIdOf(landingId));
    }
  }

  const physicalHosts = hostGroups.filter((group) => !landingGroups.has(group.id));
  const idleHosts: CorridorIdleHost[] = physicalHosts
    .filter((group) => !activeHostIds.has(group.id))
    .map((group) => {
      const hostStatus = summarizePhysicalHost(group.runtimes, inventory.availability, now);
      const statusLabel =
        hostStatus.kind === "ready"
          ? "节点就绪"
          : hostStatus.kind === "paused"
            ? "已停用"
            : hostStatus.kind === "partial"
              ? hostStatus.label
              : "未就绪";
      const primaryKind: "entry" | "landing" = group.landingRuntime ? "landing" : "entry";
      const primaryId = group.landingRuntime?.id ?? group.entryRuntime?.id ?? group.runtimes[0]?.id ?? group.id;
      return {
        hostId: group.id,
        primaryKind,
        primaryId,
        entryId: group.entryRuntime?.id,
        landingId: group.landingRuntime?.id,
        name: nodeName(group.id),
        ready: hostStatus.kind === "ready",
        suspended: hostStatus.kind === "paused",
        statusLabel,
        statusTone: hostStatus.tone,
        poolCapable: Boolean(group.landingRuntime?.relayPoolCapable),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  // Quiet bottom docks for runtimes with 0 forwarding paths (retained for internal model metadata)
  const entryRuntimes = inventory.runtimes.filter((rt) => rt.role === "entry");
  const landingRuntimes = inventory.runtimes.filter((rt) => rt.role === "landing");

  const nativeOnlyEntries: CorridorDockEntry[] = entryRuntimes
    .filter((rt) => !activeEntryIds.has(rt.id))
    .map((rt) => ({
      id: rt.id,
      name: nodeName(rt.id),
      ready: Boolean(rt.runtimeReady) && !isSuspended(rt.id),
      suspended: isSuspended(rt.id),
      dualLandingId: dualLandingByEntry.get(rt.id),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const standbyLandings: CorridorDockLanding[] = landingRuntimes
    .filter((rt) => !activeLandingIds.has(rt.id))
    .map((rt) => ({
      id: rt.id,
      name: nodeName(rt.id),
      ready: Boolean(rt.runtimeReady) && !isSuspended(rt.id),
      suspended: isSuspended(rt.id),
      poolCapable: Boolean(rt.relayPoolCapable),
      dualEntryId: dualEntryByLanding.get(rt.id),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const activePathCount = corridors.reduce(
    (acc, corridor) => acc + corridor.paths.filter((p) => p.traffic.state === "active").length,
    0,
  );
  const aggregatedAll = aggregateCorridorPathTraffic([...attributableRoutesAll.values()], routeTrafficById, {
    rejectIpv4Split: false,
  });
  const trafficSummary: CorridorTopologyTrafficSummary = {
    state:
      attributableRoutesAll.size === 0 && unattributableRouteIdsAll.size > 0
        ? "unattributable"
        : aggregatedAll.state,
    activePathCount,
    uploadBytesPerSec: aggregatedAll.uploadBytesPerSec,
    downloadBytesPerSec: aggregatedAll.downloadBytesPerSec,
    sampledAt: aggregatedAll.sampledAt,
    unattributableRouteCount: unattributableRouteIdsAll.size,
  };

  return {
    width: SVG_WIDTH,
    height: Math.max(180, cursorY),
    summary: {
      uniqueHostCount: physicalHosts.length,
      activeHostCount: physicalHosts.length - idleHosts.length,
      idleHostCount: idleHosts.length,
      runtimeRoleCount: entryRuntimes.length + landingRuntimes.filter((runtime) => !landingGroups.has(runtime.id)).length,
      entryRoleCount: entryRuntimes.length,
      landingRoleCount: landingRuntimes.length,
      dualRoleHosts,
      totalRouteCount: directRoutes.length + fixedRelayRoutes.length + pooledRoutes.length,
      directRouteCount: directRoutes.length,
      fixedRelayRouteCount: fixedRelayRoutes.length,
      pooledRouteCount: pooledRoutes.length,
      activePoolCount: activePoolNodes.length,
      blockedPooledRouteCount,
      activeEntryCount: activeEntryIds.size,
      nativeOnlyEntryCount: nativeOnlyEntries.length,
      activeLandingCount: activeLandingIds.size,
      standbyLandingCount: standbyLandings.length,
      traffic: trafficSummary,
    },
    corridors,
    idleHosts,
    nativeOnlyEntries,
    standbyLandings,
    topologyModel,
  };
}
