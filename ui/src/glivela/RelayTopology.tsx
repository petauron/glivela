import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { landingGroupTopology } from "./LandingGroups";
import { Pause, Play, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectControl } from "@/components/SelectControl";
import { LatencyCell, type RouteLatency } from "./RouteLatency";
import { NodeLabel } from "./NodeLabel";
import { TopologyChainOverview } from "./TopologyChainOverview";
import {
  buildEndpointNodeMap,
  formatNodeWithFlag,
  groupRuntimesByPhysicalHost,
  physicalHostDisplayName,
  physicalHostRegion,
  runtimePhysicalHostId,
  summarizePhysicalHost,
} from "./control-format";
import type { Inventory, RelayPoolView, Route, Runtime } from "./control-types";
import { accountDisplayLabel, type RouteAttention } from "./route-delivery";
import { usePrivacy } from "./PrivacyContext";
import { buildCorridorAddEntryPreset, type RouteCanvasPreset } from "./route-canvas-model";
import { poolExitAccounts } from "./corridor-quick-add-model";
import {
  buildCorridorTopologyLayout,
  CORRIDOR_LANDING_MEMBER_ROW_HEIGHT,
  estimateSvgTextWidth,
  evaluateTwoHopLatencyState,
  findPoolAtSvgPoint,
  formatRevisionReceipt,
  formatSampleAge,
  formatTrafficRate,
  isRelayPoolCandidateRuntime,
  routeReadinessState,
  truncateSvgText,
  type CorridorBlock,
  type CorridorEntryCard,
  type CorridorExitCard,
  type CorridorHubCard,
  type CorridorPathEdge,
  type CorridorPathTone,
  type FullPathStatus,
  type RouteLiveTraffic,
  type TopologySelection,
  type TopologyTwoHopEdge,
} from "./relay-pool-model";

type CorridorFilter = "all" | "relay" | "pooled" | "direct";

const EMPTY_ROUTE_TRAFFIC: ReadonlyMap<string, RouteLiveTraffic> = new Map();

const DRAG_THRESHOLD_PX = 6;
const AUTO_SCROLL_EDGE_PX = 48;
const AUTO_SCROLL_OUTER_MARGIN_PX = 64;

type CandidateDragState = {
  pointerId: number;
  nodeId: string;
  nodeName: string;
  sourceKind: "landing" | "legacy-relay";
  originX: number;
  originY: number;
  startClientX: number;
  startClientY: number;
  currentSvgX: number;
  currentSvgY: number;
  active: boolean;
  hoverPoolId: string | null;
  hoverDuplicate: boolean;
};

function normalizeLegacyRelayId(id: string): string {
  return id.startsWith("legacy-relay:") ? id.slice("legacy-relay:".length) : id;
}

function isClientPointInsideCanvas(
  canvas: HTMLDivElement | null,
  clientX: number,
  clientY: number,
): boolean {
  if (!canvas) return true;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return true;
  return (
    clientX >= rect.left &&
    clientX <= rect.right &&
    clientY >= rect.top &&
    clientY <= rect.bottom
  );
}

function clientToSvgPoint(
  svg: SVGSVGElement | null,
  clientX: number,
  clientY: number,
  viewBoxWidth: number,
  viewBoxHeight: number,
): { x: number; y: number } | null {
  if (!svg) return null;
  if (typeof svg.getScreenCTM === "function") {
    const ctm = svg.getScreenCTM();
    if (ctm && ctm.a !== 0 && ctm.d !== 0) {
      try {
        const inv = ctm.inverse();
        if (typeof svg.createSVGPoint === "function") {
          const pt = svg.createSVGPoint();
          pt.x = clientX;
          pt.y = clientY;
          const mapped = pt.matrixTransform(inv);
          if (Number.isFinite(mapped.x) && Number.isFinite(mapped.y)) {
            return { x: mapped.x, y: mapped.y };
          }
        } else if (typeof DOMPoint !== "undefined") {
          const mapped = new DOMPoint(clientX, clientY).matrixTransform(inv);
          if (Number.isFinite(mapped.x) && Number.isFinite(mapped.y)) {
            return { x: mapped.x, y: mapped.y };
          }
        }
      } catch {
        // Fallback to bounding-box scaling below.
      }
    }
  }
  const rect = svg.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    return {
      x: ((clientX - rect.left) / rect.width) * viewBoxWidth,
      y: ((clientY - rect.top) / rect.height) * viewBoxHeight,
    };
  }
  return null;
}

function handleSvgActivate(event: KeyboardEvent<SVGGElement>, action: () => void) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    action();
  }
}

function AddNodeToPoolAction({
  nodeId,
  nodeLabel,
  pools,
  disabled,
  onAdd,
}: {
  nodeId: string;
  nodeLabel: string;
  pools: readonly RelayPoolView[];
  disabled: boolean;
  onAdd?: (poolId: string, nodeId: string) => void;
}) {
  const privacy = usePrivacy();
  const eligiblePools = useMemo(
    () => pools.filter((pool) => !pool.members.some((member) => member.nodeId === nodeId)),
    [pools, nodeId],
  );
  const [selectedPoolId, setSelectedPoolId] = useState("");
  const effectivePoolId = eligiblePools.some((pool) => pool.id === selectedPoolId)
    ? selectedPoolId
    : eligiblePools[0]?.id ?? "";

  if (pools.length === 0) return null;
  if (eligiblePools.length === 0) {
    return (
      <span className="gl-status" data-tone="muted">
        已加入全部现有中转池
      </span>
    );
  }
  const blocked = disabled || !onAdd;
  if (eligiblePools.length === 1) {
    const target = eligiblePools[0];
    const targetName = privacy.poolName(target.id, target.name);
    return (
      <Button
        type="button"
        variant="outline"
        disabled={blocked}
        title={blocked ? "当前为只读模式，无法加入中转池" : `将「${nodeLabel}」加入「${targetName}」草稿`}
        onClick={() => onAdd?.(target.id, nodeId)}
      >
        <Plus />
        加入中转池「{targetName}」
      </Button>
    );
  }
  return (
    <div className="gl-topo-add-pool-control">
      <SelectControl
        aria-label={`为 ${nodeLabel} 选择目标中转池`}
        className="gl-topo-add-pool-select"
        disabled={blocked}
        value={effectivePoolId}
        onValueChange={setSelectedPoolId}
        options={eligiblePools.map((pool) => ({ value: pool.id, label: privacy.poolName(pool.id, pool.name) }))}
      />
      <Button
        type="button"
        variant="outline"
        disabled={blocked || !effectivePoolId}
        title={blocked ? "当前为只读模式，无法加入中转池" : `将「${nodeLabel}」加入所选中转池草稿`}
        onClick={() => {
          if (effectivePoolId) onAdd?.(effectivePoolId, nodeId);
        }}
      >
        <Plus />
        加入中转池
      </Button>
    </div>
  );
}

function twoHopStatusText(edge: TopologyTwoHopEdge): { text: string; tone: "good" | "warning" | "bad" | "muted" } {
  const readiness = routeReadinessState(edge.route, edge.suspended);
  if (readiness === "disabled") return { text: "线路已停用", tone: "muted" };
  if (readiness === "temporarily-suspended") return { text: "临时暂停", tone: "warning" };
  if (readiness === "policy-disabled") return { text: "策略停用", tone: "warning" };
  if (readiness === "unverified") return { text: "待核验", tone: "warning" };
  if (edge.groupProbeDelays?.length) {
    return { text: `端到端 ${Math.round(Math.min(...edge.groupProbeDelays))}ms`, tone: "good" };
  }
  switch (edge.latencyState) {
    case "ready":
      return { text: `已核验 · 参考 ${Math.round(edge.latencyMs ?? 0)}ms`, tone: "good" };
    case "slow":
      return { text: `已核验 · 参考 ${Math.round(edge.latencyMs ?? 0)}ms（偏慢）`, tone: "warning" };
    case "unreachable":
      return { text: "已核验 · 参考探测不可达", tone: "bad" };
    case "stale":
      return {
        text:
          edge.latencyMs != null
            ? `已核验 · 上次参考 ${edge.latencyMs < 10 ? edge.latencyMs.toFixed(1) : Math.round(edge.latencyMs)}ms（已过期）`
            : "已核验 · 参考样本已过期",
        tone: "warning",
      };
    case "unavailable":
      return { text: "节点未就绪", tone: "muted" };
    default:
      return { text: "已核验 · 尚无参考采样", tone: "muted" };
  }
}

function fullPathStatusText(path: FullPathStatus): { text: string; tone: "good" | "warning" | "bad" | "muted" } {
  if (!path.desiredRouteEnabled) return { text: "线路已停用", tone: "muted" };
  if (path.memberDrained) return { text: "成员已排空", tone: "warning" };
  if (path.nodeSuspended) return { text: "节点临时暂停", tone: "warning" };
  if (!path.admitted) return { text: "未准入 / 等待回执", tone: "warning" };
  switch (path.telemetry.state) {
    case "healthy":
      return { text: `已准入 · 探测 ${path.telemetry.delayMs ?? 0}ms`, tone: "good" };
    case "unhealthy":
      return { text: "已准入 · 探测失败", tone: "bad" };
    case "stale":
      return { text: "已准入 · 样本已过期", tone: "warning" };
    default:
      return { text: "已准入 · 尚无观测样本", tone: "muted" };
  }
}

function markerForTone(tone: CorridorPathTone, svgId: string): string {
  if (tone === "direct") return `url(#${svgId}-arrow-direct)`;
  if (tone === "relay") return `url(#${svgId}-arrow-relay)`;
  if (tone === "pooled") return `url(#${svgId}-arrow-pooled)`;
  if (tone === "blocked") return `url(#${svgId}-arrow-blocked)`;
  if (tone === "warning") return `url(#${svgId}-arrow-warning)`;
  return `url(#${svgId}-arrow-muted)`;
}

type StaticSamplePoint = { x: number; y: number };
type FlowDirection = "upload" | "download";

// Deterministic multi-segment cubic Bezier fallback when SVGPathElement.getTotalLength is unavailable (e.g. jsdom)
function samplePathFallback(d: string, rawT: number): StaticSamplePoint {
  const nums = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (nums.length < 8) return { x: 0, y: 0 };
  const segCount = Math.floor((nums.length - 2) / 6);
  if (segCount <= 0) return { x: 0, y: 0 };
  const clamped = Math.max(0.02, Math.min(0.98, rawT));
  const scaled = clamped * segCount;
  const segIdx = Math.min(segCount - 1, Math.floor(scaled));
  const t = scaled - segIdx;
  const base = segIdx * 6;
  const [x0, y0, cx1, cy1, cx2, cy2, x1, y1] = [
    nums[base],
    nums[base + 1],
    nums[base + 2],
    nums[base + 3],
    nums[base + 4],
    nums[base + 5],
    nums[base + 6],
    nums[base + 7],
  ];
  const u = 1 - t;
  return {
    x: u * u * u * x0 + 3 * u * u * t * cx1 + 3 * u * t * t * cx2 + t * t * t * x1,
    y: u * u * u * y0 + 3 * u * u * t * cy1 + 3 * u * t * t * cy2 + t * t * t * y1,
  };
}

function flowSpeedForBytesPerSec(bytesPerSec: number): number {
  const normalized = Math.log10(Math.max(1, bytesPerSec) / 100 + 1) / 6;
  return Math.max(0.14, Math.min(0.48, 0.14 + normalized * 0.34));
}

function formatRouteTrafficBadge(live: RouteLiveTraffic | undefined, splitSuffix = false): {
  text: string;
  state: "active" | "muted";
} | null {
  if (!live || live.state === "unavailable") return null;
  if (live.state === "active") {
    const parts: string[] = [];
    if (live.uploadBytesPerSec > 0) parts.push(`↑ ${formatTrafficRate(live.uploadBytesPerSec)}`);
    if (live.downloadBytesPerSec > 0) parts.push(`↓ ${formatTrafficRate(live.downloadBytesPerSec)}`);
    return {
      text: `${parts.join(" · ")}${splitSuffix ? "（合并双出口）" : ""}`,
      state: "active",
    };
  }
  if (live.state === "idle") {
    return { text: splitSuffix ? "当前空闲（合并双出口）" : "当前空闲", state: "muted" };
  }
  if (live.state === "waiting") {
    return { text: "等待下次采样", state: "muted" };
  }
  return { text: "流量采样已过期", state: "muted" };
}

function hasDisplayableLatencyTrend(lat: RouteLatency, latencyFailed: boolean): boolean {
  if (latencyFailed) return true;
  if (lat.history && lat.history.length > 0) return true;
  if (lat.historyUnavailable) return true;
  if (lat.latencyMs != null && Number.isFinite(lat.latencyMs)) return true;
  return (
    lat.state === "unreachable" ||
    lat.state === "stale" ||
    lat.state === "unavailable" ||
    lat.state === "pending"
  );
}

