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
import { Pause, Play, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectControl } from "@/components/SelectControl";
import type { RouteLatency } from "./RouteLatency";
import { NodeLabel } from "./NodeLabel";
import { formatNodeWithFlag } from "./control-format";
import type { Inventory, RelayPoolView, Runtime } from "./control-types";
import { accountDisplayLabel } from "./route-delivery";
import {
  buildCorridorTopologyLayout,
  estimateSvgTextWidth,
  findPoolAtSvgPoint,
  formatRevisionReceipt,
  formatSampleAge,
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
  type TopologySelection,
  type TopologyTwoHopEdge,
} from "./relay-pool-model";

type CorridorFilter = "all" | "relay" | "pooled" | "direct" | "dual";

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
    return (
      <Button
        type="button"
        variant="outline"
        disabled={blocked}
        title={blocked ? "当前为只读模式，无法加入中转池" : `将「${nodeLabel}」加入「${target.name}」草稿`}
        onClick={() => onAdd?.(target.id, nodeId)}
      >
        <Plus />
        加入中转池「{target.name}」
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
        options={eligiblePools.map((pool) => ({ value: pool.id, label: pool.name }))}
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

// Deterministic fallback midpoint when SVGPathElement.getTotalLength is unavailable (e.g. jsdom)
function parseCubicFallbackPoint(d: string, phase: number): StaticSamplePoint {
  const nums = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (nums.length >= 8) {
    const [x0, y0, cx1, cy1, cx2, cy2, x1, y1] = nums;
    const t = Math.max(0.08, Math.min(0.92, phase));
    const u = 1 - t;
    return {
      x: u * u * u * x0 + 3 * u * u * t * cx1 + 3 * u * t * t * cx2 + t * t * t * x1,
      y: u * u * u * y0 + 3 * u * u * t * cy1 + 3 * u * t * t * cy2 + t * t * t * y1,
    };
  }
  return { x: 0, y: 0 };
}

export function RelayTopology({
  inventory,
  names,
  regions,
  latencies,
  now,
  latencyFailed,
  active = true,
  disabled = false,
  focusRequest,
  onEditPool,
  onRequestAddNodeToPool,
  onEditEntryObservatory,
}: {
  inventory: Inventory;
  names: Map<string, string>;
  regions?: Map<string, string>;
  latencies: Map<string, RouteLatency>;
  now: number;
  latencyFailed: boolean;
  active?: boolean;
  disabled?: boolean;
  focusRequest?: { seq: number; selection: TopologySelection };
  onEditPool?: (pool: RelayPoolView) => void;
  onRequestAddNodeToPool?: (poolId: string, nodeId: string) => void;
  onEditEntryObservatory?: (entry: Runtime) => void;
}) {
  const svgId = useId().replace(/[^A-Za-z0-9_-]/g, "") || "corridor";
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const topologyHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const focusHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const pendingFocusRef = useRef<"topology" | "focus" | null>(null);

  const [filter, setFilter] = useState<CorridorFilter>("all");
  const [selection, setSelection] = useState<TopologySelection>(focusRequest?.selection ?? null);
  const [hovered, setHovered] = useState<TopologySelection>(null);
  const [simRunning, setSimRunning] = useState(false);
  const [dragState, setDragState] = useState<CandidateDragState | null>(null);
  const [dragFeedback, setDragFeedback] = useState("");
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

  // Refs for smooth 60fps SVG particle updates without React re-renders
  const pathElMapRef = useRef<Map<string, SVGPathElement>>(new Map());
  const particleDomRef = useRef<
    Map<string, { halo: SVGCircleElement | null; tail: SVGCircleElement | null; head: SVGCircleElement | null }>
  >(new Map());
  const simElapsedRef = useRef(0.58);

  // Detect prefers-reduced-motion cleanly
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setPrefersReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => {
      setPrefersReducedMotion(e.matches);
      if (e.matches) setSimRunning(false);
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
      }),
    [inventory, names, latencies, now, latencyFailed],
  );

  const { summary, corridors, nativeOnlyEntries, standbyLandings, topologyModel } = layout;
  const nodeName = useCallback((id: string) => names.get(id) ?? id, [names]);
  const nodeTitle = useCallback(
    (id: string, fallbackName?: string) => formatNodeWithFlag(fallbackName ?? nodeName(id), regions?.get(id)),
    [nodeName, regions],
  );
  const accountName = useCallback(
    (id: string) => accountDisplayLabel(inventory.accounts, id),
    [inventory.accounts],
  );

  const dualEntryByLanding = useMemo(
    () => new Map(summary.dualRoleHosts.map((h) => [h.landingId, h.entryId])),
    [summary.dualRoleHosts],
  );
  const dualLandingByEntry = useMemo(
    () => new Map(summary.dualRoleHosts.map((h) => [h.entryId, h.landingId])),
    [summary.dualRoleHosts],
  );

  // Collect all flowEligible paths for simulated traffic particles
  const particleTracks = useMemo(() => {
    const tracks: Array<{
      key: string;
      pathId: string;
      d: string;
      kind: CorridorPathEdge["kind"];
      tone: CorridorPathTone;
      speed: number;
      phase: number;
      path: CorridorPathEdge;
    }> = [];
    let idx = 0;
    for (const corridor of corridors) {
      for (const p of corridor.paths) {
        if (!p.flowEligible) continue;
        const dots = p.arrowEnd ? 2 : 1;
        for (let i = 0; i < dots; i += 1) {
          tracks.push({
            key: `${p.id}::${i}`,
            pathId: p.id,
            d: p.d,
            kind: p.kind,
            tone: p.tone,
            speed: p.kind === "direct" ? 0.19 : 0.25,
            phase: (idx * 0.19 + i / dots + 0.14) % 1,
            path: p,
          });
        }
        idx += 1;
      }
    }
    return tracks;
  }, [corridors]);

  const hasFlowEligiblePaths = particleTracks.length > 0;
  const effectiveSimRunning = simRunning && !prefersReducedMotion && active && !docHidden && hasFlowEligiblePaths;

  const positionParticles = useCallback(
    (elapsedSec: number) => {
      for (const track of particleTracks) {
        const dom = particleDomRef.current.get(track.key);
        if (!dom || !dom.head || !dom.halo || !dom.tail) continue;
        const pathEl = pathElMapRef.current.get(track.pathId);
        const t = (track.phase + elapsedSec * track.speed) % 1;
        const tTail = Math.max(0.01, t - 0.032);
        let pHead: StaticSamplePoint;
        let pTail: StaticSamplePoint;
        if (pathEl && typeof pathEl.getTotalLength === "function" && typeof pathEl.getPointAtLength === "function") {
          const totalLen = pathEl.getTotalLength();
          if (totalLen > 0) {
            const h = pathEl.getPointAtLength(t * totalLen);
            const tl = pathEl.getPointAtLength(tTail * totalLen);
            pHead = { x: h.x, y: h.y };
            pTail = { x: tl.x, y: tl.y };
          } else {
            pHead = parseCubicFallbackPoint(track.d, t);
            pTail = parseCubicFallbackPoint(track.d, tTail);
          }
        } else {
          pHead = parseCubicFallbackPoint(track.d, t);
          pTail = parseCubicFallbackPoint(track.d, tTail);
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

  // Position stationary particles on mount / layout change (default stopped)
  useEffect(() => {
    positionParticles(simElapsedRef.current);
  }, [positionParticles]);

  // Animate ONLY when user explicitly clicked "播放模拟流量", page is active, and tab is visible
  useEffect(() => {
    if (!effectiveSimRunning) return;
    let frameId = 0;
    let lastTs: number | null = null;
    const tick = (ts: number) => {
      if (lastTs !== null) {
        const dt = Math.min(0.06, (ts - lastTs) / 1000);
        simElapsedRef.current += dt;
        positionParticles(simElapsedRef.current);
      }
      lastTs = ts;
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => {
      if (frameId) window.cancelAnimationFrame(frameId);
    };
  }, [effectiveSimRunning, positionParticles]);

  const toggleSelection = (next: Exclude<TopologySelection, null>) => {
    setDragFeedback("");
    setSelection((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? null : next));
  };

  const togglePointerSelection = (next: Exclude<TopologySelection, null>) => {
    // Ignore the click a drag release can dispatch without suppressing keyboard activation.
    if (Date.now() - lastDragEndedAtRef.current >= 120) toggleSelection(next);
  };

  // Preserved drag-node-to-pool draft interaction (only active when displayed bound pools exist & write-enabled)
  const allInventoryPools = inventory.relayPools ?? [];
  const displayedPoolHubs = useMemo(
    () => corridors.map((c) => c.hub).filter((h): h is CorridorHubCard => Boolean(h && h.kind === "pool")),
    [corridors],
  );
  const canDragToPool = !disabled && !!onRequestAddNodeToPool && displayedPoolHubs.length > 0;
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
        setDragFeedback("目标中转池已变动，已取消本次拖放。");
        return;
      }
      if (livePool.members.some((member) => member.nodeId === current.nodeId)) {
        setDragFeedback(`「${current.nodeName}」已在「${livePool.name}」中，不可重复添加。`);
        return;
      }
      setDragFeedback("");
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
    setDragFeedback("");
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

  // Visual focus uses pinned click selection first, then hover preview
  const visualFocus = selection ?? hovered;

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
            const partnerEntry = dualEntryByLanding.get(visualFocus.id);
            return (
              p.landingIds.includes(visualFocus.id) ||
              (partnerEntry ? p.entryIds.includes(partnerEntry) : false)
            );
          }
          case "legacy-relay": {
            const rawRelayId = normalizeLegacyRelayId(visualFocus.id);
            return p.hubId === rawRelayId;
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
      if (filter === "dual") return p.dualHostMatched;
      return true;
    },
    [dualEntryByLanding, dualLandingByEntry, filter, topologyModel.allFullPaths, topologyModel.legacyEdges, topologyModel.twoHopEdges, visualFocus],
  );

  const matchedCorridorSet = useMemo(() => {
    const entryMatch = new Set<string>();
    const hubMatch = new Set<string>();
    const landingMatch = new Set<string>();
    for (const c of corridors) {
      for (const p of c.paths) {
        if (!isPathMatched(p)) continue;
        for (const e of p.entryIds) entryMatch.add(e);
        if (p.hubId) hubMatch.add(p.hubId);
        for (const l of p.landingIds) landingMatch.add(l);
      }
    }
    if (visualFocus?.kind === "entry") {
      entryMatch.add(visualFocus.id);
      const partner = dualLandingByEntry.get(visualFocus.id);
      if (partner) landingMatch.add(partner);
    } else if (visualFocus?.kind === "landing") {
      landingMatch.add(visualFocus.id);
      const partner = dualEntryByLanding.get(visualFocus.id);
      if (partner) entryMatch.add(partner);
    } else if (visualFocus?.kind === "pool") {
      hubMatch.add(visualFocus.id);
    } else if (visualFocus?.kind === "legacy-relay") {
      hubMatch.add(normalizeLegacyRelayId(visualFocus.id));
    } else if (visualFocus?.kind === "member") {
      hubMatch.add(visualFocus.poolId);
    }
    if (!visualFocus && filter === "dual") {
      for (const h of summary.dualRoleHosts) {
        entryMatch.add(h.entryId);
        landingMatch.add(h.landingId);
      }
    }
    return { entryMatch, hubMatch, landingMatch };
  }, [corridors, dualEntryByLanding, dualLandingByEntry, filter, isPathMatched, summary.dualRoleHosts, visualFocus]);

  const isFilteringOrFocused = Boolean(visualFocus) || filter !== "all";

  // Build Focus Card content when an explicit selection is pinned (click / keyboard / Overview jump)
  const focusContent = useMemo(() => {
    if (!selection) return null;
    if (selection.kind === "entry") {
      const rt = inventory.runtimes.find((r) => r.id === selection.id);
      const directOut = topologyModel.twoHopEdges.filter((e) => e.entryId === selection.id);
      const relayOut = topologyModel.legacyEdges.filter((e) => e.entryId === selection.id);
      const pooledOut = inventory.routes.filter((r) => r.entryId === selection.id && !!r.relayPoolId);
      if (!rt && directOut.length === 0 && relayOut.length === 0 && pooledOut.length === 0) return null;
      const name = nodeTitle(selection.id);
      const partnerLanding = dualLandingByEntry.get(selection.id);
      return {
        heading: `入口：${name}`,
        badge: partnerLanding ? "同主机双角色（亦作出口落地）" : rt?.runtimeReady ? "入口就绪" : "入口未就绪",
        badgeTone: (partnerLanding ? "dual" : rt?.runtimeReady ? "good" : "muted") as "good" | "warning" | "bad" | "muted" | "dual",
        summary:
          directOut.length + relayOut.length + pooledOut.length === 0
            ? `${name} 当前未配置转发线路，作为纯入口节点供客户端直连。${partnerLanding ? `同一台物理主机同时担任固定出口「${nodeTitle(partnerLanding)}」。` : ""}`
            : `从 ${name} 进入，共配置 ${new Set([...directOut.map((e) => e.route.id), ...relayOut.map((e) => e.route.id), ...pooledOut.map((r) => r.id)]).size} 条转发线路（直连 ${directOut.length} · 固定中转 ${relayOut.length} · 池化 ${pooledOut.length}）。`,
        directRoutes: directOut,
        relayRoutes: relayOut,
        pooledPaths: topologyModel.allFullPaths.filter((p) => p.entryId === selection.id),
        entryRuntime: rt,
        landingRuntime: undefined as Runtime | undefined,
        poolView: undefined as RelayPoolView | undefined,
      };
    }
    if (selection.kind === "landing") {
      const rt = inventory.runtimes.find((r) => r.id === selection.id);
      const directIn = topologyModel.twoHopEdges.filter((e) => e.landingId === selection.id);
      const relayIn = topologyModel.legacyEdges.filter((e) => e.landingId === selection.id);
      const relayThrough = topologyModel.legacyEdges.filter((e) => e.relayNodeId === selection.id);
      const pooledIn = topologyModel.allFullPaths.filter((p) => p.egressId === selection.id);
      if (!rt && directIn.length === 0 && relayIn.length === 0 && relayThrough.length === 0 && pooledIn.length === 0) return null;
      const name = nodeTitle(selection.id);
      const partnerEntry = dualEntryByLanding.get(selection.id);
      const totalIn = directIn.length + relayIn.length + new Set(pooledIn.map((p) => p.route.id)).size;
      return {
        heading: `固定出口：${name}`,
        badge: partnerEntry ? "同主机双角色（亦作入口）" : rt?.runtimeReady ? "节点就绪" : "节点未就绪",
        badgeTone: (partnerEntry ? "dual" : rt?.runtimeReady ? "good" : "muted") as "good" | "warning" | "bad" | "muted" | "dual",
        summary:
          totalIn === 0 && relayThrough.length === 0
            ? `${name} 当前为未绑线备选落地节点，运行状态：${formatRevisionReceipt(rt?.revision, rt?.appliedRevision, Boolean(rt?.runtimeReady))}。`
            : `${name} 作为最终出口接收 ${directIn.length} 条直连转发、${relayIn.length} 条固定中转到达、${new Set(pooledIn.map((p) => p.route.id)).size} 条池化线路。${relayThrough.length > 0 ? `该主机同时担任固定中转（转发 ${relayThrough.length} 条至其他出口，点选中间中转枢纽可查看完整中转路径）。` : ""}${partnerEntry ? `同一台物理主机同时运行着入口角色「${nodeTitle(partnerEntry)}」。` : ""}`,
        directRoutes: directIn,
        relayRoutes: relayIn,
        pooledPaths: pooledIn,
        entryRuntime: undefined as Runtime | undefined,
        landingRuntime: rt,
        poolView: undefined as RelayPoolView | undefined,
      };
    }
    if (selection.kind === "legacy-relay") {
      const rawRelayId = normalizeLegacyRelayId(selection.id);
      const rt = inventory.runtimes.find((r) => r.id === rawRelayId);
      const relayThrough = topologyModel.legacyEdges.filter((e) => e.relayNodeId === rawRelayId);
      const directSelf = topologyModel.twoHopEdges.filter((e) => e.landingId === rawRelayId);
      if (!rt && relayThrough.length === 0 && directSelf.length === 0) return null;
      const name = nodeTitle(rawRelayId);
      const destCount = new Set(relayThrough.map((e) => e.landingId)).size;
      return {
        heading: `固定中转枢纽：${name}`,
        badge: rt?.runtimeReady ? "节点就绪" : "节点未就绪",
        badgeTone: (rt?.runtimeReady ? "good" : "muted") as "good" | "warning" | "bad" | "muted" | "dual",
        summary:
          directSelf.length > 0
            ? `${name} 当前同时承担 ${directSelf.length} 条本机直连出站（不额外计主机）与 ${relayThrough.length} 条固定单中转转发（通往 ${destCount} 个固定出口）。`
            : `${name} 当前作为固定单中转，转发 ${relayThrough.length} 条线路至 ${destCount} 个固定出口。`,
        directRoutes: directSelf,
        relayRoutes: relayThrough,
        pooledPaths: [] as FullPathStatus[],
        entryRuntime: undefined as Runtime | undefined,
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
      const name = pool.name;
      return {
        heading: `中转池：${name}`,
        badge:
          boundRoutes.length === 0
            ? "当前未绑定池化线路"
            : allBlocked
              ? "池空阻断"
              : blockedBoundCount > 0
                ? `${boundRoutes.length} 条池化线路 · ${blockedBoundCount} 条受阻`
                : `${boundRoutes.length} 条池化线路`,
        badgeTone: (boundRoutes.length === 0
          ? "muted"
          : allBlocked
            ? "bad"
            : blockedBoundCount > 0
              ? "warning"
              : "good") as "good" | "warning" | "bad" | "muted" | "dual",
        summary:
          boundRoutes.length === 0
            ? `中转池「${name}」当前没有已绑定的池化线路，因此未在拓扑流向中连线；可在「高级管理」查看成员或在「新增线路」时选用。`
            : `中转池「${name}」共绑定 ${boundRoutes.length} 条池化线路、配置 ${pool.members.length} 个成员。${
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
      return {
        heading: `池成员：${name}（属于 ${pool.name}）`,
        badge: member.drained ? "已排空" : member.nodeSuspended ? "节点暂停" : member.runtimeReady ? "成员就绪" : "成员未就绪",
        badgeTone: (member.drained || member.nodeSuspended ? "warning" : member.runtimeReady ? "good" : "muted") as
          | "good"
          | "warning"
          | "bad"
          | "muted"
          | "dual",
        summary: `期望配置：${member.drained ? "成员已排空" : "参与选路"} · 节点回执：${member.runtimeReady ? "已就绪" : "未就绪"} · 涉及 ${memberPaths.length} 条完整三跳路径。`,
        directRoutes: [] as TopologyTwoHopEdge[],
        relayRoutes: [] as typeof topologyModel.legacyEdges,
        pooledPaths: memberPaths,
        entryRuntime: undefined as Runtime | undefined,
        landingRuntime: inventory.runtimes.find((r) => r.id === selection.nodeId),
        poolView: pool,
      };
    }
    return null;
  }, [allInventoryPools, dualEntryByLanding, dualLandingByEntry, inventory.routes, inventory.runtimes, nodeTitle, selection, topologyModel.allFullPaths, topologyModel.legacyEdges, topologyModel.twoHopEdges]);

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
      const partner = dualLandingByEntry.get(hovered.id);
      return `入口 ${nodeTitle(hovered.id)}${partner ? `（同主机双角色，兼作出口 ${nodeTitle(partner)}）` : ""}：点击可固定查看完整转发路线与状态。`;
    }
    if (hovered?.kind === "landing") {
      const partner = dualEntryByLanding.get(hovered.id);
      return `固定出口 ${nodeTitle(hovered.id)}${partner ? `（同主机双角色，兼作入口 ${nodeTitle(partner)}）` : ""}：点击可固定查看所有来源入口与状态。`;
    }
    if (hovered?.kind === "legacy-relay") {
      return `固定中转枢纽 ${nodeTitle(normalizeLegacyRelayId(hovered.id))}：点击可查看本机直出与经此中转的完整路径。`;
    }
    if (hovered?.kind === "pool") {
      const pool = allInventoryPools.find((p) => p.id === hovered.id);
      return `动态中转池「${pool?.name ?? hovered.id}」：点击可查看成员状态与各条完整路径。`;
    }
    if (filter === "relay") {
      return `当前高亮 ${summary.fixedRelayRouteCount} 条固定中转线路。`;
    }
    if (filter === "pooled") {
      return `当前高亮 ${summary.pooledRouteCount} 条动态池化线路（共 ${summary.activePoolCount} 个在用中转池）。`;
    }
    if (filter === "direct") {
      return `当前高亮 ${summary.directRouteCount} 条直连转发线路（不经三跳中转）。`;
    }
    if (filter === "dual") {
      return `当前高亮同主机双角色节点：${summary.dualRoleHosts.map((h) => nodeTitle(h.landingId, h.name)).join("、")}（同一台物理主机同时承担入口与落地角色）。`;
    }
    if (summary.totalRouteCount === 0) {
      return "当前尚未配置转发线路；已有节点列于下方，点击顶部「新增线路」即可创建第一条线路。";
    }
    const parts: string[] = [`共 ${summary.totalRouteCount} 条运行线路`];
    if (summary.directRouteCount > 0) parts.push(`${summary.directRouteCount} 条直连`);
    if (summary.fixedRelayRouteCount > 0) parts.push(`${summary.fixedRelayRouteCount} 条固定中转`);
    if (summary.pooledRouteCount > 0) parts.push(`${summary.pooledRouteCount} 条动态池化`);
    return `点击或悬停任意节点即可高亮其完整走向（从哪进 → 经过哪里 → 到哪出）。当前${parts.join("，")}。`;
  }, [allInventoryPools, dualEntryByLanding, dualLandingByEntry, filter, focusContent, hovered, nodeTitle, summary]);

  const dualHostsSubtitle =
    summary.dualRoleHosts.length > 0
      ? ` · ${summary.dualRoleHosts.length} 台双角色（${summary.dualRoleHosts.map((h) => nodeTitle(h.landingId, h.name)).join("、")}）`
      : "";

  const transitTotal = summary.fixedRelayRouteCount + summary.pooledRouteCount;

  return (
    <section className="gl-topology-section gl-corridor-topology" aria-label="交互式线路拓扑图">
      {/* Top Bar: Title + Simulated Traffic Play/Pause */}
      <div className="gl-corridor-topbar">
        <div className="gl-corridor-title-block">
          <div className="gl-corridor-title-row">
            <h2 ref={topologyHeadingRef} tabIndex={-1}>
              线路流向拓扑图
            </h2>
            <span className="gl-corridor-pill" data-tone="sim">
              模拟流量演示 · 非真实实时带宽
            </span>
          </div>
          <p className="gl-context-copy">
            从左到右读懂每条线路：<strong>从哪进（入口）→ 经过哪里（直连或实际中转）→ 到哪出（固定出口）</strong>。
            {prefersReducedMotion ? "（系统已开启减少动态效果，模拟圆点默认静止）" : ""}
          </p>
        </div>

        <div className="gl-corridor-actions">
          <Button
            type="button"
            variant={simRunning && !prefersReducedMotion ? "default" : "outline"}
            className="gl-corridor-sim-btn"
            aria-pressed={simRunning && !prefersReducedMotion}
            disabled={!hasFlowEligiblePaths || prefersReducedMotion}
            title={
              prefersReducedMotion
                ? "系统已开启「减少动态效果」，已停用模拟流量动效"
                : !hasFlowEligiblePaths
                  ? "当前没有已启用且核验通过的可演示路径"
                  : simRunning
                    ? "暂停沿实际配置路径移动的模拟流量圆点"
                    : "按已启用且核验的实际路径播放模拟流量方向演示（非真实流量）"
            }
            onClick={() => setSimRunning((prev) => !prev)}
          >
            {simRunning && !prefersReducedMotion ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            {simRunning && !prefersReducedMotion ? "暂停模拟流量" : "播放模拟流量"}
          </Button>
        </div>
      </div>

      {/* 3-Card Concise KPI Strip (100% inventory-driven) */}
      <div className="gl-corridor-kpis" aria-label="拓扑总览统计">
        <div className="gl-corridor-kpi">
          <span className="gl-corridor-kpi-label">主机与运行角色</span>
          <strong className="gl-corridor-kpi-value">
            {summary.uniqueHostCount} 台主机 / {summary.runtimeRoleCount} 个角色
          </strong>
          <span className="gl-corridor-kpi-sub">
            {summary.entryRoleCount} 个入口 · {summary.landingRoleCount} 个落地{dualHostsSubtitle}
          </span>
        </div>

        <div className="gl-corridor-kpi">
          <span className="gl-corridor-kpi-label">直连转发线路（无中转）</span>
          <strong className="gl-corridor-kpi-value">{summary.directRouteCount} 条直连</strong>
          <span className="gl-corridor-kpi-sub">
            {summary.directRouteCount > 0 ? "由入口直接转发至固定出口，不经三跳中转" : "当前未配置两跳直连线路"}
          </span>
        </div>

        <div className="gl-corridor-kpi">
          <span className="gl-corridor-kpi-label">
            {summary.pooledRouteCount > 0 && summary.fixedRelayRouteCount === 0
              ? "动态中转池转发"
              : summary.pooledRouteCount > 0
                ? "中转转发线路（固定 / 池化）"
                : "当前经固定中转"}
          </span>
          <strong className="gl-corridor-kpi-value">
            {transitTotal > 0
              ? summary.pooledRouteCount > 0 && summary.fixedRelayRouteCount === 0
                ? `${summary.pooledRouteCount} 条池化中转`
                : summary.pooledRouteCount > 0
                  ? `${transitTotal} 条中转`
                  : `${summary.fixedRelayRouteCount} 条固定中转`
              : "0 条中转线路"}
          </strong>
          <span className="gl-corridor-kpi-sub">
            {summary.pooledRouteCount > 0 && summary.fixedRelayRouteCount > 0
              ? `${summary.pooledRouteCount} 条经 ${summary.activePoolCount} 个中转池 · ${summary.fixedRelayRouteCount} 条固定中转${summary.blockedPooledRouteCount > 0 ? ` · ${summary.blockedPooledRouteCount} 条阻断` : ""}`
              : summary.pooledRouteCount > 0
                ? `分布在 ${summary.activePoolCount} 个在用中转池${summary.blockedPooledRouteCount > 0 ? ` · 其中 ${summary.blockedPooledRouteCount} 条池空阻断` : ""}`
                : summary.fixedRelayRouteCount > 0
                  ? "当前按已配置固定单中转路径运行"
                  : "当前未配置三跳中转线路"}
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
                池化中转（{summary.pooledRouteCount}）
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
                直连转发（{summary.directRouteCount}）
              </button>
            ) : null}
            {summary.dualRoleHosts.length > 0 ? (
              <button
                type="button"
                aria-pressed={filter === "dual"}
                onClick={() => {
                  setFilter("dual");
                  setSelection(null);
                }}
              >
                查看双角色主机（{summary.dualRoleHosts.map((h) => nodeTitle(h.landingId, h.name)).join("、")}）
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
                动态中转池
              </span>
            ) : null}
            {summary.directRouteCount > 0 ? (
              <span className="gl-corridor-legend-item">
                <span className="gl-corridor-swatch-line" data-tone="direct" />
                直连转发
              </span>
            ) : null}
            {corridors.some((c) => c.paths.some((p) => p.tone === "blocked")) ? (
              <span className="gl-corridor-legend-item">
                <span className="gl-corridor-swatch-line" data-tone="blocked" />
                池空阻断 / 不可用
              </span>
            ) : null}
            {corridors.some((c) => c.paths.some((p) => p.tone === "warning" || p.badge?.tone === "warning")) ? (
              <span className="gl-corridor-legend-item">
                <span className="gl-corridor-swatch-line" data-tone="warning" />
                部分受阻 / 待核验
              </span>
            ) : null}
            {hasFlowEligiblePaths ? (
              <span className="gl-corridor-legend-item">
                <span className="gl-corridor-swatch-dot" />
                模拟流量圆点（{effectiveSimRunning ? "演示中" : "默认静止"}）
              </span>
            ) : null}
          </div>
        </div>

        {dragFeedback ? (
          <div className="gl-topo-drag-feedback" role="status" aria-live="polite">
            <span>{dragFeedback}</span>
            <button
              type="button"
              className="gl-icon-button"
              aria-label="关闭拖放提示"
              onClick={() => setDragFeedback("")}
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
              {summary.runtimeRoleCount === 0
                ? "当前尚无已登记的入口或落地节点。"
                : "当前尚未配置转发线路；下方已列出所有在线/备选节点，点击顶部「新增线路」即可创建第一条线路。"}
            </p>
          </div>
        ) : (
          <div ref={canvasRef} className="gl-topology-canvas gl-corridor-canvas">
            <svg
              ref={svgRef}
              className="gl-topology-svg gl-corridor-svg"
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              role="group"
              aria-label={`线路流向拓扑图：${summary.uniqueHostCount} 台主机，${summary.runtimeRoleCount} 个角色，${summary.totalRouteCount} 条转发线路`}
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
                  ...c.entries.map((entry) => (
                    <clipPath key={`clip-${entry.key}`} id={`${svgId}-clip-${entry.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`}>
                      <rect x={entry.x + 24} y={entry.y + 2} width={entry.width - (entry.rightLabel ? 104 : 36)} height={entry.height - 4} />
                    </clipPath>
                  )),
                  ...(c.hub
                    ? [
                        <clipPath key={`clip-hub-${c.hub.id}`} id={`${svgId}-clip-hub-${c.hub.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`}>
                          <rect x={c.hub.x + 14} y={c.hub.y + 42} width={c.hub.width - 28} height={32} />
                        </clipPath>,
                      ]
                    : []),
                  ...c.exits.map((ex) => (
                    <clipPath key={`clip-${ex.key}`} id={`${svgId}-clip-${ex.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`}>
                      <rect x={ex.x + 12} y={ex.y + 34} width={ex.width - 24} height={28} />
                    </clipPath>
                  )),
                ])}
              </defs>

              {/* Column Guide Header */}
              <g className="gl-corridor-col-guides" aria-hidden="true">
                <rect x={20} y={6} width={328} height={36} rx={9} className="gl-corridor-guide-box" />
                <text x={36} y={29} className="gl-corridor-guide-text">
                  ① 从哪进 · 入口（{summary.activeEntryCount} 转发{summary.nativeOnlyEntryCount > 0 ? ` + ${summary.nativeOnlyEntryCount} 下方直连` : ""}）
                </text>

                <rect x={430} y={6} width={444} height={36} rx={9} className="gl-corridor-guide-box" />
                <text x={446} y={29} className="gl-corridor-guide-text">
                  ② 经过哪里 · 实际转发方式（直连 / 中转）
                </text>

                <rect x={1012} y={6} width={328} height={36} rx={9} className="gl-corridor-guide-box" />
                <text x={1028} y={29} className="gl-corridor-guide-text">
                  ③ 到哪出 · 固定出口（{summary.activeLandingCount} 在用{summary.standbyLandingCount > 0 ? ` + ${summary.standbyLandingCount} 备选` : ""}）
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
                  <text x={corridor.x + 18} y={corridor.y + 25} className="gl-corridor-band-title">
                    {truncateSvgText(corridor.title, 360, 13)}
                  </text>
                  <text
                    x={corridor.x + 18 + Math.min(370, Math.ceil(estimateSvgTextWidth(corridor.title, 13) + 16))}
                    y={corridor.y + 25}
                    className="gl-corridor-band-sub"
                  >
                    {truncateSvgText(corridor.subtitle, 880, 12)}
                  </text>

                  {/* Sub-brackets (e.g. multi-hop entries vs direct-only-to-hub entry) */}
                  {corridor.brackets.map((b, bIdx) => (
                    <g key={`${corridor.id}-b-${bIdx}`}>
                      <rect
                        x={b.x}
                        y={b.y}
                        width={b.width}
                        height={b.height}
                        rx={11}
                        className="gl-corridor-subbracket"
                        data-tone={b.tone}
                      />
                      <text x={b.x + 12} y={b.y + 18} className="gl-corridor-subbracket-label" data-tone={b.tone}>
                        {truncateSvgText(b.label, b.width - 24, 11)}
                      </text>
                    </g>
                  ))}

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
                        data-tone={edge.tone}
                        data-flow-eligible={edge.flowEligible ? "true" : "false"}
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
                    const w = Math.max(150, Math.ceil(estimateSvgTextWidth(b.text, 11.5) + 26));
                    const anyPathMatched = corridor.paths.some(isPathMatched);
                    return (
                      <g
                        className="gl-corridor-inline-badge"
                        data-tone={b.tone}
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

                  {/* Simulated Traffic Particles ONLY on flowEligible paths */}
                  {particleTracks
                    .filter((t) => corridor.paths.some((p) => p.id === t.pathId))
                    .map((track) => {
                      const matched = isPathMatched(track.path);
                      const fallback = parseCubicFallbackPoint(track.d, track.phase);
                      return (
                        <g
                          key={track.key}
                          className="gl-topo-sim-particle"
                          data-path-id={track.pathId}
                          data-flow-kind={track.kind}
                          data-tone={track.tone}
                          data-dimmed={(isFilteringOrFocused && !matched) || undefined}
                          pointerEvents="none"
                        >
                          <circle
                            ref={(el) => {
                              const prev = particleDomRef.current.get(track.key) ?? { halo: null, tail: null, head: null };
                              prev.halo = el;
                              particleDomRef.current.set(track.key, prev);
                            }}
                            cx={fallback.x}
                            cy={fallback.y}
                            r={7.5}
                            className="gl-sim-dot-halo"
                          />
                          <circle
                            ref={(el) => {
                              const prev = particleDomRef.current.get(track.key) ?? { halo: null, tail: null, head: null };
                              prev.tail = el;
                              particleDomRef.current.set(track.key, prev);
                            }}
                            cx={fallback.x}
                            cy={fallback.y}
                            r={2.2}
                            className="gl-sim-dot-tail"
                          />
                          <circle
                            ref={(el) => {
                              const prev = particleDomRef.current.get(track.key) ?? { halo: null, tail: null, head: null };
                              prev.head = el;
                              particleDomRef.current.set(track.key, prev);
                            }}
                            cx={fallback.x}
                            cy={fallback.y}
                            r={4}
                            className="gl-sim-dot-head"
                          />
                        </g>
                      );
                    })}

                  {/* Left Entry Cards */}
                  {corridor.entries.map((entry: CorridorEntryCard) => {
                    const selected = selection?.kind === "entry" && selection.id === entry.entryId;
                    const matched = !isFilteringOrFocused || matchedCorridorSet.entryMatch.has(entry.entryId);
                    const clipId = `${svgId}-clip-${entry.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
                    const singleLine = !entry.sublabel;
                    return (
                      <g
                        key={entry.key}
                        className="gl-corridor-node gl-topo-card"
                        data-node-kind="entry"
                        data-node-id={entry.entryId}
                        data-tone={entry.tone}
                        data-selected={selected || undefined}
                        data-dimmed={!matched || undefined}
                        role="button"
                        tabIndex={0}
                        aria-pressed={selected}
                        aria-label={`入口 ${entry.name}${entry.sublabel ? ` · ${entry.sublabel}` : ""}`}
                        onMouseEnter={() => setHovered({ kind: "entry", id: entry.entryId })}
                        onMouseLeave={() => setHovered((prev) => (prev?.kind === "entry" && prev.id === entry.entryId ? null : prev))}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          togglePointerSelection({ kind: "entry", id: entry.entryId });
                        }}
                        onKeyDown={(ev) => handleSvgActivate(ev, () => toggleSelection({ kind: "entry", id: entry.entryId }))}
                      >
                        <title>{nodeTitle(entry.entryId, entry.name)}</title>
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
                          cy={entry.y + entry.height / 2}
                          r={3.8}
                          className="gl-corridor-status-dot"
                          data-tone={entry.suspended ? "warning" : entry.ready ? "good" : "muted"}
                        />
                        <text
                          x={entry.x + 26}
                          y={singleLine ? entry.y + entry.height / 2 + 4 : entry.y + 18}
                          clipPath={`url(#${clipId})`}
                          className="gl-corridor-node-title gl-topo-card-title"
                        >
                          {truncateSvgText(nodeTitle(entry.entryId, entry.name), entry.width - (entry.rightLabel ? 106 : 38), 12.5)}
                        </text>
                        {entry.sublabel ? (
                          <text x={entry.x + 26} y={entry.y + 33} className="gl-corridor-node-sub">
                            {truncateSvgText(entry.sublabel, entry.width - 38, 10.5)}
                          </text>
                        ) : null}
                        {entry.rightLabel ? (
                          <text
                            x={entry.x + entry.width - 12}
                            y={entry.y + entry.height / 2 + 4}
                            textAnchor="end"
                            className="gl-corridor-node-sub"
                          >
                            {entry.rightLabel}
                          </text>
                        ) : null}
                        <circle
                          cx={entry.x + entry.width}
                          cy={entry.y + entry.height / 2}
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
                    const matched = !isFilteringOrFocused || matchedCorridorSet.hubMatch.has(hub.id);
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
                    const hubDisplayName = isPool ? hub.name : nodeTitle(hub.id, hub.name);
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

                        {/* Fixed-relay breakdown sub-chips */}
                        {!isPool && hub.directCount > 0 ? (
                          <>
                            <rect x={hub.x + 14} y={hub.y + 98} width={186} height={50} rx={9} className="gl-corridor-subchip" data-tone="direct" />
                            <text x={hub.x + 26} y={hub.y + 118} className="gl-corridor-subchip-title" data-tone="direct">
                              本机直连落地
                            </text>
                            <text x={hub.x + 26} y={hub.y + 136} className="gl-corridor-node-sub">
                              {hub.directCount} 条（直接本机出站）
                            </text>

                            <rect x={hub.x + 212} y={hub.y + 98} width={186} height={50} rx={9} className="gl-corridor-subchip" data-tone="relay" />
                            <text x={hub.x + 224} y={hub.y + 118} className="gl-corridor-subchip-title" data-tone="relay">
                              固定单中转转发
                            </text>
                            <text x={hub.x + 224} y={hub.y + 136} className="gl-corridor-node-sub">
                              {hub.transitCount} 条 → 下游固定出口
                            </text>
                          </>
                        ) : !isPool ? (
                          <>
                            <rect x={hub.x + 14} y={hub.y + 94} width={hub.width - 28} height={32} rx={8} className="gl-corridor-subchip" data-tone="relay" />
                            <text x={hub.x + 26} y={hub.y + 114} className="gl-corridor-subchip-title" data-tone="relay">
                              固定单中转转发 · {hub.transitCount} 条线路
                            </text>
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
                          const memberDisplayName = nodeTitle(m.nodeId, m.name);
                          return (
                            <g
                              key={`${m.poolId}:${m.nodeId}`}
                              className="gl-topo-member-pill gl-corridor-member-pill"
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

                  {/* Right Fixed Exit Cards */}
                  {corridor.exits.map((ex: CorridorExitCard) => {
                    const selected = selection?.kind === "landing" && selection.id === ex.landingId;
                    const matched = !isFilteringOrFocused || matchedCorridorSet.landingMatch.has(ex.landingId);
                    const clipId = `${svgId}-clip-${ex.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
                    const badgeW = Math.min(132, Math.max(66, Math.ceil(estimateSvgTextWidth(ex.badgeText, 10.5) + 18)));
                    const secW = ex.secondaryBadge
                      ? Math.min(144, Math.max(58, Math.ceil(estimateSvgTextWidth(ex.secondaryBadge, 10.5) + 18)))
                      : 0;
                    const exitRt = inventory.runtimes.find((r) => r.id === ex.landingId);
                    const exitDraggable =
                      !ex.sameHostDirectOut && canDragToPool && isRelayPoolCandidateRuntime(exitRt);
                    const isDraggingExit =
                      exitDraggable && activeDrag?.sourceKind === "landing" && activeDrag.nodeId === ex.landingId;
                    const exitHandleX = ex.x + ex.width - 28;
                    const exitHandleY = ex.y + 8;
                    const exitDisplayName = ex.sameHostDirectOut ? ex.name : nodeTitle(ex.landingId, ex.name);
                    return (
                      <g
                        key={ex.key}
                        className="gl-corridor-node gl-topo-card"
                        data-node-kind="landing"
                        data-node-id={ex.landingId}
                        data-same-host-direct={ex.sameHostDirectOut ? "true" : undefined}
                        data-dual-role={ex.dualEntryId ? "true" : undefined}
                        data-tone={ex.tone}
                        data-blocked={ex.blocked ? "true" : undefined}
                        data-selected={selected || undefined}
                        data-dragging={isDraggingExit || undefined}
                        data-dimmed={(!matched && !activeDrag) || undefined}
                        role="button"
                        tabIndex={0}
                        aria-pressed={selected}
                        aria-label={`固定出口 ${ex.sameHostDirectOut ? nodeName(ex.landingId) : ex.name} · ${ex.badgeText}`}
                        onMouseEnter={() => setHovered({ kind: "landing", id: ex.landingId })}
                        onMouseLeave={() => setHovered((prev) => (prev?.kind === "landing" && prev.id === ex.landingId ? null : prev))}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          togglePointerSelection({ kind: "landing", id: ex.landingId });
                        }}
                        onKeyDown={(ev) => handleSvgActivate(ev, () => toggleSelection({ kind: "landing", id: ex.landingId }))}
                      >
                        <title>{ex.sameHostDirectOut ? `${nodeTitle(ex.landingId)}（本机直出）` : exitDisplayName}</title>
                        <rect
                          x={ex.x}
                          y={ex.y}
                          width={ex.width}
                          height={ex.height}
                          rx={11}
                          className="gl-corridor-exit-box"
                          data-tone={ex.dualEntryId ? "dual" : ex.tone}
                          data-same-host-direct={ex.sameHostDirectOut ? "true" : undefined}
                          strokeDasharray={ex.blocked ? "6 4" : undefined}
                        />
                        <rect x={ex.x + 12} y={ex.y + 11} width={badgeW} height={20} rx={10} className="gl-corridor-exit-badge" data-tone={ex.tone} />
                        <text x={ex.x + 12 + badgeW / 2} y={ex.y + 25} textAnchor="middle" className="gl-corridor-exit-badge-text" data-tone={ex.tone}>
                          {ex.badgeText}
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
                        {ex.height >= 96 ? (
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
        )}

        {/* Quiet Bottom Docks: Nodes without active forwarding routes */}
        {nativeOnlyEntries.length > 0 || standbyLandings.length > 0 ? (
          <div className="gl-corridor-dock-grid" aria-label="未配置转发路径的节点">
            <div className="gl-corridor-dock-box">
              <div className="gl-corridor-dock-head">
                <h3>仅入口直连 · 无转发线路（{nativeOnlyEntries.length} 个入口角色）</h3>
                <span>客户端可直连本机出站，未绑定转发目标</span>
              </div>
              {nativeOnlyEntries.length === 0 ? (
                <p className="gl-context-copy">全部入口均已配置转发线路。</p>
              ) : (
                <div className="gl-corridor-dock-chips">
                  {nativeOnlyEntries.map((entry) => {
                    const selected = selection?.kind === "entry" && selection.id === entry.id;
                    const linkedSelected =
                      Boolean(entry.dualLandingId) &&
                      ((selection?.kind === "landing" && selection.id === entry.dualLandingId) ||
                        (hovered?.kind === "landing" && hovered.id === entry.dualLandingId));
                    const matched = !isFilteringOrFocused || matchedCorridorSet.entryMatch.has(entry.id);
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        className="gl-corridor-dock-chip"
                        data-node-kind="entry"
                        data-node-id={entry.id}
                        data-dual-role={entry.dualLandingId ? "true" : undefined}
                        data-selected={selected || linkedSelected || undefined}
                        data-dimmed={!matched || undefined}
                        aria-pressed={selected}
                        onMouseEnter={() => setHovered({ kind: "entry", id: entry.id })}
                        onMouseLeave={() => setHovered((prev) => (prev?.kind === "entry" && prev.id === entry.id ? null : prev))}
                        onClick={() => toggleSelection({ kind: "entry", id: entry.id })}
                      >
                        <span className="gl-corridor-dot" data-tone={entry.suspended ? "warning" : entry.ready ? "good" : "muted"} />
                        <span><NodeLabel name={entry.name} regionCode={regions?.get(entry.id)} /></span>
                        <span className="gl-corridor-dock-tag">
                          {entry.dualLandingId ? "同主机双角色 ↗ 出口" : entry.ready ? "入口就绪" : "未就绪"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="gl-corridor-dock-box">
              <div className="gl-corridor-dock-head">
                <h3>未绑线落地节点（{standbyLandings.length} 个落地角色）</h3>
                <span>当前未承载转发线路，可用于新建线路</span>
              </div>
              {standbyLandings.length === 0 ? (
                <p className="gl-context-copy">全部落地均已在上方走廊中使用。</p>
              ) : (
                <div className="gl-corridor-dock-chips">
                  {standbyLandings.map((landing) => {
                    const selected = selection?.kind === "landing" && selection.id === landing.id;
                    const matched = !isFilteringOrFocused || matchedCorridorSet.landingMatch.has(landing.id);
                    return (
                      <button
                        key={landing.id}
                        type="button"
                        className="gl-corridor-dock-chip"
                        data-node-kind="landing"
                        data-node-id={landing.id}
                        data-dual-role={landing.dualEntryId ? "true" : undefined}
                        data-selected={selected || undefined}
                        data-dimmed={!matched || undefined}
                        aria-pressed={selected}
                        onMouseEnter={() => setHovered({ kind: "landing", id: landing.id })}
                        onMouseLeave={() => setHovered((prev) => (prev?.kind === "landing" && prev.id === landing.id ? null : prev))}
                        onClick={() => toggleSelection({ kind: "landing", id: landing.id })}
                      >
                        <span className="gl-corridor-dot" data-tone={landing.suspended ? "warning" : landing.ready ? "good" : "muted"} />
                        <span><NodeLabel name={landing.name} regionCode={regions?.get(landing.id)} /></span>
                        <span className="gl-corridor-dock-tag">
                          {landing.dualEntryId ? "同主机双角色" : landing.ready ? "备选就绪" : "未就绪"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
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
              <span className="gl-status" data-tone={focusContent.badgeTone === "dual" ? "good" : focusContent.badgeTone}>
                {focusContent.badge}
              </span>
            </div>
            <div className="gl-corridor-focus-actions">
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

          {focusContent.directRoutes.length > 0 ? (
            <div className="gl-corridor-focus-list">
              <h4>直连转发线路（{focusContent.directRoutes.length} 条）</h4>
              <ul>
                {focusContent.directRoutes.map((edge) => {
                  const st = twoHopStatusText(edge);
                  return (
                    <li key={edge.id}>
                      <span>
                        <strong><NodeLabel name={nodeName(edge.entryId)} regionCode={regions?.get(edge.entryId)} /></strong> →{" "}
                        <strong><NodeLabel name={nodeName(edge.landingId)} regionCode={regions?.get(edge.landingId)} /></strong>
                        {edge.isIpv4Split ? "（IPv4 分流）" : ""}
                        {inventory.accounts.length > 1 ? ` · ${accountName(edge.route.accountId)} · #${edge.route.id}` : ""}
                      </span>
                      <span className="gl-status" data-tone={st.tone}>
                        {st.text}
                      </span>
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
                  return (
                    <li key={edge.id}>
                      <span>
                        <strong><NodeLabel name={nodeName(edge.entryId)} regionCode={regions?.get(edge.entryId)} /></strong> →{" "}
                        <NodeLabel name={nodeName(edge.relayNodeId)} regionCode={regions?.get(edge.relayNodeId)} /> →{" "}
                        <strong><NodeLabel name={nodeName(edge.landingId)} regionCode={regions?.get(edge.landingId)} /></strong>
                        {inventory.accounts.length > 1 ? ` · ${accountName(edge.route.accountId)} · #${edge.route.id}` : ""}
                      </span>
                      <span className="gl-status" data-tone={tone}>
                        {label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {focusContent.pooledPaths.length > 0 ? (
            <div className="gl-corridor-focus-list">
              <h4>池化三跳完整路径（{focusContent.pooledPaths.length} 条）</h4>
              <ul>
                {focusContent.pooledPaths.map((path) => {
                  const st = fullPathStatusText(path);
                  return (
                    <li key={path.id}>
                      <span>
                        <strong><NodeLabel name={nodeName(path.entryId)} regionCode={regions?.get(path.entryId)} /></strong> → #{path.memberOrder}{" "}
                        <NodeLabel name={nodeName(path.relayNodeId)} regionCode={regions?.get(path.relayNodeId)} /> →{" "}
                        <strong><NodeLabel name={nodeName(path.egressId)} regionCode={regions?.get(path.egressId)} /></strong>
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
        </section>
      ) : null}

      <p className="gl-corridor-footnote">
        说明：模拟流量圆点仅按已启用且核验通过的配置路径示意方向，不代表实时流量大小或带宽；已停用、待核验或池空阻断路径不会展示流动圆点。
      </p>
    </section>
  );
}