export function RelayTopology({
  inventory: liveInventory,
  names: liveNames,
  regions,
  latencies,
  now,
  latencyFailed,
  routeTraffic,
  active = true,
  disabled = false,
  focusRequest,
  onEditPool,
  onRequestAddNodeToPool,
  onEditEntryObservatory,
  onAddEntryToCorridor,
  onAddPoolExit,
  routeAttention,
  onOpenRouteDetail,
}: {
  inventory: Inventory;
  names: Map<string, string>;
  regions?: Map<string, string>;
  latencies: Map<string, RouteLatency>;
  now: number;
  latencyFailed: boolean;
  routeTraffic?: ReadonlyMap<string, RouteLiveTraffic>;
  active?: boolean;
  disabled?: boolean;
  focusRequest?: { seq: number; selection: TopologySelection };
  onEditPool?: (pool: RelayPoolView) => void;
  onRequestAddNodeToPool?: (poolId: string, nodeId: string) => void;
  onEditEntryObservatory?: (entry: Runtime) => void;
  onAddEntryToCorridor?: (preset: RouteCanvasPreset) => void;
  onAddPoolExit?: (pool: RelayPoolView) => void;
  routeAttention?: ReadonlyMap<string, RouteAttention>;
  onOpenRouteDetail?: (route: Route, landingId?: string) => void;
}) {
  const privacy = usePrivacy();
  const displayInventory = useMemo(() => privacy.displayInventory(liveInventory), [liveInventory, privacy]);
  const displayNames = useMemo(() => privacy.displayNames(liveNames), [liveNames, privacy]);
  const { inventory, names } = useMemo(() => landingGroupTopology(displayInventory, displayNames), [displayInventory, displayNames]);
  const svgId = useId().replace(/[^A-Za-z0-9_-]/g, "") || "corridor";
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const topologyHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const focusHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const pendingFocusRef = useRef<"topology" | "focus" | null>(null);

  const [filter, setFilter] = useState<CorridorFilter>("all");
  const [selection, setSelection] = useState<TopologySelection>(focusRequest?.selection ?? null);
  const [hovered, setHovered] = useState<TopologySelection>(null);
  const [flowPaused, setFlowPaused] = useState(false);
  const [dragState, setDragState] = useState<CandidateDragState | null>(null);
  const [dragFeedback, setDragFeedback] = useState<
    | { kind: "pool-changed" }
    | { kind: "duplicate"; nodeId: string; poolId: string; fallbackPoolName: string }
    | null
  >(null);
  const dragRef = useRef<CandidateDragState | null>(null);
  const captureElRef = useRef<SVGGElement | null>(null);
  const lastClientRef = useRef<{ x: number; y: number } | null>(null);
  const cleanupDragListenersRef = useRef<(() => void) | null>(null);
  const lastDragEndedAtRef = useRef(0);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [docHidden, setDocHidden] = useState(
    () => typeof document !== "undefined" && Boolean(document.hidden),
  );

  const resolvedRouteTraffic = routeTraffic ?? EMPTY_ROUTE_TRAFFIC;

  // Refs for smooth 60fps SVG particle updates without React re-renders
  const pathElMapRef = useRef<Map<string, SVGPathElement>>(new Map());
  const particleDomRef = useRef<
    Map<string, { halo: SVGCircleElement | null; tail: SVGCircleElement | null; head: SVGCircleElement | null }>
  >(new Map());
  const flowElapsedRef = useRef(0.24);

  // Detect prefers-reduced-motion cleanly
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setPrefersReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => {
      setPrefersReducedMotion(e.matches);
    };
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  // Track browser tab visibility so background tabs never run rAF
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => setDocHidden(Boolean(document.hidden));
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // Sync Overview -> Topology exact focus contract (moved focus execution below focusContent)
  useEffect(() => {
    if (!focusRequest) return;
    setFilter("all");
    setHovered(null);
    setSelection(focusRequest.selection);
    pendingFocusRef.current = focusRequest.selection ? "focus" : "topology";
  }, [focusRequest]);

  // Escape clears explicit selection cleanly when no drag is active
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && selection && !dragRef.current) {
        setSelection(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, selection]);

  const layout = useMemo(
    () =>
      buildCorridorTopologyLayout({
        inventory,
        names,
        latencies,
        now,
        latencyFailed,
        routeTraffic: resolvedRouteTraffic,
      }),
    [inventory, names, latencies, now, latencyFailed, resolvedRouteTraffic],
  );

  const { summary, corridors, idleHosts, topologyModel } = layout;
  const overviewCorridors = corridors.filter((corridor) => filter === "all" ||
    corridor.kind === (filter === "pooled" ? "pool" : filter === "relay" ? "fixed-relay" : "direct"));
  const liveRoutesById = useMemo(() => new Map(liveInventory.routes.map((route) => [route.id, route])), [liveInventory.routes]);
  const focusedGroup = selection?.kind === "landing" ? inventory.landingGroups?.find((group) => group.id === selection.id) : undefined;
  const hostIndex = useMemo(() => {
    const endpointNodes = buildEndpointNodeMap(inventory.endpoints);
    const groups = groupRuntimesByPhysicalHost(inventory);
    const groupById = new Map(groups.map((group) => [group.id, group]));
    const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
    const hostIdOf = (id: string): string => {
      const rt = runtimesById.get(id);
      if (rt) return runtimePhysicalHostId(rt, endpointNodes);
      return endpointNodes.get(id) ?? id;
    };
    return { groupById, runtimesById, hostIdOf };
  }, [inventory]);

  const nodeName = useCallback(
    (id: string) => {
      const hostId = hostIndex.hostIdOf(id);
      const group = hostIndex.groupById.get(hostId);
      if (group) return physicalHostDisplayName(hostId, group.runtimes, names);
      return names.get(hostId) ?? names.get(id) ?? id;
    },
    [hostIndex, names],
  );
  const nodeRegion = useCallback(
    (id: string) => {
      const hostId = hostIndex.hostIdOf(id);
      const group = hostIndex.groupById.get(hostId);
      if (group) return physicalHostRegion(hostId, group.runtimes, regions);
      return regions?.get(hostId) ?? regions?.get(id);
    },
    [hostIndex, regions],
  );
  const nodeTitle = useCallback(
    (id: string, fallbackName?: string) => formatNodeWithFlag(fallbackName ?? nodeName(id), nodeRegion(id)),
    [nodeName, nodeRegion],
  );
  const accountName = useCallback(
    (id: string) => privacy.accountName(id, accountDisplayLabel(inventory.accounts, id)),
    [inventory.accounts, privacy],
  );

  const dualEntryByLanding = useMemo(
    () => new Map(summary.dualRoleHosts.map((h) => [h.landingId, h.entryId])),
    [summary.dualRoleHosts],
  );
  const dualLandingByEntry = useMemo(
    () => new Map(summary.dualRoleHosts.map((h) => [h.entryId, h.landingId])),
    [summary.dualRoleHosts],
  );

  // Emit directional flow particles ONLY on attributable paths with fresh positive uplink/downlink rates
  const particleTracks = useMemo(() => {
    const tracks: Array<{
      key: string;
      pathId: string;
      d: string;
      kind: CorridorPathEdge["kind"];
      tone: CorridorPathTone;
      direction: FlowDirection;
      speed: number;
      phase: number;
      path: CorridorPathEdge;
    }> = [];
    let idx = 0;
    for (const corridor of corridors) {
      for (const p of corridor.paths) {
        if (!p.flowEligible || p.traffic.state !== "active") continue;
        const basePhase = (idx * 0.19 + 0.14) % 1;
        if (p.traffic.uploadBytesPerSec > 0) {
          tracks.push({
            key: `${p.id}::upload`,
            pathId: p.id,
            d: p.d,
            kind: p.kind,
            tone: p.tone,
            direction: "upload",
            speed: flowSpeedForBytesPerSec(p.traffic.uploadBytesPerSec),
            phase: basePhase,
            path: p,
          });
        }
        if (p.traffic.downloadBytesPerSec > 0) {
          tracks.push({
            key: `${p.id}::download`,
            pathId: p.id,
            d: p.d,
            kind: p.kind,
            tone: p.tone,
            direction: "download",
            speed: flowSpeedForBytesPerSec(p.traffic.downloadBytesPerSec),
            phase: (basePhase + 0.5) % 1,
            path: p,
          });
        }
        idx += 1;
      }
    }
    return tracks;
  }, [corridors]);

  const hasActiveFlowTracks = particleTracks.length > 0;
  const effectiveFlowRunning =
    !flowPaused && !prefersReducedMotion && active && !docHidden && hasActiveFlowTracks;

  const positionParticles = useCallback(
    (elapsedSec: number) => {
      for (const track of particleTracks) {
        const dom = particleDomRef.current.get(track.key);
        if (!dom || !dom.head || !dom.halo || !dom.tail) continue;
        const pathEl = pathElMapRef.current.get(track.pathId);
        const progress = (track.phase + elapsedSec * track.speed) % 1;
        const t = track.direction === "upload" ? progress : 1 - progress;
        const tTail =
          track.direction === "upload" ? Math.max(0.01, t - 0.036) : Math.min(0.99, t + 0.036);
        let pHead: StaticSamplePoint;
        let pTail: StaticSamplePoint;
        if (
          pathEl &&
          typeof pathEl.getTotalLength === "function" &&
          typeof pathEl.getPointAtLength === "function"
        ) {
          const totalLen = pathEl.getTotalLength();
          if (totalLen > 0) {
            const h = pathEl.getPointAtLength(t * totalLen);
            const tl = pathEl.getPointAtLength(tTail * totalLen);
            if (Number.isFinite(h.x) && Number.isFinite(h.y) && Number.isFinite(tl.x) && Number.isFinite(tl.y)) {
              pHead = { x: h.x, y: h.y };
              pTail = { x: tl.x, y: tl.y };
            } else {
              pHead = samplePathFallback(track.d, t);
              pTail = samplePathFallback(track.d, tTail);
            }
          } else {
            pHead = samplePathFallback(track.d, t);
            pTail = samplePathFallback(track.d, tTail);
          }
        } else {
          pHead = samplePathFallback(track.d, t);
          pTail = samplePathFallback(track.d, tTail);
        }
        dom.halo.setAttribute("cx", pHead.x.toFixed(1));
        dom.halo.setAttribute("cy", pHead.y.toFixed(1));
        dom.head.setAttribute("cx", pHead.x.toFixed(1));
        dom.head.setAttribute("cy", pHead.y.toFixed(1));
        dom.tail.setAttribute("cx", pTail.x.toFixed(1));
        dom.tail.setAttribute("cy", pTail.y.toFixed(1));
      }
    },
    [particleTracks],
  );

  const positionParticlesRef = useRef(positionParticles);
  useEffect(() => {
    positionParticlesRef.current = positionParticles;
    positionParticles(flowElapsedRef.current);
  }, [positionParticles]);

  // Animate active real-traffic particles ONLY when visible, active, not paused, and motion is allowed
  useEffect(() => {
    if (!effectiveFlowRunning) return;
    let frameId = 0;
    let lastTs: number | null = null;
    const tick = (ts: number) => {
      if (lastTs !== null) {
        const dt = Math.min(0.06, Math.max(0, (ts - lastTs) / 1000));
        flowElapsedRef.current += dt;
        positionParticlesRef.current(flowElapsedRef.current);
      }
      lastTs = ts;
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => {
      if (frameId) window.cancelAnimationFrame(frameId);
    };
  }, [effectiveFlowRunning]);

  const toggleSelection = (next: Exclude<TopologySelection, null>) => {
    setDragFeedback(null);
    setSelection((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? null : next));
  };

  const togglePointerSelection = (next: Exclude<TopologySelection, null>) => {
    // Ignore the click a drag release can dispatch without suppressing keyboard activation.
    if (Date.now() - lastDragEndedAtRef.current >= 120) toggleSelection(next);
  };

  // Preserved drag-node-to-pool draft interaction (only active when displayed bound pools exist & write-enabled)
  const allInventoryPools = liveInventory.relayPools ?? [];
  const displayedPoolHubs = useMemo(
    () => corridors.map((c) => c.hub).filter((h): h is CorridorHubCard => Boolean(h && h.kind === "pool")),
    [corridors],
  );
  const canDragToPool = !disabled && !!onRequestAddNodeToPool && displayedPoolHubs.length > 0;
  const canAddEntry = !disabled && !!onAddEntryToCorridor && inventory.accounts.length > 0;
  const displayedPoolHubsRef = useRef<readonly CorridorHubCard[]>(displayedPoolHubs);
  const layoutSizeRef = useRef({ width: layout.width, height: layout.height });
  const inventoryPoolsRef = useRef<readonly RelayPoolView[]>(allInventoryPools);
  const onRequestAddRef = useRef(onRequestAddNodeToPool);
  const disabledRef = useRef(disabled);
  displayedPoolHubsRef.current = displayedPoolHubs;
  layoutSizeRef.current = { width: layout.width, height: layout.height };
  inventoryPoolsRef.current = allInventoryPools;
  onRequestAddRef.current = onRequestAddNodeToPool;
  disabledRef.current = disabled;

  const cancelDrag = useCallback(() => {
    cleanupDragListenersRef.current?.();
    cleanupDragListenersRef.current = null;
    const currentDrag = dragRef.current;
    if (currentDrag && captureElRef.current) {
      try {
        captureElRef.current.releasePointerCapture?.(currentDrag.pointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }
    captureElRef.current = null;
    lastClientRef.current = null;
    dragRef.current = null;
    setDragState(null);
  }, []);

  useEffect(() => {
    const currentDrag = dragRef.current;
    if (!currentDrag) return;
    const stillValidRuntime = isRelayPoolCandidateRuntime(
      inventory.runtimes.find((rt) => rt.id === currentDrag.nodeId),
    );
    if (disabled || !onRequestAddNodeToPool || displayedPoolHubs.length === 0 || !stillValidRuntime) {
      cancelDrag();
    }
  }, [cancelDrag, disabled, displayedPoolHubs.length, inventory.runtimes, onRequestAddNodeToPool]);

  const isActivelyDragging = !!dragState?.active;

  const updateActiveDragAtClient = useCallback((clientX: number, clientY: number) => {
    const current = dragRef.current;
    if (!current) return;
    const pt = clientToSvgPoint(
      svgRef.current,
      clientX,
      clientY,
      layoutSizeRef.current.width,
      layoutSizeRef.current.height,
    );
    if (!pt) return;
    const insideVisibleCanvas = isClientPointInsideCanvas(canvasRef.current, clientX, clientY);
    const hitPool = insideVisibleCanvas ? findPoolAtSvgPoint(displayedPoolHubsRef.current, pt.x, pt.y) : null;
    const livePool = hitPool ? inventoryPoolsRef.current.find((pool) => pool.id === hitPool.id) : undefined;
    const hoverDuplicate = !!livePool && livePool.members.some((member) => member.nodeId === current.nodeId);
    const next: CandidateDragState = {
      ...current,
      active: true,
      currentSvgX: pt.x,
      currentSvgY: pt.y,
      hoverPoolId: hitPool?.id ?? null,
      hoverDuplicate,
    };
    dragRef.current = next;
    setDragState(next);
  }, []);

  const attachDragListeners = useCallback(() => {
    cleanupDragListenersRef.current?.();
    const handlePointerMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      lastClientRef.current = { x: event.clientX, y: event.clientY };
      const dist = Math.hypot(event.clientX - current.startClientX, event.clientY - current.startClientY);
      if (!current.active && dist < DRAG_THRESHOLD_PX) return;
      updateActiveDragAtClient(event.clientX, event.clientY);
    };

    const handlePointerUp = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const wasActive = current.active;
      const hasFinitePoint = Number.isFinite(event.clientX) && Number.isFinite(event.clientY);
      const insideVisibleCanvas =
        hasFinitePoint && isClientPointInsideCanvas(canvasRef.current, event.clientX, event.clientY);
      const pt = hasFinitePoint
        ? clientToSvgPoint(
            svgRef.current,
            event.clientX,
            event.clientY,
            layoutSizeRef.current.width,
            layoutSizeRef.current.height,
          )
        : null;
      cancelDrag();
      if (!wasActive) return;
      lastDragEndedAtRef.current = Date.now();
      if (disabledRef.current || !onRequestAddRef.current || !insideVisibleCanvas || !pt) return;
      const hitPool = findPoolAtSvgPoint(displayedPoolHubsRef.current, pt.x, pt.y);
      if (!hitPool) return;
      const livePool = inventoryPoolsRef.current.find((pool) => pool.id === hitPool.id);
      if (!livePool) {
        setDragFeedback({ kind: "pool-changed" });
        return;
      }
      if (livePool.members.some((member) => member.nodeId === current.nodeId)) {
        setDragFeedback({ kind: "duplicate", nodeId: current.nodeId, poolId: livePool.id, fallbackPoolName: livePool.name });
        return;
      }
      setDragFeedback(null);
      onRequestAddRef.current(livePool.id, current.nodeId);
    };

    const handlePointerCancel = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      if (current.active) lastDragEndedAtRef.current = Date.now();
      cancelDrag();
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (dragRef.current?.active) lastDragEndedAtRef.current = Date.now();
      cancelDrag();
    };

    const handleBlur = () => {
      if (dragRef.current?.active) lastDragEndedAtRef.current = Date.now();
      cancelDrag();
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("blur", handleBlur);
    cleanupDragListenersRef.current = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("blur", handleBlur);
    };
  }, [cancelDrag, updateActiveDragAtClient]);

  useEffect(() => {
    if (!isActivelyDragging || typeof window.requestAnimationFrame !== "function") return;
    let frameId = 0;
    const tick = () => {
      const canvas = canvasRef.current;
      const pos = lastClientRef.current;
      if (canvas && pos && dragRef.current?.active) {
        const rect = canvas.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          let dx = 0;
          let dy = 0;
          if (canvas.scrollHeight > canvas.clientHeight + 1) {
            if (pos.y < rect.top + AUTO_SCROLL_EDGE_PX && pos.y >= rect.top - AUTO_SCROLL_OUTER_MARGIN_PX) {
              dy = -Math.ceil(Math.min(18, Math.max(4, (rect.top + AUTO_SCROLL_EDGE_PX - pos.y) * 0.28)));
            } else if (pos.y > rect.bottom - AUTO_SCROLL_EDGE_PX && pos.y <= rect.bottom + AUTO_SCROLL_OUTER_MARGIN_PX) {
              dy = Math.ceil(Math.min(18, Math.max(4, (pos.y - (rect.bottom - AUTO_SCROLL_EDGE_PX)) * 0.28)));
            }
          }
          if (canvas.scrollWidth > canvas.clientWidth + 1) {
            if (pos.x < rect.left + AUTO_SCROLL_EDGE_PX && pos.x >= rect.left - AUTO_SCROLL_OUTER_MARGIN_PX) {
              dx = -Math.ceil(Math.min(16, Math.max(4, (rect.left + AUTO_SCROLL_EDGE_PX - pos.x) * 0.28)));
            } else if (pos.x > rect.right - AUTO_SCROLL_EDGE_PX && pos.x <= rect.right + AUTO_SCROLL_OUTER_MARGIN_PX) {
              dx = Math.ceil(Math.min(16, Math.max(4, (pos.x - (rect.right - AUTO_SCROLL_EDGE_PX)) * 0.28)));
            }
          }
          if (dx !== 0 || dy !== 0) {
            const prevTop = canvas.scrollTop;
            const prevLeft = canvas.scrollLeft;
            if (dy !== 0) canvas.scrollTop += dy;
            if (dx !== 0) canvas.scrollLeft += dx;
            if (canvas.scrollTop !== prevTop || canvas.scrollLeft !== prevLeft) {
              updateActiveDragAtClient(pos.x, pos.y);
            }
          }
        }
      }
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, [isActivelyDragging, updateActiveDragAtClient]);

  useEffect(() => () => cancelDrag(), [cancelDrag]);

  const startCandidateDrag = (
    event: ReactPointerEvent<SVGGElement>,
    candidate: {
      nodeId: string;
      nodeName: string;
      sourceKind: "landing" | "legacy-relay";
      originX: number;
      originY: number;
    },
  ) => {
    if (!canDragToPool || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    setDragFeedback(null);
    captureElRef.current = event.currentTarget;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Fallback to window listeners in environments without pointer capture.
    }
    const pt =
      clientToSvgPoint(svgRef.current, event.clientX, event.clientY, layout.width, layout.height) ?? {
        x: candidate.originX,
        y: candidate.originY,
      };
    const next: CandidateDragState = {
      pointerId: event.pointerId,
      nodeId: candidate.nodeId,
      nodeName: candidate.nodeName,
      sourceKind: candidate.sourceKind,
      originX: candidate.originX,
      originY: candidate.originY,
      startClientX: event.clientX,
      startClientY: event.clientY,
      currentSvgX: pt.x,
      currentSvgY: pt.y,
      active: false,
      hoverPoolId: null,
      hoverDuplicate: false,
    };
    lastClientRef.current = { x: event.clientX, y: event.clientY };
    dragRef.current = next;
    attachDragListeners();
    setDragState(next);
  };

  const activeDrag = dragState?.active ? dragState : null;

  const selectedChain = useMemo(() => {
    if (selection?.kind !== "landing" || !selection.corridorId) return undefined;
    const corridor = corridors.find((item) => item.id === selection.corridorId);
    const exit = corridor?.exits.find((item) => item.landingId === selection.id);
    if (!corridor || !exit) return undefined;
    const routeIds = new Set(exit.routeIds);
    const paths = corridor.paths.filter((path) =>
      path.arrowEnd ? path.landingIds.includes(exit.landingId) : path.routeIds.some((id) => routeIds.has(id)),
    );
    return { corridorId: corridor.id, routeIds, pathIds: new Set(paths.map((path) => path.id)) };
  }, [corridors, selection]);
  const missingSelectedChain = selection?.kind === "landing" && Boolean(selection.corridorId) && !selectedChain;
  const clearSelection = useCallback((target: TopologySelection) => {
    setSelection((current) => current === target ? null : current);
  }, []);
  useEffect(() => {
    if (missingSelectedChain) clearSelection(selection);
  }, [clearSelection, missingSelectedChain, selection]);

  // Visual focus uses pinned click selection first, then hover preview.
  const visualFocus = (missingSelectedChain ? null : selection) ?? hovered;

  const isPathMatched = useCallback(
    (p: CorridorPathEdge): boolean => {
      if (visualFocus) {
        switch (visualFocus.kind) {
          case "entry": {
            const partnerLanding = dualLandingByEntry.get(visualFocus.id);
            return (
              p.entryIds.includes(visualFocus.id) ||
              (partnerLanding ? p.landingIds.includes(partnerLanding) : false)
            );
          }
          case "landing": {
            if (selectedChain) return selectedChain.pathIds.has(p.id);
            const partnerEntry = dualEntryByLanding.get(visualFocus.id);
            return (
              p.landingIds.includes(visualFocus.id) ||
              (partnerEntry ? p.entryIds.includes(partnerEntry) : false)
            );
          }
          case "legacy-relay": {
            const rawRelayId = normalizeLegacyRelayId(visualFocus.id);
            const relayHostId = hostIndex.hostIdOf(rawRelayId);
            return (
              p.hubId === rawRelayId ||
              (p.kind === "direct" &&
                !p.hubId &&
                p.landingIds.some((lid) => hostIndex.hostIdOf(lid) === relayHostId))
            );
          }
          case "pool":
            return p.hubId === visualFocus.id;
          case "member":
            return (
              p.hubId === visualFocus.poolId &&
              Boolean(p.memberNodeIds?.includes(visualFocus.nodeId))
            );
          case "path": {
            const fp = topologyModel.allFullPaths.find((item) => item.id === visualFocus.id);
            return Boolean(fp && p.routeIds.includes(fp.route.id));
          }
          case "two-hop": {
            const te = topologyModel.twoHopEdges.find((item) => item.id === visualFocus.id);
            return Boolean(te && p.routeIds.includes(te.route.id));
          }
          case "legacy-route": {
            const le = topologyModel.legacyEdges.find((item) => item.id === visualFocus.id);
            return Boolean(le && p.routeIds.includes(le.route.id));
          }
          case "legacy-branch": {
            const rawRelayId = normalizeLegacyRelayId(visualFocus.relayId);
            return (
              p.hubId === rawRelayId &&
              (visualFocus.side === "entry"
                ? p.entryIds.includes(visualFocus.endpointId)
                : p.landingIds.includes(visualFocus.endpointId))
            );
          }
          default:
            return true;
        }
      }
      if (filter === "relay") return p.kind === "relay";
      if (filter === "pooled") return p.kind === "pooled";
      if (filter === "direct") return p.kind === "direct";
      return true;
    },
    [dualEntryByLanding, dualLandingByEntry, filter, hostIndex, selectedChain, topologyModel.allFullPaths, topologyModel.legacyEdges, topologyModel.twoHopEdges, visualFocus],
  );

  const matchedCorridorSet = useMemo(() => {
    const entryMatch = new Set<string>();
    const hubMatch = new Set<string>();
    const landingMatch = new Set<string>();
    for (const c of corridors) {
      for (const p of c.paths) {
        if (!isPathMatched(p)) continue;
        const broadcastEntries =
          p.segment !== "trunk" &&
          !(visualFocus?.kind === "entry" && p.entryIds.length > 1 && p.entryIds.includes(visualFocus.id));
        if (broadcastEntries) {
          for (const e of p.entryIds) entryMatch.add(e);
        }
        if (p.hubId) hubMatch.add(p.hubId);
        if (!selectedChain || p.arrowEnd) {
          for (const l of p.landingIds) landingMatch.add(l);
        }
      }
    }
    if (visualFocus?.kind === "entry") {
      entryMatch.add(visualFocus.id);
      const partner = dualLandingByEntry.get(visualFocus.id);
      if (partner) {
        landingMatch.add(partner);
        hubMatch.add(partner);
      }
    } else if (visualFocus?.kind === "landing") {
      landingMatch.add(visualFocus.id);
      const partner = selectedChain ? undefined : dualEntryByLanding.get(visualFocus.id);
      if (partner) entryMatch.add(partner);
    } else if (visualFocus?.kind === "pool") {
      hubMatch.add(visualFocus.id);
    } else if (visualFocus?.kind === "legacy-relay") {
      const rawRelayId = normalizeLegacyRelayId(visualFocus.id);
      hubMatch.add(rawRelayId);
      const partner = dualEntryByLanding.get(rawRelayId);
      if (partner) entryMatch.add(partner);
    } else if (visualFocus?.kind === "member") {
      hubMatch.add(visualFocus.poolId);
    }
    return { entryMatch, hubMatch, landingMatch };
  }, [corridors, dualEntryByLanding, dualLandingByEntry, isPathMatched, selectedChain, visualFocus]);

  const selectedHostId = useMemo(() => {
    if (!selection || selectedChain) return null;
    if (selection.kind === "entry" || selection.kind === "landing") return hostIndex.hostIdOf(selection.id);
    if (selection.kind === "legacy-relay") return hostIndex.hostIdOf(normalizeLegacyRelayId(selection.id));
    if (selection.kind === "member") return hostIndex.hostIdOf(selection.nodeId);
    return null;
  }, [hostIndex, selectedChain, selection]);

  const isFilteringOrFocused = Boolean(visualFocus) || filter !== "all";

  // Build Focus Card content when an explicit selection is pinned (click / keyboard / Overview jump)
  const focusContent = useMemo(() => {
    if (!selection || missingSelectedChain) return null;
    const dedupeById = <T extends { id: string }>(items: readonly T[]): T[] => {
      const seen = new Set<string>();
      const out: T[] = [];
      for (const item of items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        out.push(item);
      }
      return out;
    };
    const hostStatusBadge = (runtimes: readonly Runtime[]) => {
      const status = summarizePhysicalHost(runtimes, inventory.availability, now);
      const label =
        status.kind === "ready"
          ? "节点就绪"
          : status.kind === "paused"
            ? "已停用"
            : status.kind === "partial"
              ? status.label
              : "节点未就绪";
      return { label, tone: status.tone };
    };
    if (selection.kind === "entry") {
      const hostId = hostIndex.hostIdOf(selection.id);
      const group = hostIndex.groupById.get(hostId);
      const rt = hostIndex.runtimesById.get(selection.id) ?? group?.entryRuntime;
      const partnerLanding = group?.landingRuntime;
      const directOut = topologyModel.twoHopEdges.filter((e) => e.entryId === selection.id);
      const directIn = partnerLanding ? topologyModel.twoHopEdges.filter((e) => e.landingId === partnerLanding.id) : [];
      const relayOut = topologyModel.legacyEdges.filter((e) => e.entryId === selection.id);
      const relayIn = partnerLanding ? topologyModel.legacyEdges.filter((e) => e.landingId === partnerLanding.id) : [];
      const pooledOut = topologyModel.allFullPaths.filter((p) => p.entryId === selection.id);
      const pooledIn = partnerLanding ? topologyModel.allFullPaths.filter((p) => p.egressId === partnerLanding.id) : [];
      const pooledOutRoutes = inventory.routes.filter((r) => r.entryId === selection.id && !!r.relayPoolId);
      const pooledInRoutes = partnerLanding
        ? inventory.routes.filter((r) => r.egressId === partnerLanding.id && !!r.relayPoolId)
        : [];
      const directRoutes = dedupeById([...directOut, ...directIn]);
      const relayRoutes = dedupeById([...relayOut, ...relayIn]);
      const pooledPaths = dedupeById([...pooledOut, ...pooledIn]);
      const pooledRouteIds = new Set([
        ...pooledOutRoutes.map((r) => r.id),
        ...pooledInRoutes.map((r) => r.id),
        ...pooledPaths.map((p) => p.route.id),
      ]);
      if (!rt && !partnerLanding && directRoutes.length === 0 && relayRoutes.length === 0 && pooledRouteIds.size === 0) {
        return null;
      }
      const name = nodeTitle(selection.id);
      const status = hostStatusBadge(group?.runtimes ?? (rt ? [rt] : []));
      const uniqueRouteCount = new Set([
        ...directRoutes.map((e) => e.route.id),
        ...relayRoutes.map((e) => e.route.id),
        ...pooledRouteIds,
      ]).size;
      return {
        heading: `入口：${name}`,
        badge: status.label,
        badgeTone: status.tone as "good" | "warning" | "bad" | "muted",
        summary:
          uniqueRouteCount === 0
            ? `${name} 当前未配置转发线路。`
            : `${name} 当前关联 ${uniqueRouteCount} 条转发线路（双跳代理 ${directRoutes.length} · 三跳代理 ${pooledRouteIds.size} · 固定中转 ${relayRoutes.length}）。`,
        directRoutes,
        relayRoutes,
        pooledPaths,
        entryRuntime: rt,
        landingRuntime: partnerLanding,
        poolView: undefined as RelayPoolView | undefined,
      };
    }
    if (selection.kind === "landing") {
      const hostId = hostIndex.hostIdOf(selection.id);
      const group = hostIndex.groupById.get(hostId);
      const rt = hostIndex.runtimesById.get(selection.id) ?? group?.landingRuntime;
      const partnerEntry = selectedChain ? undefined : group?.entryRuntime;
      const matchesChain = (routeId: string) => !selectedChain || selectedChain.routeIds.has(routeId);
      const directIn = topologyModel.twoHopEdges.filter((e) => e.landingId === selection.id && matchesChain(e.route.id));
      const directOut = partnerEntry ? topologyModel.twoHopEdges.filter((e) => e.entryId === partnerEntry.id) : [];
      const relayIn = topologyModel.legacyEdges.filter((e) => e.landingId === selection.id && matchesChain(e.route.id));
      const relayOut = partnerEntry ? topologyModel.legacyEdges.filter((e) => e.entryId === partnerEntry.id) : [];
      const relayThrough = selectedChain ? [] : topologyModel.legacyEdges.filter((e) => hostIndex.hostIdOf(e.relayNodeId) === hostId);
      const pooledIn = topologyModel.allFullPaths.filter((p) => p.egressId === selection.id && matchesChain(p.route.id));
      const pooledOut = partnerEntry ? topologyModel.allFullPaths.filter((p) => p.entryId === partnerEntry.id) : [];
      const directRoutes = dedupeById([...directIn, ...directOut]);
      const relayRoutes = dedupeById([...relayIn, ...relayOut]);
      const pooledPaths = dedupeById([...pooledIn, ...pooledOut]);
      if (!rt && !partnerEntry && directRoutes.length === 0 && relayRoutes.length === 0 && relayThrough.length === 0 && pooledPaths.length === 0) {
        return null;
      }
      const name = nodeTitle(selection.id);
      const status = hostStatusBadge(group?.runtimes ?? (rt ? [rt] : []));
      const outRouteCount = new Set([
        ...directOut.map((e) => e.route.id),
        ...relayOut.map((e) => e.route.id),
        ...pooledOut.map((p) => p.route.id),
      ]).size;
      const totalIn = directIn.length + relayIn.length + new Set(pooledIn.map((p) => p.route.id)).size;
      return {
        heading: focusedGroup ? `落地组 · ${name}` : `固定出口：${name}`,
        badge: status.label,
        badgeTone: status.tone as "good" | "warning" | "bad" | "muted",
        summary:
          totalIn === 0 && relayThrough.length === 0 && outRouteCount === 0
            ? `${name} 当前未参与转发路径，运行状态：${formatRevisionReceipt(rt?.revision, rt?.appliedRevision, Boolean(rt?.runtimeReady))}。`
            : `${name} 作为最终出口接收 ${directIn.length} 条双跳代理、${new Set(pooledIn.map((p) => p.route.id)).size} 条三跳代理和 ${relayIn.length} 条固定中转线路。${relayThrough.length > 0 ? `该主机同时承担固定中转（转发 ${relayThrough.length} 条至其他出口，点选中间中转枢纽可查看完整中转路径）。` : ""}${outRouteCount > 0 ? `同时作为入口发起 ${outRouteCount} 条转发线路。` : ""}`,
        directRoutes,
        relayRoutes,
        pooledPaths,
        entryRuntime: partnerEntry,
        landingRuntime: rt,
        poolView: undefined as RelayPoolView | undefined,
      };
    }
    if (selection.kind === "legacy-relay") {
      const rawRelayId = normalizeLegacyRelayId(selection.id);
      const hostId = hostIndex.hostIdOf(rawRelayId);
      const group = hostIndex.groupById.get(hostId);
      const rt = hostIndex.runtimesById.get(rawRelayId) ?? group?.landingRuntime;
      const relayThrough = topologyModel.legacyEdges.filter((e) => e.relayNodeId === rawRelayId);
      const directSelf = topologyModel.twoHopEdges.filter((e) => hostIndex.hostIdOf(e.landingId) === hostId);
      if (!rt && relayThrough.length === 0 && directSelf.length === 0) return null;
      const name = nodeTitle(rawRelayId);
      const status = hostStatusBadge(group?.runtimes ?? (rt ? [rt] : []));
      const destCount = new Set(relayThrough.map((e) => e.landingId)).size;
      return {
        heading: `固定中转枢纽：${name}`,
        badge: status.label,
        badgeTone: status.tone as "good" | "warning" | "bad" | "muted",
        summary:
          directSelf.length > 0
            ? `${name} 当前是 ${directSelf.length} 条双跳代理的出口，也是 ${relayThrough.length} 条线路的固定中转节点（通往 ${destCount} 个固定出口）。`
            : `${name} 当前作为固定单中转，转发 ${relayThrough.length} 条线路至 ${destCount} 个固定出口。`,
        directRoutes: directSelf,
        relayRoutes: relayThrough,
        pooledPaths: [] as FullPathStatus[],
        entryRuntime: group?.entryRuntime,
        landingRuntime: rt,
        poolView: undefined as RelayPoolView | undefined,
      };
    }
    if (selection.kind === "pool") {
      const pool = allInventoryPools.find((p) => p.id === selection.id);
      if (!pool) return null;
      const poolPaths = topologyModel.allFullPaths.filter((p) => p.poolId === selection.id);
      const boundRoutes = inventory.routes.filter((r) => r.relayPoolId === selection.id);
      const enabledBound = boundRoutes.filter((r) => r.enabled);
      const blockedBoundCount = enabledBound.filter(
        (r) => (r.activeRelayIds ? r.activeRelayIds.length : r.activeRelays ?? 0) === 0,
      ).length;
      const allBlocked = enabledBound.length > 0 && blockedBoundCount === enabledBound.length;
      const name = privacy.poolName(pool.id, pool.name);
      return {
        heading: `中转池：${name}`,
        badge:
          boundRoutes.length === 0
            ? "当前未绑定三跳代理"
            : allBlocked
              ? "池空阻断"
              : blockedBoundCount > 0
                ? `${boundRoutes.length} 条三跳代理 · ${blockedBoundCount} 条受阻`
                : `${boundRoutes.length} 条三跳代理`,
        badgeTone: (boundRoutes.length === 0
          ? "muted"
          : allBlocked
            ? "bad"
            : blockedBoundCount > 0
              ? "warning"
              : "good") as "good" | "warning" | "bad" | "muted",
        summary:
          boundRoutes.length === 0
            ? `中转池「${name}」当前没有已绑定的三跳代理，因此未在拓扑流向中连线；可在「高级管理」查看成员或在「新增线路」时选用。`
            : `中转池「${name}」共绑定 ${boundRoutes.length} 条三跳代理、配置 ${pool.members.length} 个成员。${
                allBlocked
                  ? "当前全部启用线路均无可用候选（按安全策略阻断，不回退直连）。"
                  : blockedBoundCount > 0
                    ? `其中 ${blockedBoundCount} 条启用线路暂无可用候选（受阻，不回退直连），其余线路按已准入候选运行。`
                    : ""
              }`,
        directRoutes: [] as TopologyTwoHopEdge[],
        relayRoutes: [] as typeof topologyModel.legacyEdges,
        pooledPaths: poolPaths,
        entryRuntime: undefined as Runtime | undefined,
        landingRuntime: undefined as Runtime | undefined,
        poolView: pool,
      };
    }
    if (selection.kind === "member") {
      const pool = allInventoryPools.find((p) => p.id === selection.poolId);
      const member = pool?.members.find((m) => m.nodeId === selection.nodeId);
      if (!pool || !member) return null;
      const memberPaths = topologyModel.allFullPaths.filter(
        (p) => p.poolId === selection.poolId && p.relayNodeId === selection.nodeId,
      );
      const name = nodeTitle(selection.nodeId);
      const poolLabel = privacy.poolName(pool.id, pool.name);
      return {
        heading: `池成员：${name}（属于 ${poolLabel}）`,
        badge: member.drained ? "已排空" : member.nodeSuspended ? "节点暂停" : member.runtimeReady ? "成员就绪" : "成员未就绪",
        badgeTone: (member.drained || member.nodeSuspended ? "warning" : member.runtimeReady ? "good" : "muted") as
          | "good"
          | "warning"
          | "bad"
          | "muted",
        summary: `期望配置：${member.drained ? "成员已排空" : "参与选路"} · 节点回执：${member.runtimeReady ? "已就绪" : "未就绪"} · 涉及 ${memberPaths.length} 条完整三跳路径。实时上下行按整池线路测量，不代表单个中转成员的独立流量。`,
        directRoutes: [] as TopologyTwoHopEdge[],
        relayRoutes: [] as typeof topologyModel.legacyEdges,
        pooledPaths: memberPaths,
        entryRuntime: undefined as Runtime | undefined,
        landingRuntime: inventory.runtimes.find((r) => r.id === selection.nodeId),
        poolView: pool,
      };
    }
    return null;
  }, [allInventoryPools, focusedGroup, hostIndex, inventory.availability, inventory.routes, inventory.runtimes, missingSelectedChain, nodeTitle, now, privacy, selectedChain, selection, topologyModel.allFullPaths, topologyModel.legacyEdges, topologyModel.twoHopEdges]);

  // Execute Overview -> Topology focus transfer, falling back to topology <h2> if target is missing
  useEffect(() => {
    if (!pendingFocusRef.current || selection !== focusRequest?.selection) return;
    const target = pendingFocusRef.current;
    pendingFocusRef.current = null;
    if (target === "focus" && focusContent && focusHeadingRef.current) {
      focusHeadingRef.current.focus();
    } else {
      topologyHeadingRef.current?.focus();
    }
  }, [focusContent, focusRequest, selection]);

  const hoverSummaryText = useMemo(() => {
    if (focusContent) return focusContent.summary;
    if (hovered?.kind === "entry") {
      return `入口 ${nodeTitle(hovered.id)}：点击可固定查看完整转发路线与状态。`;
    }
    if (hovered?.kind === "landing") {
      return `落地 ${nodeTitle(hovered.id)}，点击查看详情。`;
    }
    if (hovered?.kind === "legacy-relay") {
      return `固定中转枢纽 ${nodeTitle(normalizeLegacyRelayId(hovered.id))}：点击可查看同机落地和经此中转的路径。`;
    }
    if (hovered?.kind === "pool") {
      const pool = allInventoryPools.find((p) => p.id === hovered.id);
      return `动态中转池「${privacy.poolName(hovered.id, pool?.name ?? hovered.id)}」：点击可查看成员状态与各条完整路径。`;
    }
    if (hovered?.kind === "member") {
      return `池成员 ${nodeTitle(hovered.nodeId)}：点击可查看路径状态（实时上下行按整池线路测量，不代表单成员独立流量）。`;
    }
    if (filter === "relay") {
      return `当前高亮 ${summary.fixedRelayRouteCount} 条固定中转线路。`;
    }
    if (filter === "pooled") {
      return `当前高亮 ${summary.pooledRouteCount} 条使用中转池的三跳代理（共 ${summary.activePoolCount} 个在用中转池）。`;
    }
    if (filter === "direct") {
      return `当前高亮 ${summary.directRouteCount} 条双跳代理。`;
    }
    if (summary.totalRouteCount === 0) {
      return "当前尚未配置转发线路；已有主机列于下方，点击顶部「新增线路」即可创建第一条线路。";
    }
    const parts: string[] = [`共 ${summary.totalRouteCount} 条转发线路`];
    if (summary.directRouteCount > 0) parts.push(`${summary.directRouteCount} 条双跳代理`);
    if (summary.fixedRelayRouteCount > 0) parts.push(`${summary.fixedRelayRouteCount} 条固定中转`);
    if (summary.pooledRouteCount > 0) parts.push(`${summary.pooledRouteCount} 条三跳代理`);
    return `点击或悬停任意节点即可高亮其完整走向（从哪进 → 经过哪里 → 到哪出）。当前${parts.join("，")}。`;
  }, [allInventoryPools, filter, focusContent, hovered, nodeTitle, privacy, summary]);

  const trafficPill = useMemo(() => {
    const t = summary.traffic;
    if (t.state === "active") {
      const rateParts: string[] = [];
      if (t.uploadBytesPerSec > 0) rateParts.push(`↑ ${formatTrafficRate(t.uploadBytesPerSec)}`);
      if (t.downloadBytesPerSec > 0) rateParts.push(`↓ ${formatTrafficRate(t.downloadBytesPerSec)}`);
      return {
        tone: "live" as const,
        text: `已采样上下行 · ${rateParts.join(" · ")}`,
      };
    }
    if (t.state === "idle") {
      return { tone: "idle" as const, text: "已采样上下行 · 当前空闲" };
    }
    if (t.state === "waiting") {
      return { tone: "waiting" as const, text: "已采样上下行 · 等待下次采样" };
    }
    if (t.state === "stale") {
      return { tone: "stale" as const, text: "已采样上下行 · 采样已过期" };
    }
    if (t.state === "unattributable") {
      return { tone: "muted" as const, text: "已采样上下行 · 分流仅展示线路级" };
    }
    return { tone: "muted" as const, text: "已采样上下行 · 暂无可用采样" };
  }, [summary.traffic]);

  const directLatencyTrends = useMemo(() => {
    if (!focusContent || focusContent.directRoutes.length === 0) return [];
    const byProbeKey = new Map<
      string,
      {
        probeKey: string;
        entryId: string;
        landingId: string;
        isIpv4Split: boolean;
        routeCount: number;
        latency: RouteLatency;
      }
    >();
    for (const edge of focusContent.directRoutes) {
      if (!edge.latency || !edge.latencyProbeKey) continue;
      if (!hasDisplayableLatencyTrend(edge.latency, latencyFailed)) continue;
      const existing = byProbeKey.get(edge.latencyProbeKey);
      if (existing) {
        existing.routeCount += 1;
        existing.isIpv4Split = existing.isIpv4Split || edge.isIpv4Split;
      } else {
        byProbeKey.set(edge.latencyProbeKey, {
          probeKey: edge.latencyProbeKey,
          entryId: edge.entryId,
          landingId: edge.landingId,
          isIpv4Split: edge.isIpv4Split,
          routeCount: 1,
          latency: edge.latency,
        });
      }
    }
    return [...byProbeKey.values()];
  }, [focusContent, latencyFailed]);

  const directTrendPairCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of directLatencyTrends) {
      const pairKey = `${item.entryId}->${item.landingId}`;
      counts.set(pairKey, (counts.get(pairKey) ?? 0) + 1);
    }
    return counts;
  }, [directLatencyTrends]);

  const pooledLegLatencyTrends = useMemo(() => {
    if (!focusContent || focusContent.pooledPaths.length === 0) return [];
    type PooledLegTrendEntry = {
      leg: 1 | 2;
      probeKey: string;
      fromId: string;
      toId: string;
      routeIds: Set<string>;
      latency: RouteLatency;
    };
    const byLegAndKey = new Map<string, PooledLegTrendEntry>();
    const record = (leg: 1 | 2, probeKey: string | undefined, fromId: string, toId: string, routeId: string, lat: RouteLatency | undefined) => {
      if (!lat || !probeKey) return;
      if (!hasDisplayableLatencyTrend(lat, latencyFailed)) return;
      const mapKey = `${leg}:${probeKey}`;
      const existing = byLegAndKey.get(mapKey);
      if (existing) {
        existing.routeIds.add(routeId);
      } else {
        byLegAndKey.set(mapKey, {
          leg,
          probeKey,
          fromId,
          toId,
          routeIds: new Set([routeId]),
          latency: lat,
        });
      }
    };
    for (const path of focusContent.pooledPaths) {
      record(1, path.leg1ProbeKey, path.entryId, path.relayNodeId, path.route.id, path.leg1Latency);
      record(2, path.leg2ProbeKey, path.relayNodeId, path.egressId, path.route.id, path.leg2Latency);
    }
    return [...byLegAndKey.values()]
      .sort((a, b) => a.leg - b.leg)
      .map((item) => ({
        leg: item.leg,
        probeKey: item.probeKey,
        fromId: item.fromId,
        toId: item.toId,
        routeCount: item.routeIds.size,
        latency: item.latency,
      }));
  }, [focusContent, latencyFailed]);

  const pooledTrendPairCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of pooledLegLatencyTrends) {
      const pairKey = `${item.leg}:${item.fromId}->${item.toId}`;
      counts.set(pairKey, (counts.get(pairKey) ?? 0) + 1);
    }
    return counts;
  }, [pooledLegLatencyTrends]);

  const pooledFocusRouteRates = useMemo(() => {
    if (!focusContent || selection?.kind === "member" || focusContent.pooledPaths.length === 0) return [];
    const seen = new Set<string>();
    const items: Array<{ routeId: string; entryId: string; egressId: string; badge: { text: string; state: "active" | "muted" } }> = [];
    for (const path of focusContent.pooledPaths) {
      if (seen.has(path.route.id)) continue;
      seen.add(path.route.id);
      const badge = formatRouteTrafficBadge(resolvedRouteTraffic.get(path.route.id));
      if (!badge) continue;
      items.push({
        routeId: path.route.id,
        entryId: path.entryId,
        egressId: path.egressId,
        badge,
      });
    }
    return items;
  }, [focusContent, resolvedRouteTraffic, selection?.kind]);

  const isMemberVisualFocus = visualFocus?.kind === "member";

  return (
    <section className="gl-topology-section gl-corridor-topology" aria-label="交互式线路拓扑图">
      {/* Top Bar: Title + Real-Time Traffic Status + Motion Pause/Resume */}
      <div className="gl-corridor-topbar">
        <div className="gl-corridor-title-block">
          <div className="gl-corridor-title-row">
            <h2 ref={topologyHeadingRef} tabIndex={-1}>
              线路拓扑
            </h2>
            <span className="gl-corridor-pill" data-tone={trafficPill.tone} data-traffic-state={summary.traffic.state}>
              {trafficPill.text}
            </span>
          </div>
        </div>

        <div className="gl-corridor-actions">
          <Button
            type="button"
            variant={!flowPaused && !prefersReducedMotion ? "default" : "outline"}
            className="gl-corridor-flow-btn"
            aria-pressed={!flowPaused && !prefersReducedMotion}
            disabled={prefersReducedMotion}
            title={
              prefersReducedMotion
                ? "系统已开启「减少动态效果」，已停用实时流向动效"
                : flowPaused
                  ? "恢复按真实上下行速率驱动的流向光点动效"
                  : "暂停实时流向光点动效（不影响实时速率读数）"
            }
            onClick={() => setFlowPaused((prev) => !prev)}
          >
            {!flowPaused && !prefersReducedMotion ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            {prefersReducedMotion ? "已按减少动态停用" : flowPaused ? "恢复实时动效" : "暂停实时动效"}
          </Button>
        </div>
      </div>

      {/* 3-Card Concise KPI Strip (100% inventory-driven) */}
      <div className="gl-corridor-kpis" aria-label="拓扑总览统计">
        <div className="gl-corridor-kpi">
          <span className="gl-corridor-kpi-label">节点主机</span>
          <strong className="gl-corridor-kpi-value">{summary.uniqueHostCount} 台主机</strong>
          <span className="gl-corridor-kpi-sub">
            {summary.activeHostCount} 台已连线{summary.idleHostCount > 0 ? ` · ${summary.idleHostCount} 台未连线` : ""}
          </span>
        </div>

        <div className="gl-corridor-kpi">
          <span className="gl-corridor-kpi-label">双跳代理</span>
          <strong className="gl-corridor-kpi-value">{summary.directRouteCount} 条双跳代理</strong>
          <span className="gl-corridor-kpi-sub">
            {summary.directRouteCount > 0 ? "入口 → 出口" : "当前未配置双跳代理"}
          </span>
        </div>

        <div className="gl-corridor-kpi">
          <span className="gl-corridor-kpi-label">三跳代理</span>
          <strong className="gl-corridor-kpi-value">{summary.pooledRouteCount} 条三跳代理</strong>
          <span className="gl-corridor-kpi-sub">
            {summary.pooledRouteCount > 0
              ? `分布在 ${summary.activePoolCount} 个在用中转池${summary.blockedPooledRouteCount > 0 ? ` · ${summary.blockedPooledRouteCount} 条池空阻断` : ""}`
              : "当前未配置三跳代理"}
          </span>
        </div>
      </div>

      {/* Main Stage Card: Filter Bar + Legend + Horizontal Corridor SVG + Bottom Quiet Dock */}
      <div className="gl-corridor-stage">
        <div className="gl-corridor-stage-bar">
          <div className="gl-segment gl-corridor-filters" role="group" aria-label="按流向类型高亮筛选">
            <button
              type="button"
              aria-pressed={filter === "all"}
              onClick={() => {
                setFilter("all");
                setSelection(null);
              }}
            >
              全部线路（{summary.totalRouteCount}）
            </button>
            {summary.fixedRelayRouteCount > 0 ? (
              <button
                type="button"
                aria-pressed={filter === "relay"}
                onClick={() => {
                  setFilter("relay");
                  setSelection(null);
                }}
              >
                固定中转（{summary.fixedRelayRouteCount}）
              </button>
            ) : null}
            {summary.pooledRouteCount > 0 ? (
              <button
                type="button"
                aria-pressed={filter === "pooled"}
                onClick={() => {
                  setFilter("pooled");
                  setSelection(null);
                }}
              >
                三跳代理（{summary.pooledRouteCount}）
              </button>
            ) : null}
            {summary.directRouteCount > 0 ? (
              <button
                type="button"
                aria-pressed={filter === "direct"}
                onClick={() => {
                  setFilter("direct");
                  setSelection(null);
                }}
              >
                双跳代理（{summary.directRouteCount}）
              </button>
            ) : null}
          </div>

          <div className="gl-corridor-legend" aria-label="图例">
            {summary.fixedRelayRouteCount > 0 ? (
              <span className="gl-corridor-legend-item">
                <span className="gl-corridor-swatch-line" data-tone="relay" />
                固定中转
              </span>
            ) : null}
            {summary.pooledRouteCount > 0 ? (
              <span className="gl-corridor-legend-item">
                <span className="gl-corridor-swatch-line" data-tone="pooled" />
                三跳代理
              </span>
            ) : null}
            {summary.directRouteCount > 0 ? (
              <span className="gl-corridor-legend-item">
                <span className="gl-corridor-swatch-line" data-tone="direct" />
                双跳代理
              </span>
            ) : null}
            {corridors.some((c) => c.paths.some((p) => p.tone === "blocked")) ? (
              <span className="gl-corridor-legend-item">
                <span className="gl-corridor-swatch-line" data-tone="blocked" />
                池空阻断 / 不可用
              </span>
            ) : null}
            {corridors.some(
              (c) =>
                c.paths.some((p) => p.tone === "warning" || p.badge?.tone === "warning" || p.partial) ||
                c.directBadge?.tone === "warning",
            ) ? (
              <span className="gl-corridor-legend-item">
                <span className="gl-corridor-swatch-line" data-tone="warning" />
                部分受阻 / 待核验
              </span>
            ) : null}
            <span className="gl-corridor-legend-item">
              <span className="gl-corridor-swatch-dot" data-direction="upload" />
              上传（入口 → 出口）
            </span>
            <span className="gl-corridor-legend-item">
              <span className="gl-corridor-swatch-dot" data-direction="download" />
              下载（出口 → 入口）
            </span>
          </div>
        </div>

        {dragFeedback ? (
          <div className="gl-topo-drag-feedback" role="status" aria-live="polite">
            <span>
              {dragFeedback.kind === "pool-changed"
                ? "目标中转池已变动，已取消本次拖放。"
                : `「${nodeName(dragFeedback.nodeId)}」已在「${privacy.poolName(dragFeedback.poolId, dragFeedback.fallbackPoolName)}」中，不可重复添加。`}
            </span>
            <button
              type="button"
              className="gl-icon-button"
              aria-label="关闭拖放提示"
              onClick={() => setDragFeedback(null)}
            >
              <X />
            </button>
          </div>
        ) : null}

        {/* SVG Horizontal Corridors */}
        {corridors.length === 0 ? (
          <div className="gl-empty gl-corridor-empty">
            <h3>暂无可绘制的转发路径</h3>
            <p>
              {summary.uniqueHostCount === 0
                ? "当前尚无已登记的节点主机。"
                : "当前尚未配置转发线路；下方已列出所有可用主机，点击顶部「新增线路」即可创建第一条线路。"}
            </p>
          </div>
        ) : (
          <div className="gl-corridor-content">
          <div ref={canvasRef} className="gl-topology-canvas gl-corridor-canvas">
            <svg
              ref={svgRef}
              className="gl-topology-svg gl-corridor-svg"
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              role="group"
              aria-label={`线路流向拓扑图：${summary.uniqueHostCount} 台主机，${summary.totalRouteCount} 条转发线路`}
              onClick={() => {
                if (Date.now() - lastDragEndedAtRef.current < 120) return;
                if (selection) setSelection(null);
              }}
            >
              <defs>
                {(
                  [
                    ["direct", "var(--gl-topo-direct, #0284c7)"],
                    ["relay", "var(--gl-topo-relay, #0d9488)"],
                    ["pooled", "var(--gl-topo-pooled, #6366f1)"],
                    ["warning", "var(--gl-warning, #d97706)"],
                    ["blocked", "var(--destructive, #dc2626)"],
                    ["muted", "var(--gl-muted, #64748b)"],
                  ] as const
                ).map(([tone, fill]) => (
                  <marker
                    key={tone}
                    id={`${svgId}-arrow-${tone}`}
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6.5"
                    markerHeight="6.5"
                    orient="auto"
                  >
                    <path d="M1,1.5 L8.5,5 L1,8.5 Z" fill={fill} />
                  </marker>
                ))}
                {/* Clip paths for long node names */}
                {corridors.flatMap((c) => [
                  ...c.entries.map((entry) => {
                    const compactRef = Boolean(entry.isHostRef && !entry.sublabel && !entry.rightLabel);
                    const refH = compactRef ? Math.min(entry.height, 34) : entry.height;
                    const refY = compactRef ? Math.round(entry.y + (entry.height - refH) / 2) : entry.y;
                    return (
                      <clipPath key={`clip-${entry.key}`} id={`${svgId}-clip-${entry.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`}>
                        <rect
                          x={entry.x + 24}
                          y={refY + 2}
                          width={entry.width - (entry.isHostRef ? 82 : entry.rightLabel ? 104 : 36)}
                          height={refH - 4}
                        />
                      </clipPath>
                    );
                  }),
                  ...(c.hub
                    ? [
                        <clipPath key={`clip-hub-${c.hub.id}`} id={`${svgId}-clip-hub-${c.hub.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`}>
                          <rect x={c.hub.x + 14} y={c.hub.y + 42} width={c.hub.width - 28} height={32} />
                        </clipPath>,
                      ]
                    : []),
                  ...c.exits.map((ex) => {
                    const compactExitRef = Boolean(ex.isHostRef && !ex.sameHostDirectOut);
                    const refH = 48 + (ex.landingMembers?.length ?? 0) * CORRIDOR_LANDING_MEMBER_ROW_HEIGHT;
                    const refY = Math.round(ex.y + (ex.height - refH) / 2);
                    return (
                      <clipPath key={`clip-${ex.key}`} id={`${svgId}-clip-${ex.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`}>
                        <rect
                          x={ex.x + (compactExitRef ? 22 : 12)}
                          y={compactExitRef ? refY + 2 : ex.y + 34}
                          width={ex.width - (compactExitRef ? 34 : 24)}
                          height={compactExitRef ? 24 : 28}
                        />
                      </clipPath>
                    );
                  }),
                ])}
              </defs>

              {/* Column Guide Header */}
              <g className="gl-corridor-col-guides" aria-hidden="true">
                <rect x={20} y={6} width={328} height={36} rx={9} className="gl-corridor-guide-box" />
                <text x={36} y={29} className="gl-corridor-guide-text">
                  ① 从哪进 · 入口
                </text>

                <rect x={430} y={6} width={444} height={36} rx={9} className="gl-corridor-guide-box" />
                <text x={446} y={29} className="gl-corridor-guide-text">
                  ② 代理路径
                </text>

                <rect x={1012} y={6} width={328} height={36} rx={9} className="gl-corridor-guide-box" />
                <text x={1028} y={29} className="gl-corridor-guide-text">
                  ③ 到哪出 · 固定出口
                </text>

                <line x1={378} y1={48} x2={378} y2={layout.height - 8} className="gl-corridor-col-divider" />
                <line x1={946} y1={48} x2={946} y2={layout.height - 8} className="gl-corridor-col-divider" />
              </g>

              {/* Corridor Bands */}
              {corridors.map((corridor) => (
                <g key={corridor.id} className="gl-corridor-band" data-corridor-kind={corridor.kind}>
                  <rect
                    x={corridor.x}
                    y={corridor.y}
                    width={corridor.width}
                    height={corridor.height}
                    rx={14}
                    className="gl-corridor-frame"
                  />
                  <rect
                    x={corridor.x + 1}
                    y={corridor.y + 1}
                    width={corridor.width - 2}
                    height={4}
                    rx={2}
                    className="gl-corridor-frame-accent"
                  />
                  <text x={corridor.x + 18} y={corridor.y + 25} className="gl-corridor-band-title">
                    {truncateSvgText(corridor.title, 360, 13)}
                  </text>
                  <text
                    x={corridor.x + 18 + Math.min(370, Math.ceil(estimateSvgTextWidth(corridor.title, 13) + 16))}
                    y={corridor.y + 25}
                    className="gl-corridor-band-sub"
                  >
                    {truncateSvgText(corridor.subtitle, corridor.headerBadge ? 540 : 880, 12)}
                  </text>

                  {/* Optional right-aligned corridor status badge (e.g. pending legacy cutover observability) */}
                  {corridor.headerBadge ? (() => {
                    const hb = corridor.headerBadge;
                    const hbW = Math.min(360, Math.max(96, Math.ceil(estimateSvgTextWidth(hb.text, 10.5) + 22)));
                    const hbX = corridor.x + corridor.width - hbW - 16;
                    const hbY = corridor.y + 10;
                    return (
                      <g
                        className="gl-corridor-inline-badge gl-corridor-header-badge"
                        data-tone={hb.tone}
                        pointerEvents="none"
                      >
                        <rect x={hbX} y={hbY} width={hbW} height={22} rx={11} />
                        <text x={hbX + hbW / 2} y={hbY + 14.5} textAnchor="middle">
                          {truncateSvgText(hb.text, hbW - 14, 10.5)}
                        </text>
                      </g>
                    );
                  })() : null}

                  {/* Corridor-local entry group frame + contextual "＋ 添加入口" trigger */}
                  {corridor.entryGroup ? (() => {
                    const eg = corridor.entryGroup;
                    const addBtnW = 86;
                    const addBtnH = 22;
                    const addBtnX = eg.x + eg.width - addBtnW - 8;
                    const addBtnY = eg.y + 6;
                    const groupExit = corridor.exits.some((exit) => inventory.landingGroups?.some((group) => group.id === exit.landingId));
                    const addBtnDisabled = !canAddEntry || groupExit;
                    const triggerAddEntry = () => {
                      if (addBtnDisabled || !onAddEntryToCorridor) return;
                      onAddEntryToCorridor(buildCorridorAddEntryPreset(corridor, inventory, names));
                    };
                    const addBtnTitle = groupExit ? "在落地组管理中新增组线路" : disabled
                      ? "当前为只读模式，无法添加入口"
                      : inventory.accounts.length === 0
                        ? "当前暂无可用账户，请先新增账户"
                        : !onAddEntryToCorridor
                          ? "当前视图未接入新增线路画布"
                          : `向「${corridor.title}」打开添加入口草稿（保存前不会写入）`;
                    return (
                      <g className="gl-corridor-entry-group-wrap">
                        <rect
                          x={eg.x}
                          y={eg.y}
                          width={eg.width}
                          height={eg.height}
                          rx={11}
                          className="gl-corridor-entry-group"
                          data-tone={eg.tone}
                        />
                        <text x={eg.x + 12} y={eg.y + 21} className="gl-corridor-entry-group-label" data-tone={eg.tone}>
                          {truncateSvgText(eg.label, eg.width - addBtnW - 28, 11)}
                        </text>
                        <g
                          className="gl-corridor-add-entry-btn"
                          data-corridor-action="add-entry"
                          data-corridor-id={corridor.id}
                          data-tone={eg.tone}
                          data-disabled={addBtnDisabled ? "true" : undefined}
                          role="button"
                          tabIndex={addBtnDisabled ? -1 : 0}
                          aria-disabled={addBtnDisabled}
                          aria-label={`向 ${corridor.title} 添加入口`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            triggerAddEntry();
                          }}
                          onKeyDown={(ev) => {
                            if (addBtnDisabled) return;
                            ev.stopPropagation();
                            handleSvgActivate(ev, triggerAddEntry);
                          }}
                        >
                          <title>{addBtnTitle}</title>
                          <rect x={addBtnX} y={addBtnY} width={addBtnW} height={addBtnH} rx={7} className="gl-corridor-add-entry-box" />
                          <text x={addBtnX + addBtnW / 2} y={addBtnY + 14.5} textAnchor="middle" className="gl-corridor-add-entry-text">
                            ＋ 添加入口
                          </text>
                        </g>
                      </g>
                    );
                  })() : null}

                  {/* Paths */}
                  {corridor.paths.map((edge) => {
                    const matched = isPathMatched(edge);
                    return (
                      <path
                        key={edge.id}
                        ref={(node) => {
                          if (node) pathElMapRef.current.set(edge.id, node);
                          else pathElMapRef.current.delete(edge.id);
                        }}
                        d={edge.d}
                        className="gl-corridor-path"
                        data-path-id={edge.id}
                        data-path-kind={edge.kind}
                        data-path-segment={edge.segment}
                        data-tone={edge.tone}
                        data-partial={edge.partial ? "true" : undefined}
                        data-flow-eligible={edge.flowEligible ? "true" : "false"}
                        data-traffic-state={edge.traffic.state}
                        data-blocked={edge.tone === "blocked" ? "true" : undefined}
                        data-dimmed={(isFilteringOrFocused && !matched) || undefined}
                        data-highlighted={(isFilteringOrFocused && matched && edge.flowEligible) || undefined}
                        strokeDasharray={edge.dashed ? "6 4" : undefined}
                        markerEnd={edge.arrowEnd ? markerForTone(edge.tone, svgId) : undefined}
                      />
                    );
                  })}

                  {/* Direct center highway badge */}
                  {corridor.directBadge ? (() => {
                    const b = corridor.directBadge;
                    const w = b.width ?? Math.max(96, Math.ceil(estimateSvgTextWidth(b.text, 11.5) + 26));
                    const anyPathMatched = corridor.paths.some(isPathMatched);
                    return (
                      <g
                        className="gl-corridor-inline-badge"
                        data-tone={b.tone}
                        data-partial={b.partial ? "true" : undefined}
                        data-dimmed={(isFilteringOrFocused && !anyPathMatched) || undefined}
                        pointerEvents="none"
                      >
                        <rect x={b.x - w / 2} y={b.y - 12} width={w} height={24} rx={12} />
                        <text x={b.x} y={b.y + 4} textAnchor="middle">
                          {b.text}
                        </text>
                      </g>
                    );
                  })() : null}

                  {/* Path branch count badges */}
                  {corridor.paths
                    .filter((p) => Boolean(p.badge))
                    .map((p) => {
                      const b = p.badge!;
                      const w = Math.max(54, Math.ceil(estimateSvgTextWidth(b.text, 11) + 20));
                      const matched = isPathMatched(p);
                      return (
                        <g
                          key={`badge-${p.id}`}
                          className="gl-corridor-inline-badge"
                          data-tone={b.tone}
                          data-dimmed={(isFilteringOrFocused && !matched) || undefined}
                          pointerEvents="none"
                        >
                          <rect x={b.x - w / 2} y={b.y - 11} width={w} height={22} rx={11} />
                          <text x={b.x} y={b.y + 4} textAnchor="middle">
                            {b.text}
                          </text>
                        </g>
                      );
                    })}

                  {/* Real-Time Directional Traffic Particles ONLY on attributable paths with fresh positive rates */}
                  {particleTracks
                    .filter((t) => corridor.paths.some((p) => p.id === t.pathId))
                    .map((track) => {
                      const matched = isPathMatched(track.path);
                      const memberUnsplit = isMemberVisualFocus && track.kind === "pooled";
                      const initialT = track.direction === "upload" ? track.phase : 1 - track.phase;
                      const fallback = samplePathFallback(track.d, initialT);
                      return (
                        <g
                          key={track.key}
                          className="gl-topo-flow-particle"
                          data-path-id={track.pathId}
                          data-flow-kind={track.kind}
                          data-flow-direction={track.direction}
                          data-tone={track.tone}
                          data-member-unsplit={memberUnsplit ? "true" : undefined}
                          data-dimmed={((isFilteringOrFocused && !matched) || memberUnsplit) || undefined}
                          pointerEvents="none"
                        >
                          <circle
                            ref={(el) => {
                              if (el) {
                                const prev = particleDomRef.current.get(track.key) ?? { halo: null, tail: null, head: null };
                                prev.halo = el;
                                particleDomRef.current.set(track.key, prev);
                              } else {
                                const prev = particleDomRef.current.get(track.key);
                                if (prev) {
                                  prev.halo = null;
                                  if (!prev.halo && !prev.tail && !prev.head) particleDomRef.current.delete(track.key);
                                }
                              }
                            }}
                            cx={fallback.x}
                            cy={fallback.y}
                            r={7.5}
                            className="gl-flow-dot-halo"
                          />
                          <circle
                            ref={(el) => {
                              if (el) {
                                const prev = particleDomRef.current.get(track.key) ?? { halo: null, tail: null, head: null };
                                prev.tail = el;
                                particleDomRef.current.set(track.key, prev);
                              } else {
                                const prev = particleDomRef.current.get(track.key);
                                if (prev) {
                                  prev.tail = null;
                                  if (!prev.halo && !prev.tail && !prev.head) particleDomRef.current.delete(track.key);
                                }
                              }
                            }}
                            cx={fallback.x}
                            cy={fallback.y}
                            r={2.2}
                            className="gl-flow-dot-tail"
                          />
                          <circle
                            ref={(el) => {
                              if (el) {
                                const prev = particleDomRef.current.get(track.key) ?? { halo: null, tail: null, head: null };
                                prev.head = el;
                                particleDomRef.current.set(track.key, prev);
                              } else {
                                const prev = particleDomRef.current.get(track.key);
                                if (prev) {
                                  prev.head = null;
                                  if (!prev.halo && !prev.tail && !prev.head) particleDomRef.current.delete(track.key);
                                }
                              }
                            }}
                            cx={fallback.x}
                            cy={fallback.y}
                            r={4}
                            className="gl-flow-dot-head"
                          />
                        </g>
                      );
                    })}

                  {/* Left Entry Cards (primary card or compact same-node reference) */}
                  {corridor.entries.map((entry: CorridorEntryCard) => {
                    const directSelected = selection?.kind === "entry" && selection.id === entry.entryId;
                    const sameHostSelected = Boolean(selectedHostId && entry.hostId === selectedHostId);
                    const selected = directSelected || sameHostSelected;
                    const matchesChain = !selectedChain || selectedChain.corridorId === corridor.id;
                    const matched = !isFilteringOrFocused || matchesChain && matchedCorridorSet.entryMatch.has(entry.entryId);
                    const clipId = `${svgId}-clip-${entry.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
                    const singleLine = !entry.sublabel;
                    const entryDisplayName = nodeTitle(entry.hostId, entry.name);
                    const cy = entry.y + entry.height / 2;
                    const isRef = Boolean(entry.isHostRef);
                    const compactRef = isRef && !entry.sublabel && !entry.rightLabel;
                    const refH = compactRef ? Math.min(entry.height, 34) : entry.height;
                    const refY = compactRef ? Math.round(cy - refH / 2) : entry.y;
                    const refTagText = "同节点";
                    const refTagW = 46;
                    return (
                      <g
                        key={entry.key}
                        className={`gl-corridor-node gl-topo-card${isRef ? " gl-corridor-host-ref" : ""}`}
                        data-node-kind="entry"
                        data-node-id={entry.entryId}
                        data-host-id={entry.hostId}
                        data-host-ref={isRef ? "true" : undefined}
                        data-tone={entry.tone}
                        data-selected={selected || undefined}
                        data-dimmed={!matched || undefined}
                        role="button"
                        tabIndex={0}
                        aria-pressed={directSelected}
                        aria-label={`入口 ${entry.name}${isRef ? "（同节点引用）" : ""}${entry.sublabel ? ` · ${entry.sublabel}` : ""}`}
                        onMouseEnter={() => setHovered({ kind: "entry", id: entry.entryId })}
                        onMouseLeave={() => setHovered((prev) => (prev?.kind === "entry" && prev.id === entry.entryId ? null : prev))}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          togglePointerSelection({ kind: "entry", id: entry.entryId });
                        }}
                        onKeyDown={(ev) => handleSvgActivate(ev, () => toggleSelection({ kind: "entry", id: entry.entryId }))}
                      >
                        <title>{isRef ? `${entryDisplayName}（同节点入口引用${entry.sublabel ? ` · ${entry.sublabel}` : ""}）` : entryDisplayName}</title>
                        {isRef ? (
                          <>
                            <rect
                              x={entry.x}
                              y={refY}
                              width={entry.width}
                              height={refH}
                              rx={8}
                              className="gl-corridor-ref-box"
                              data-tone={entry.tone}
                            />
                            <circle
                              cx={entry.x + 14}
                              cy={compactRef ? cy : refY + 14}
                              r={3.4}
                              className="gl-corridor-status-dot"
                              data-tone={entry.suspended ? "warning" : entry.ready ? "good" : "muted"}
                            />
                            <text
                              x={entry.x + 25}
                              y={compactRef ? cy + 4 : refY + 17.5}
                              clipPath={`url(#${clipId})`}
                              className="gl-corridor-ref-title gl-topo-card-title"
                            >
                              {truncateSvgText(entryDisplayName, entry.width - refTagW - 40, 12)}
                            </text>
                            <rect
                              x={entry.x + entry.width - refTagW - 10}
                              y={compactRef ? Math.round(cy - 9) : refY + 5}
                              width={refTagW}
                              height={17}
                              rx={8.5}
                              className="gl-corridor-ref-tag"
                              data-tone={entry.tone}
                            />
                            <text
                              x={entry.x + entry.width - refTagW / 2 - 10}
                              y={compactRef ? cy + 3.5 : refY + 16.5}
                              textAnchor="middle"
                              className="gl-corridor-ref-tag-text"
                              data-tone={entry.tone}
                            >
                              {refTagText}
                            </text>
                            {!compactRef && entry.sublabel ? (
                              <text x={entry.x + 25} y={refY + 32.5} className="gl-corridor-node-sub">
                                {truncateSvgText(entry.sublabel, entry.width - (entry.rightLabel ? 104 : 38), 10)}
                              </text>
                            ) : null}
                            {!compactRef && entry.rightLabel ? (
                              <text
                                x={entry.x + entry.width - 10}
                                y={refY + 32.5}
                                textAnchor="end"
                                className="gl-corridor-node-sub"
                              >
                                {entry.rightLabel}
                              </text>
                            ) : null}
                          </>
                        ) : (
                          <>
                            <rect
                              x={entry.x}
                              y={entry.y}
                              width={entry.width}
                              height={entry.height}
                              rx={9}
                              className="gl-corridor-node-box"
                            />
                            <circle
                              cx={entry.x + 14}
                              cy={cy}
                              r={3.8}
                              className="gl-corridor-status-dot"
                              data-tone={entry.suspended ? "warning" : entry.ready ? "good" : "muted"}
                            />
                            <text
                              x={entry.x + 26}
                              y={singleLine ? cy + 4 : entry.y + 18}
                              clipPath={`url(#${clipId})`}
                              className="gl-corridor-node-title gl-topo-card-title"
                            >
                              {truncateSvgText(entryDisplayName, entry.width - (entry.rightLabel ? 106 : 38), 12.5)}
                            </text>
                            {entry.sublabel ? (
                              <text x={entry.x + 26} y={entry.y + 33} className="gl-corridor-node-sub">
                                {truncateSvgText(entry.sublabel, entry.width - 38, 10.5)}
                              </text>
                            ) : null}
                            {entry.rightLabel ? (
                              <text
                                x={entry.x + entry.width - 12}
                                y={cy + 4}
                                textAnchor="end"
                                className="gl-corridor-node-sub"
                              >
                                {entry.rightLabel}
                              </text>
                            ) : null}
                          </>
                        )}
                        <circle
                          cx={entry.x + entry.width}
                          cy={cy}
                          r={3.2}
                          className="gl-corridor-port-dot"
                          data-tone={entry.tone}
                        />
                      </g>
                    );
                  })}

                  {/* Center Hub Card (Active Bound Pool or Fixed Relay) */}
                  {corridor.hub ? (() => {
                    const hub: CorridorHubCard = corridor.hub;
                    const isPool = hub.kind === "pool";
                    const selected = isPool
                      ? selection?.kind === "pool" && selection.id === hub.id
                      : selection?.kind === "legacy-relay" && normalizeLegacyRelayId(selection.id) === hub.id;
                    const matchesChain = !selectedChain || selectedChain.corridorId === corridor.id;
                    const matched = !isFilteringOrFocused || matchesChain && matchedCorridorSet.hubMatch.has(hub.id);
                    const clipId = `${svgId}-clip-hub-${hub.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
                    const selPayload: Exclude<TopologySelection, null> = isPool
                      ? { kind: "pool", id: hub.id }
                      : { kind: "legacy-relay", id: `legacy-relay:${hub.id}` };
                    const badgeW = Math.min(200, Math.max(120, Math.ceil(estimateSvgTextWidth(hub.badgeText, 11) + 22)));
                    const statusW = Math.min(130, Math.max(76, Math.ceil(estimateSvgTextWidth(hub.statusText, 11) + 18)));
                    const alreadyContainsDragged =
                      isPool &&
                      !!activeDrag &&
                      Boolean(hub.pool?.members.some((m) => m.nodeId === activeDrag.nodeId));
                    const dropEligible = isPool && !!activeDrag && !alreadyContainsDragged;
                    const dropActive = dropEligible && activeDrag.hoverPoolId === hub.id;
                    const dropDuplicate = isPool && !!activeDrag && alreadyContainsDragged;
                    const dropHintText = dropActive
                      ? "松手加入此池"
                      : dropEligible
                        ? "拖放到此处加入"
                        : dropDuplicate && activeDrag?.hoverPoolId === hub.id
                          ? "已在池中 · 不可重复添加"
                          : dropDuplicate
                            ? "已在池中"
                            : "";
                    const dropHintWidth = dropHintText
                      ? Math.max(76, Math.ceil(estimateSvgTextWidth(dropHintText, 10) + 16))
                      : 0;
                    const hubRuntime = !isPool ? inventory.runtimes.find((r) => r.id === hub.id) : undefined;
                    const hubDraggable = !isPool && canDragToPool && isRelayPoolCandidateRuntime(hubRuntime);
                    const isDraggingHub = !isPool && activeDrag?.sourceKind === "legacy-relay" && activeDrag.nodeId === hub.id;
                    const hubHandleX = hub.x + hub.width - 30;
                    const hubHandleY = hub.y + 14;
                    const hubDisplayName = isPool ? hub.name : nodeTitle(hub.hostId ?? hub.id, hub.name);
                    const hubInnerBody = (
                      <>
                        <title>{hubDisplayName}</title>
                        <rect
                          x={hub.x}
                          y={hub.y}
                          width={hub.width}
                          height={hub.height}
                          rx={13}
                          className={`gl-corridor-hub-box${isPool ? " gl-topo-pool-box" : ""}`}
                          data-kind={hub.kind}
                          data-blocked={hub.blocked ? "true" : undefined}
                          strokeDasharray={isPool || hub.blocked ? "6 4" : undefined}
                        />
                        <rect
                          x={hub.x + 1}
                          y={hub.y + 1}
                          width={hub.width - 2}
                          height={5}
                          rx={2.5}
                          className="gl-corridor-hub-accent"
                          data-kind={hub.kind}
                          data-blocked={hub.blocked ? "true" : undefined}
                        />
                        <rect
                          x={hub.x + 14}
                          y={hub.y + 15}
                          width={badgeW}
                          height={22}
                          rx={11}
                          className="gl-corridor-hub-badge"
                          data-kind={hub.kind}
                          data-blocked={hub.blocked ? "true" : undefined}
                        />
                        <text x={hub.x + 14 + badgeW / 2} y={hub.y + 30} textAnchor="middle" className="gl-corridor-hub-badge-text">
                          {hub.badgeText}
                        </text>
                        <rect
                          x={hub.x + 22 + badgeW}
                          y={hub.y + 15}
                          width={statusW}
                          height={22}
                          rx={11}
                          className="gl-corridor-status-pill"
                          data-tone={hub.statusTone}
                        />
                        <text
                          x={hub.x + 22 + badgeW + statusW / 2}
                          y={hub.y + 30}
                          textAnchor="middle"
                          className="gl-corridor-status-pill-text"
                          data-tone={hub.statusTone}
                        >
                          {hub.statusText}
                        </text>
                        <text
                          x={hub.x + 14}
                          y={hub.y + 62}
                          clipPath={`url(#${clipId})`}
                          className="gl-corridor-hub-title gl-topo-card-title"
                        >
                          {truncateSvgText(hubDisplayName, hub.width - (hubDraggable ? 54 : 28), 15)}
                        </text>
                        <text x={hub.x + 14} y={hub.y + 82} className="gl-corridor-node-sub">
                          {truncateSvgText(hub.subtitle, hub.width - 28, 11.5)}
                        </text>

                        {/* Fixed-relay summary chip + optional pending cutover observability note */}
                        {!isPool ? (
                          <>
                            <rect x={hub.x + 14} y={hub.y + 94} width={hub.width - 28} height={32} rx={8} className="gl-corridor-subchip" data-tone="relay" />
                            <text x={hub.x + 26} y={hub.y + 114} className="gl-corridor-subchip-title" data-tone="relay">
                              固定单中转转发 · {hub.transitCount} 条线路
                            </text>
                            {hub.pendingCutoverNote ? (
                              <g className="gl-corridor-hub-cutover-note">
                                <rect
                                  x={hub.x + 14}
                                  y={hub.y + 134}
                                  width={hub.width - 28}
                                  height={46}
                                  rx={8}
                                  className="gl-corridor-hub-cutover-box"
                                />
                                <text x={hub.x + 24} y={hub.y + 152} className="gl-corridor-hub-cutover-title">
                                  {truncateSvgText(hub.pendingCutoverNote.title, hub.width - 48, 11)}
                                </text>
                                <text x={hub.x + 24} y={hub.y + 169} className="gl-corridor-node-sub">
                                  {truncateSvgText(hub.pendingCutoverNote.detail, hub.width - 48, 10.5)}
                                </text>
                              </g>
                            ) : null}
                          </>
                        ) : null}

                        {isPool && hub.members.length === 0 ? (
                          <text x={hub.x + 14} y={hub.y + 114} className="gl-corridor-blocked-note">
                            池内暂无成员（按 Fail-Closed 阻断，不回退直连）
                          </text>
                        ) : null}
                      </>
                    );
                    if (!isPool) {
                      return (
                        <g
                          className="gl-corridor-node gl-topo-card"
                          data-node-kind="legacy-relay"
                          data-node-id={hub.id}
                          data-host-id={hub.hostId}
                          data-selected={selected || undefined}
                          data-dragging={isDraggingHub || undefined}
                          data-dimmed={(!matched && !activeDrag) || undefined}
                          role="button"
                          tabIndex={0}
                          aria-pressed={selected}
                          aria-label={`固定中转 ${hub.name} · ${hub.statusText}`}
                          onMouseEnter={() => setHovered(selPayload)}
                          onMouseLeave={() => setHovered((prev) => (JSON.stringify(prev) === JSON.stringify(selPayload) ? null : prev))}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            togglePointerSelection(selPayload);
                          }}
                          onKeyDown={(ev) => handleSvgActivate(ev, () => toggleSelection(selPayload))}
                        >
                          {hubInnerBody}
                          {hubDraggable ? (
                            <g
                              className="gl-topo-drag-handle"
                              data-drag-handle="legacy-relay"
                              data-node-id={hub.id}
                              aria-hidden="true"
                              onClick={(ev) => ev.stopPropagation()}
                              onPointerDown={(ev) =>
                                startCandidateDrag(ev, {
                                  nodeId: hub.id,
                                  nodeName: hub.name,
                                  sourceKind: "legacy-relay",
                                  originX: hubHandleX + 11,
                                  originY: hubHandleY + 11,
                                })
                              }
                              onLostPointerCapture={() => {
                                if (dragRef.current) cancelDrag();
                              }}
                            >
                              <title>{`拖动「${hub.name}」加入现有中转池`}</title>
                              <rect x={hubHandleX} y={hubHandleY} width={22} height={22} rx={5} className="gl-topo-drag-handle-box" />
                              <circle cx={hubHandleX + 8} cy={hubHandleY + 7} r={1.25} className="gl-topo-drag-handle-dot" />
                              <circle cx={hubHandleX + 14} cy={hubHandleY + 7} r={1.25} className="gl-topo-drag-handle-dot" />
                              <circle cx={hubHandleX + 8} cy={hubHandleY + 11} r={1.25} className="gl-topo-drag-handle-dot" />
                              <circle cx={hubHandleX + 14} cy={hubHandleY + 11} r={1.25} className="gl-topo-drag-handle-dot" />
                              <circle cx={hubHandleX + 8} cy={hubHandleY + 15} r={1.25} className="gl-topo-drag-handle-dot" />
                              <circle cx={hubHandleX + 14} cy={hubHandleY + 15} r={1.25} className="gl-topo-drag-handle-dot" />
                            </g>
                          ) : null}
                        </g>
                      );
                    }
                    return (
                      <g
                        className="gl-corridor-node gl-topo-pool-group"
                        data-node-kind="pool"
                        data-node-id={hub.id}
                        data-pool-id={hub.id}
                        data-blocked={hub.blocked ? "true" : undefined}
                        data-selected={selected || undefined}
                        data-dimmed={(!matched && !activeDrag) || undefined}
                        data-drop-eligible={dropEligible || undefined}
                        data-drop-active={dropActive || undefined}
                        data-drop-duplicate={dropDuplicate || undefined}
                      >
                        <g
                          role="button"
                          tabIndex={0}
                          aria-pressed={selected}
                          aria-label={`中转池 ${hub.name} · ${hub.statusText}`}
                          onMouseEnter={() => setHovered(selPayload)}
                          onMouseLeave={() => setHovered((prev) => (JSON.stringify(prev) === JSON.stringify(selPayload) ? null : prev))}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            togglePointerSelection(selPayload);
                          }}
                          onKeyDown={(ev) => handleSvgActivate(ev, () => toggleSelection(selPayload))}
                        >
                          {hubInnerBody}
                        </g>

                        {/* Drop target hint badge on active pool hubs during drag */}
                        {dropHintText ? (
                          <g
                            transform={`translate(${hub.x + hub.width - dropHintWidth / 2 - 12}, ${hub.y - 4})`}
                            pointerEvents="none"
                          >
                            <rect
                              x={-dropHintWidth / 2}
                              y={-9}
                              width={dropHintWidth}
                              height={18}
                              rx={9}
                              className="gl-topo-drop-badge-bg"
                              data-tone={dropActive ? "good" : dropEligible ? "accent" : "muted"}
                            />
                            <text
                              x={0}
                              y={3}
                              textAnchor="middle"
                              className="gl-topo-drop-badge-text"
                              data-tone={dropActive ? "good" : dropEligible ? "accent" : "muted"}
                            >
                              {dropHintText}
                            </text>
                          </g>
                        ) : null}

                        {/* Interactive Pool Member Pills inside active pool hub */}
                        {hub.members.map((m) => {
                          const mSelected =
                            selection?.kind === "member" &&
                            selection.poolId === m.poolId &&
                            selection.nodeId === m.nodeId;
                          const memberDisplayName = nodeTitle(m.hostId, m.name);
                          return (
                            <g
                              key={`${m.poolId}:${m.nodeId}`}
                              className="gl-topo-member-pill gl-corridor-member-pill"
                              data-host-id={m.hostId}
                              data-selected={mSelected || undefined}
                              data-tone={m.tone}
                              role="button"
                              tabIndex={0}
                              aria-pressed={mSelected}
                              aria-label={`中转池 ${hub.name} 成员 #${m.order} ${m.name} · ${m.statusLabel}`}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                togglePointerSelection({ kind: "member", poolId: m.poolId, nodeId: m.nodeId });
                              }}
                              onKeyDown={(ev) =>
                                handleSvgActivate(ev, () =>
                                  toggleSelection({ kind: "member", poolId: m.poolId, nodeId: m.nodeId }),
                                )
                              }
                            >
                              <title>{`#${m.order} ${memberDisplayName} · ${m.statusLabel}`}</title>
                              <rect x={m.x} y={m.y} width={m.width} height={m.height} rx={7} className="gl-corridor-member-box" />
                              <circle cx={m.x + 12} cy={m.y + m.height / 2} r={3.5} className="gl-corridor-status-dot" data-tone={m.tone} />
                              <text x={m.x + 22} y={m.y + 17} className="gl-corridor-member-name">
                                #{m.order} {truncateSvgText(memberDisplayName, m.width - 104, 11.5)}
                              </text>
                              <text x={m.x + m.width - 10} y={m.y + 17} textAnchor="end" className="gl-corridor-member-status" data-tone={m.tone}>
                                {m.statusLabel}
                              </text>
                            </g>
                          );
                        })}
                      </g>
                    );
                  })() : null}

                  {/* Right Landing Cards (primary card or compact same-node reference) */}
                  {corridor.exits.map((ex: CorridorExitCard) => {
                    const matchesChain = !selectedChain || selectedChain.corridorId === corridor.id;
                    const directSelected = matchesChain && selection?.kind === "landing" && selection.id === ex.landingId;
                    const landingSelection: Exclude<TopologySelection, null> =
                      directSelected && selection?.kind === "landing" ? selection : { kind: "landing", id: ex.landingId };
                    const sameHostSelected = Boolean(
                      matchesChain && !ex.sameHostDirectOut && selectedHostId && ex.hostId === selectedHostId,
                    );
                    const selected = directSelected || sameHostSelected;
                    const matched = !isFilteringOrFocused || matchesChain && matchedCorridorSet.landingMatch.has(ex.landingId);
                    const clipId = `${svgId}-clip-${ex.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
                    const badgeText = ex.landingMembers === undefined
                      ? ex.badgeText
                      : `${ex.badgeText} · ${ex.landingMembers.length} 台`;
                    const badgeW = Math.min(132, Math.max(66, Math.ceil(estimateSvgTextWidth(badgeText, 10.5) + 18)));
                    const secW = ex.secondaryBadge
                      ? Math.min(144, Math.max(58, Math.ceil(estimateSvgTextWidth(ex.secondaryBadge, 10.5) + 18)))
                      : 0;
                    const isRef = Boolean(ex.isHostRef);
                    const compactExitRef = Boolean(isRef && !ex.sameHostDirectOut);
                    const exitRt = inventory.runtimes.find((r) => r.id === ex.landingId);
                    const exitDraggable =
                      !isRef && !ex.sameHostDirectOut && canDragToPool && isRelayPoolCandidateRuntime(exitRt);
                    const isDraggingExit =
                      exitDraggable && activeDrag?.sourceKind === "landing" && activeDrag.nodeId === ex.landingId;
                    const exitHandleX = ex.x + ex.width - 28;
                    const exitHandleY = ex.y + 8;
                    const exitDisplayName = nodeTitle(ex.hostId, ex.name);
                    const cy = ex.y + ex.height / 2;
                    const memberRows = ex.landingMembers?.map((member, index) => ({
                      nodeId: member.nodeId,
                      name: nodeTitle(member.nodeId),
                      status: `${index === 0 ? "主用" : "备用"} · ${member.ready ? "就绪" : "未就绪"}`,
                      tone: member.ready ? "good" : "muted",
                    }));
                    const membersHeight = (memberRows?.length ?? 0) * CORRIDOR_LANDING_MEMBER_ROW_HEIGHT;
                    const baseHeight = ex.height - membersHeight;
                    const refH = 48 + membersHeight;
                    const refY = Math.round(cy - refH / 2);
                    const membersTop = compactExitRef ? refY + 48 : ex.y + baseHeight;
                    const membersDescriptionId = `${clipId}-members`;
                    const refTagText = "同节点";
                    const refTagW = Math.min(116, Math.max(48, Math.ceil(estimateSvgTextWidth(refTagText, 10) + 16)));
                    const refSubText = `${badgeText}${ex.secondaryBadge ? ` · ${ex.secondaryBadge}` : ""}`;
                    return (
                      <g
                        key={ex.key}
                        className={`gl-corridor-node gl-topo-card${isRef ? " gl-corridor-host-ref" : ""}`}
                        data-node-kind="landing"
                        data-node-id={ex.landingId}
                        data-host-id={ex.hostId}
                        data-host-ref={isRef ? "true" : undefined}
                        data-same-host-direct={ex.sameHostDirectOut ? "true" : undefined}
                        data-tone={ex.tone}
                        data-blocked={ex.blocked ? "true" : undefined}
                        data-selected={selected || undefined}
                        data-dragging={isDraggingExit || undefined}
                        data-dimmed={(!matched && !activeDrag) || undefined}
                        role="button"
                        tabIndex={0}
                        aria-pressed={directSelected}
                        aria-label={`${exitDisplayName}${isRef ? "（同节点引用）" : ""} · ${badgeText}`}
                        aria-describedby={memberRows?.length ? membersDescriptionId : undefined}
                        onMouseEnter={() => setHovered({ kind: "landing", id: ex.landingId })}
                        onMouseLeave={() => setHovered((prev) => (prev?.kind === "landing" && prev.id === ex.landingId ? null : prev))}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          togglePointerSelection(landingSelection);
                        }}
                        onKeyDown={(ev) => handleSvgActivate(ev, () => toggleSelection(landingSelection))}
                      >
                        <title>{ex.sameHostDirectOut ? `${exitDisplayName}（${badgeText} · 同节点引用）` : isRef ? `${exitDisplayName}（同节点引用 · ${refSubText}）` : exitDisplayName}</title>
                        {memberRows?.length ? (
                          <desc id={membersDescriptionId}>{memberRows.map((member) => `${member.name} ${member.status}`).join("，")}</desc>
                        ) : null}
                        {compactExitRef ? (
                          <>
                            <rect
                              x={ex.x}
                              y={refY}
                              width={ex.width}
                              height={refH}
                              rx={10}
                              className="gl-corridor-ref-box"
                              data-tone={ex.tone}
                              strokeDasharray={ex.blocked ? "6 4" : "4 3"}
                            />
                            <circle
                              cx={ex.x + 14}
                              cy={refY + 17}
                              r={3.5}
                              className="gl-corridor-status-dot"
                              data-tone={ex.suspended ? "warning" : ex.ready ? "good" : "muted"}
                            />
                            <text
                              x={ex.x + 25}
                              y={refY + 21}
                              clipPath={`url(#${clipId})`}
                              className="gl-corridor-ref-title gl-topo-card-title"
                            >
                              {truncateSvgText(exitDisplayName, ex.width - refTagW - 42, 12.5)}
                            </text>
                            <rect
                              x={ex.x + ex.width - refTagW - 10}
                              y={refY + 8}
                              width={refTagW}
                              height={18}
                              rx={9}
                              className="gl-corridor-ref-tag"
                              data-tone={ex.tone}
                            />
                            <text
                              x={ex.x + ex.width - refTagW / 2 - 10}
                              y={refY + 20.5}
                              textAnchor="middle"
                              className="gl-corridor-ref-tag-text"
                              data-tone={ex.tone}
                            >
                              {refTagText}
                            </text>
                            <text x={ex.x + 25} y={refY + 38} className="gl-corridor-node-sub">
                              {truncateSvgText(refSubText, ex.width - 36, 10.5)}
                            </text>
                          </>
                        ) : (
                          <>
                            <rect
                              x={ex.x}
                              y={ex.y}
                              width={ex.width}
                              height={ex.height}
                              rx={11}
                              className={isRef ? "gl-corridor-ref-box" : "gl-corridor-exit-box"}
                              data-tone={ex.tone}
                              data-same-host-direct={ex.sameHostDirectOut ? "true" : undefined}
                              strokeDasharray={ex.blocked ? "6 4" : isRef ? "4 3" : undefined}
                            />
                            <rect x={ex.x + 12} y={ex.y + 11} width={badgeW} height={20} rx={10} className="gl-corridor-exit-badge" data-tone={ex.tone} />
                            <text x={ex.x + 12 + badgeW / 2} y={ex.y + 25} textAnchor="middle" className="gl-corridor-exit-badge-text" data-tone={ex.tone}>
                              {badgeText}
                            </text>
                            {ex.secondaryBadge ? (
                              <>
                                <rect
                                  x={ex.x + 18 + badgeW}
                                  y={ex.y + 11}
                                  width={secW}
                                  height={20}
                                  rx={10}
                                  className="gl-corridor-exit-badge"
                                  data-tone={ex.secondaryBadgeTone ?? ex.tone}
                                />
                                <text
                                  x={ex.x + 18 + badgeW + secW / 2}
                                  y={ex.y + 25}
                                  textAnchor="middle"
                                  className="gl-corridor-exit-badge-text"
                                  data-tone={ex.secondaryBadgeTone ?? ex.tone}
                                >
                                  {ex.secondaryBadge}
                                </text>
                              </>
                            ) : null}
                            {isRef ? (
                              <>
                                <rect
                                  x={ex.x + ex.width - refTagW - 10}
                                  y={ex.y + 12}
                                  width={refTagW}
                                  height={18}
                                  rx={9}
                                  className="gl-corridor-ref-tag"
                                  data-tone={ex.tone}
                                />
                                <text
                                  x={ex.x + ex.width - refTagW / 2 - 10}
                                  y={ex.y + 24.5}
                                  textAnchor="middle"
                                  className="gl-corridor-ref-tag-text"
                                  data-tone={ex.tone}
                                >
                                  {refTagText}
                                </text>
                              </>
                            ) : null}
                            <text
                              x={ex.x + 12}
                              y={ex.y + 52}
                              clipPath={`url(#${clipId})`}
                              className="gl-corridor-exit-title gl-topo-card-title"
                            >
                              {truncateSvgText(exitDisplayName, ex.width - (exitDraggable ? 48 : 24), 14)}
                            </text>
                            <text x={ex.x + 12} y={ex.y + 69} className="gl-corridor-node-sub">
                              {truncateSvgText(ex.subtitle, ex.width - 24, 11)}
                            </text>
                            {baseHeight >= 96 ? (
                              <text x={ex.x + 12} y={ex.y + 87} className="gl-corridor-exit-meta" data-tone={ex.ready ? "good" : "muted"}>
                                {truncateSvgText(ex.metaText, ex.width - 24, 11)}
                              </text>
                            ) : null}
                            {exitDraggable ? (
                              <g
                                className="gl-topo-drag-handle"
                                data-drag-handle="landing"
                                data-node-id={ex.landingId}
                                aria-hidden="true"
                                onClick={(ev) => ev.stopPropagation()}
                                onPointerDown={(ev) =>
                                  startCandidateDrag(ev, {
                                    nodeId: ex.landingId,
                                    nodeName: ex.name,
                                    sourceKind: "landing",
                                    originX: exitHandleX + 11,
                                    originY: exitHandleY + 11,
                                  })
                                }
                                onLostPointerCapture={() => {
                                  if (dragRef.current) cancelDrag();
                                }}
                              >
                                <title>{`拖动「${ex.name}」加入现有中转池`}</title>
                                <rect x={exitHandleX} y={exitHandleY} width={22} height={22} rx={5} className="gl-topo-drag-handle-box" />
                                <circle cx={exitHandleX + 8} cy={exitHandleY + 7} r={1.25} className="gl-topo-drag-handle-dot" />
                                <circle cx={exitHandleX + 14} cy={exitHandleY + 7} r={1.25} className="gl-topo-drag-handle-dot" />
                                <circle cx={exitHandleX + 8} cy={exitHandleY + 11} r={1.25} className="gl-topo-drag-handle-dot" />
                                <circle cx={exitHandleX + 14} cy={exitHandleY + 11} r={1.25} className="gl-topo-drag-handle-dot" />
                                <circle cx={exitHandleX + 8} cy={exitHandleY + 15} r={1.25} className="gl-topo-drag-handle-dot" />
                                <circle cx={exitHandleX + 14} cy={exitHandleY + 15} r={1.25} className="gl-topo-drag-handle-dot" />
                              </g>
                            ) : null}
                          </>
                        )}
                        {memberRows?.map((member, index) => {
                          const y = membersTop + index * CORRIDOR_LANDING_MEMBER_ROW_HEIGHT;
                          return (
                            <g key={member.nodeId} className="gl-corridor-landing-member">
                              <title>{`${member.name} · ${member.status}`}</title>
                              <rect x={ex.x + 12} y={y} width={ex.width - 24} height={20} rx={5} className="gl-corridor-member-box" />
                              <text x={ex.x + 20} y={y + 14} className="gl-corridor-member-name">
                                {truncateSvgText(member.name, ex.width - 124, 11.5)}
                              </text>
                              <text x={ex.x + ex.width - 20} y={y + 14} textAnchor="end" className="gl-corridor-member-status" data-tone={member.tone}>
                                {member.status}
                              </text>
                            </g>
                          );
                        })}
                      </g>
                    );
                  })}
                </g>
              ))}

              {/* Active Drag-to-Pool Overlay */}
              {activeDrag ? (() => {
                const hoveredPool = activeDrag.hoverPoolId
                  ? displayedPoolHubs.find((p) => p.id === activeDrag.hoverPoolId)
                  : undefined;
                const ghostTone = hoveredPool ? (activeDrag.hoverDuplicate ? "warning" : "good") : "accent";
                const ghostText = hoveredPool
                  ? activeDrag.hoverDuplicate
                    ? `已在「${hoveredPool.name}」中`
                    : `松手加入「${hoveredPool.name}」`
                  : `拖动：${activeDrag.nodeName}`;
                const ghostW = Math.min(280, Math.max(108, Math.ceil(estimateSvgTextWidth(ghostText, 11) + 22)));
                const ghostX = Math.max(ghostW / 2 + 8, Math.min(layout.width - ghostW / 2 - 8, activeDrag.currentSvgX));
                const ghostY = Math.max(18, Math.min(layout.height - 18, activeDrag.currentSvgY - 18));
                const midX = (activeDrag.originX + activeDrag.currentSvgX) / 2;
                return (
                  <g className="gl-topo-drag-overlay" data-drag-overlay="true" pointerEvents="none">
                    <path
                      d={`M ${activeDrag.originX} ${activeDrag.originY} C ${midX} ${activeDrag.originY}, ${midX} ${activeDrag.currentSvgY}, ${activeDrag.currentSvgX} ${activeDrag.currentSvgY}`}
                      className="gl-topo-drag-line"
                      data-tone={ghostTone}
                    />
                    <circle cx={activeDrag.currentSvgX} cy={activeDrag.currentSvgY} r={4} className="gl-topo-drag-cursor" data-tone={ghostTone} />
                    <g transform={`translate(${ghostX}, ${ghostY})`}>
                      <rect x={-ghostW / 2} y={-12} width={ghostW} height={24} rx={12} className="gl-topo-drag-ghost-bg" data-tone={ghostTone} />
                      <text x={0} y={4} textAnchor="middle" className="gl-topo-drag-ghost-text" data-tone={ghostTone}>
                        {truncateSvgText(ghostText, ghostW - 16, 11)}
                      </text>
                    </g>
                  </g>
                );
              })() : null}
            </svg>
          </div>
          <TopologyChainOverview
            corridors={overviewCorridors}
            selection={selection}
            onSelect={toggleSelection}
            onClearSelection={clearSelection}
            attention={(routeId, landingId) => {
              const notice = routeAttention?.get(routeId);
              if (!notice?.landingId || notice.landingId === landingId) return notice?.reason;
              const route = liveRoutesById.get(routeId);
              const binding = route?.landingGroup;
              if (!route || !binding?.active) return undefined;
              const groupId = notice.landingId === route.ipv4EgressId ? binding.ipv4GroupId
                : notice.landingId === route.egressId ? binding.primaryGroupId : undefined;
              return groupId === landingId ? notice.reason : undefined;
            }}
            routeLabel={(routeId) => {
              const route = liveRoutesById.get(routeId);
              if (!route) return privacy.identifier(routeId);
              const name = privacy.routeCustomName(route.name);
              return [privacy.nodeName(route.entryId, nodeName(route.entryId)), accountName(route.accountId), name].filter(Boolean).join(" · ");
            }}
            onOpenRoute={onOpenRouteDetail ? (routeId, landingId) => {
              const route = liveRoutesById.get(routeId);
              if (route) onOpenRouteDetail(route, landingId);
            } : undefined}
          />
          </div>
        )}

        {/* Unified Quiet Bottom Dock: Physical hosts not participating in any active forwarding corridor */}
        {idleHosts.length > 0 ? (
          <div className="gl-corridor-dock-single" aria-label="未参与转发路径的主机">
            <div className="gl-corridor-dock-box">
              <div className="gl-corridor-dock-head">
                <h3>未参与转发路径的主机（{idleHosts.length} 台）</h3>
                <span>当前未配置转发线路，点击可查看详情或用于新建线路</span>
              </div>
              <div className="gl-corridor-dock-chips">
                {idleHosts.map((host) => {
                  const selPayload: Exclude<TopologySelection, null> = { kind: host.primaryKind, id: host.primaryId };
                  const selected = Boolean(selectedHostId && selectedHostId === host.hostId);
                  const matched =
                    !isFilteringOrFocused ||
                    (host.entryId ? matchedCorridorSet.entryMatch.has(host.entryId) : false) ||
                    (host.landingId ? matchedCorridorSet.landingMatch.has(host.landingId) : false);
                  return (
                    <button
                      key={host.hostId}
                      type="button"
                      className="gl-corridor-dock-chip"
                      data-node-kind={host.primaryKind}
                      data-node-id={host.primaryId}
                      data-host-id={host.hostId}
                      data-selected={selected || undefined}
                      data-dimmed={!matched || undefined}
                      aria-pressed={selected}
                      onMouseEnter={() => setHovered(selPayload)}
                      onMouseLeave={() => setHovered((prev) => (JSON.stringify(prev) === JSON.stringify(selPayload) ? null : prev))}
                      onClick={() => toggleSelection(selPayload)}
                    >
                      <span className="gl-corridor-dot" data-tone={host.statusTone} />
                      <span><NodeLabel name={host.name} regionCode={nodeRegion(host.hostId)} /></span>
                      <span className="gl-corridor-dock-tag">{host.statusLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Plain-Language Hover/Overview Status Strip */}
      <div className="gl-corridor-status-bar" role="status" aria-live="polite">
        <div className="gl-corridor-status-main">
          <span className="gl-corridor-status-badge">{selection ? "已选中" : "当前总览"}</span>
          <span>{hoverSummaryText}</span>
        </div>
        {selection || filter !== "all" ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setSelection(null);
              setHovered(null);
              setFilter("all");
            }}
          >
            恢复查看全部
          </Button>
        ) : null}
      </div>

      {/* Detailed Pinned Focus Card (accessible heading focus for Overview -> Topology & keyboard users) */}
      {focusContent ? (
        <section className="gl-topology-focus-card gl-corridor-focus-card" aria-label="所选节点与路径详情">
          <header className="gl-corridor-focus-head">
            <div>
              <h3 ref={focusHeadingRef} tabIndex={-1}>
                {focusContent.heading}
              </h3>
              <span className="gl-status" data-tone={focusContent.badgeTone}>
                {focusContent.badge}
              </span>
            </div>
            <div className="gl-corridor-focus-actions">
              {focusContent.poolView && onAddPoolExit ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={disabled || poolExitAccounts(inventory, focusContent.poolView.id).length === 0}
                  onClick={() => onAddPoolExit(focusContent.poolView!)}
                >
                  添加出口
                </Button>
              ) : null}
              {focusContent.poolView && onEditPool ? (
                <Button type="button" variant="outline" disabled={disabled} onClick={() => onEditPool(focusContent.poolView!)}>
                  编辑中转池
                </Button>
              ) : null}
              {focusContent.entryRuntime && onEditEntryObservatory ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => onEditEntryObservatory(focusContent.entryRuntime!)}
                >
                  入口探测与源地址
                </Button>
              ) : null}
              {focusContent.landingRuntime &&
              isRelayPoolCandidateRuntime(focusContent.landingRuntime) &&
              allInventoryPools.length > 0 &&
              (onRequestAddNodeToPool || disabled) ? (
                <AddNodeToPoolAction
                  nodeId={focusContent.landingRuntime.id}
                  nodeLabel={nodeName(focusContent.landingRuntime.id)}
                  pools={allInventoryPools}
                  disabled={disabled}
                  onAdd={onRequestAddNodeToPool}
                />
              ) : null}
              <button
                type="button"
                className="gl-icon-button"
                aria-label="关闭选中详情"
                onClick={() => setSelection(null)}
              >
                <X />
              </button>
            </div>
          </header>

          <p className="gl-context-copy">{focusContent.summary}</p>
          {focusedGroup ? (
            <div className="gl-corridor-focus-list">
              <h4>落地机 · {focusedGroup.members.length} 台 · {focusedGroup.availableMemberIds.length} 台就绪</h4>
              <ol className="gl-landing-group-members" aria-label="落地组成员顺序">
                {focusedGroup.members.map((member, index) => (
                  <li key={member.nodeId}>
                    <NodeLabel name={nodeName(member.nodeId)} regionCode={nodeRegion(member.nodeId)} />
                    <span className="gl-secondary">{index === 0 ? "主用" : "备用"} · {focusedGroup.availableMemberIds.includes(member.nodeId) ? "节点就绪" : "节点未就绪"}</span>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          {focusContent.directRoutes.length > 0 ? (
            <div className="gl-corridor-focus-list">
              <h4>双跳代理（{focusContent.directRoutes.length} 条）</h4>
              <ul>
                {focusContent.directRoutes.map((edge) => {
                  const st = twoHopStatusText(edge);
                  const rate = formatRouteTrafficBadge(
                    resolvedRouteTraffic.get(edge.route.id),
                    Boolean(edge.route.ipv4EgressId),
                  );
                  return (
                    <li key={edge.id}>
                      <span>
                        <strong><NodeLabel name={nodeName(edge.entryId)} regionCode={nodeRegion(edge.entryId)} /></strong> →{" "}
                        <strong><NodeLabel name={nodeName(edge.landingId)} regionCode={nodeRegion(edge.landingId)} /></strong>
                        {edge.isIpv4Split ? "（IPv4 分流）" : ""}
                        {inventory.accounts.length > 1 ? ` · ${accountName(edge.route.accountId)} · #${privacy.identifier(edge.route.id)}` : ""}
                      </span>
                      <span className="gl-corridor-focus-meta">
                        {rate ? (
                          <span className="gl-corridor-rate-tag" data-state={rate.state}>
                            {rate.text}
                          </span>
                        ) : null}
                        <span className="gl-status" data-tone={st.tone}>
                          {st.text}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {directLatencyTrends.length > 0 ? (
            <div className="gl-corridor-focus-list gl-corridor-latency-trends">
              <h4>近期 TCP 延迟趋势（最近 10 轮）</h4>
              {directLatencyTrends.some((item) => item.latency.historyUnavailable) ? (
                <p className="gl-context-copy">部分路径的延迟历史暂时不可用；当前探测结果仍按实测展示。</p>
              ) : null}
              <ul>
                {directLatencyTrends.map((item) => {
                  const pairKey = `${item.entryId}->${item.landingId}`;
                  const showAddr = (directTrendPairCounts.get(pairKey) ?? 0) > 1 && Boolean(item.latency.address);
                  return (
                    <li
                      key={item.probeKey}
                      className="gl-corridor-latency-trend-row"
                      data-probe-key={item.probeKey}
                    >
                      <span className="gl-corridor-latency-trend-label">
                        <strong><NodeLabel name={nodeName(item.entryId)} regionCode={nodeRegion(item.entryId)} /></strong> →{" "}
                        <strong><NodeLabel name={nodeName(item.landingId)} regionCode={nodeRegion(item.landingId)} /></strong>
                        {item.isIpv4Split ? "（IPv4 分流）" : ""}
                        {item.routeCount > 1 ? ` · 共用探测（${item.routeCount} 条线路）` : ""}
                        {showAddr ? ` · ${privacy.ip(item.latency.address)}` : ""}
                      </span>
                      <LatencyCell value={item.latency} now={now} failed={latencyFailed} />
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {focusContent.relayRoutes.length > 0 ? (
            <div className="gl-corridor-focus-list">
              <h4>固定中转线路（{focusContent.relayRoutes.length} 条）</h4>
              <ul>
                {focusContent.relayRoutes.map((edge) => {
                  const readiness = routeReadinessState(edge.route, edge.suspended);
                  const tone =
                    readiness === "verified" && edge.entryReady && edge.relayReady && edge.landingReady
                      ? "good"
                      : readiness === "disabled"
                        ? "muted"
                        : "warning";
                  const label =
                    readiness === "disabled"
                      ? "线路已停用"
                      : readiness === "temporarily-suspended"
                        ? "临时暂停"
                        : readiness === "policy-disabled"
                          ? "策略停用"
                          : !edge.entryReady || !edge.relayReady || !edge.landingReady
                            ? "节点未就绪"
                            : readiness === "unverified"
                              ? "待核验"
                              : "已核验启用（无独立 RTT 探测）";
                  const rate = formatRouteTrafficBadge(resolvedRouteTraffic.get(edge.route.id));
                  return (
                    <li key={edge.id}>
                      <span>
                        <strong><NodeLabel name={nodeName(edge.entryId)} regionCode={nodeRegion(edge.entryId)} /></strong> →{" "}
                        <NodeLabel name={nodeName(edge.relayNodeId)} regionCode={nodeRegion(edge.relayNodeId)} /> →{" "}
                        <strong><NodeLabel name={nodeName(edge.landingId)} regionCode={nodeRegion(edge.landingId)} /></strong>
                        {inventory.accounts.length > 1 ? ` · ${accountName(edge.route.accountId)} · #${privacy.identifier(edge.route.id)}` : ""}
                      </span>
                      <span className="gl-corridor-focus-meta">
                        {rate ? (
                          <span className="gl-corridor-rate-tag" data-state={rate.state}>
                            {rate.text}
                          </span>
                        ) : null}
                        <span className="gl-status" data-tone={tone}>
                          {label}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {pooledFocusRouteRates.length > 0 ? (
            <div className="gl-corridor-focus-list">
              <h4>三跳代理实时上下行（按线路统计）</h4>
              <ul>
                {pooledFocusRouteRates.map((item) => (
                  <li key={`pool-rate-${item.routeId}`}>
                    <span>
                      <strong><NodeLabel name={nodeName(item.entryId)} regionCode={nodeRegion(item.entryId)} /></strong> →{" "}
                      <strong><NodeLabel name={nodeName(item.egressId)} regionCode={nodeRegion(item.egressId)} /></strong>
                      {inventory.accounts.length > 1 ? ` · #${privacy.identifier(item.routeId)}` : ""}
                    </span>
                    <span className="gl-corridor-rate-tag" data-state={item.badge.state}>
                      {item.badge.text}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {focusContent.pooledPaths.length > 0 ? (
            <div className="gl-corridor-focus-list">
              <h4>三跳代理完整路径（{focusContent.pooledPaths.length} 条）</h4>
              <ul>
                {focusContent.pooledPaths.map((path) => {
                  const st = fullPathStatusText(path);
                  const failedLegs = [
                    evaluateTwoHopLatencyState(path.leg1Latency, now, latencyFailed) === "unreachable" ? "入口 → 中转" : "",
                    evaluateTwoHopLatencyState(path.leg2Latency, now, latencyFailed) === "unreachable" ? "中转 → 落地" : "",
                  ].filter(Boolean);
                  return (
                    <li key={path.id}>
                      <span>
                        <strong><NodeLabel name={nodeName(path.entryId)} regionCode={nodeRegion(path.entryId)} /></strong> → #{path.memberOrder}{" "}
                        <NodeLabel name={nodeName(path.relayNodeId)} regionCode={nodeRegion(path.relayNodeId)} /> →{" "}
                        <strong><NodeLabel name={nodeName(path.egressId)} regionCode={nodeRegion(path.egressId)} /></strong>
                        {failedLegs.length ? <small className="gl-route-meta">TCP 不通 · {failedLegs.join("、")}</small> : null}
                        {path.telemetry.state === "unhealthy" && path.telemetry.lastErrorReason ? (
                          <small className="gl-route-meta">{privacy.sanitizeMessage(path.telemetry.lastErrorReason)}</small>
                        ) : null}
                      </span>
                      <span className="gl-status" data-tone={st.tone}>
                        {st.text}
                        {path.telemetry.sampledAt ? ` · ${formatSampleAge(path.telemetry.sampledAt, now)}` : ""}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {pooledLegLatencyTrends.length > 0 ? (
            <div className="gl-corridor-focus-list gl-corridor-pooled-leg-trends">
              <h4>三跳代理分段 TCP 延迟（最近 10 轮）</h4>
              {pooledLegLatencyTrends.some((item) => item.latency.historyUnavailable) ? (
                <p className="gl-context-copy">部分分段的延迟历史暂时不可用；当前探测结果仍按实测展示。</p>
              ) : null}
              <ul>
                {pooledLegLatencyTrends.map((item) => {
                  const pairKey = `${item.leg}:${item.fromId}->${item.toId}`;
                  const showAddr = (pooledTrendPairCounts.get(pairKey) ?? 0) > 1 && Boolean(item.latency.address);
                  const legTitle =
                    item.leg === 1
                      ? "第一跳（入口到中转 24000）TCP 建连；失败率按最近检测的连接次数计算，不等于 ICMP 丢包率。"
                      : "第二跳（中转到落地 24000）TCP 建连；失败率按最近检测的连接次数计算，不等于 ICMP 丢包率。";
                  return (
                    <li
                      key={`${item.leg}:${item.probeKey}`}
                      className="gl-corridor-latency-trend-row gl-corridor-pooled-leg-row"
                      data-leg={String(item.leg)}
                      data-probe-key={item.probeKey}
                    >
                      <span className="gl-corridor-latency-trend-label">
                        <span className="gl-corridor-leg-tag">{item.leg === 1 ? "第一跳" : "第二跳"}</span>{" "}
                        <strong><NodeLabel name={nodeName(item.fromId)} regionCode={nodeRegion(item.fromId)} /></strong> →{" "}
                        <strong><NodeLabel name={nodeName(item.toId)} regionCode={nodeRegion(item.toId)} /></strong>
                        {item.routeCount > 1 ? ` · 共用探测（${item.routeCount} 条线路）` : ""}
                        {showAddr ? ` · ${privacy.ip(item.latency.address)}` : ""}
                      </span>
                      <LatencyCell value={item.latency} now={now} failed={latencyFailed} title={legTitle} />
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      <details className="gl-corridor-footnote">
        <summary>流量说明</summary>
        <p>光点表示最近采到的流量。上传从入口指向落地，下载方向相反。IPv4 分流和中转池成员的速率按整线统计。</p>
      </details>
    </section>
  );
}
