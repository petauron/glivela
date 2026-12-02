import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Layers, List, Network, Plus, RefreshCw, Settings2, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectControl } from "@/components/SelectControl";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { RouteLatency } from "./RouteLatency";
import type { SpeedBody, SpeedList } from "./LinkSpeed";
import { useControlRequest } from "./ControlAccess";
import { NodeLabel } from "./NodeLabel";
import { formatNodeWithFlag } from "./control-format";
import { buildPoolAddExitPreset, poolExitAccounts } from "./corridor-quick-add-model";
import type {
  BusinessTelemetryRouteEvent,
  Inventory,
  RelayPoolMemberView,
  RelayPoolView,
  SocketCutoverPlan,
} from "./control-types";
import {
  MAX_DRAIN_REASON_RUNES,
  advanceRouteTrafficTracker,
  applyRouteTelemetryEvents,
  buildRelayPoolChangePayload,
  canStartSocketCutover,
  createEmptyRouteTrafficTracker,
  cutoverConsumerKindLabel,
  cutoverPhaseLabel,
  effectiveEntryObservatory,
  formatRevisionReceipt,
  isCutoverConsumerMigratable,
  isRelayPoolCandidateRuntime,
  isValidDrainReason,
  isZeroTimestamp,
  normalizeRelayPoolMember,
  resolveAllRouteTraffic,
  type InspectedCutoverState,
  type RelayHostAddresses,
  type RouteTrafficTrackerState,
  type TopologySelection,
} from "./relay-pool-model";
import { EntryObservatoryEditor, RelayPoolEditor } from "./RelayPoolForms";
import { RelayTopology } from "./RelayTopology";
import { RouteOverview } from "./RouteOverview";
import type { RouteListRequest } from "./node-routes";
import { RouteWorkspace } from "./RouteWorkspace";
import { LandingGroupWorkspace, landingGroupTopology } from "./LandingGroups";
import type { RouteCanvasPreset } from "./route-canvas-model";
import { accountDisplayLabel, type RouteAttention, type SubscriptionOrderView } from "./route-delivery";
import { singleHopPublication, SingleHopPublishStatus } from "./SingleHopPublication";
import { usePrivacy } from "./PrivacyContext";

export type RouteWorkspaceView = "overview" | "list" | "topology" | "manage";
type SubTab = "pools" | "landings" | "observatory" | "cutover";
type PoolEditorTarget =
  | { mode: "create" }
  | { mode: "edit"; id: string; appendNodeId?: string; seq?: number }
  | null;

const emptyLoadSpeeds = async (body: SpeedBody, signal?: AbortSignal): Promise<SpeedList> => {
  if (body.afterRevision) {
    return new Promise<SpeedList>((_resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
  }
  return { revision: "0", channels: [], tests: [] };
};

export function RelayPoolWorkspace({
  inventory,
  names,
  regions,
  relayHostAddresses,
  disabled,
  standalone = false,
  active = true,
  networkActive,
  view: controlledView,
  defaultView = "overview",
  onViewChange,
  save,
  latency,
  loadSpeeds,
  focusRouteRequest,
  onFocusRouteResolved,
  onRefreshInventory,
  onOpenAccountSubscription,
  onOpenNodes,
  onCreateRoute,
  onCreateTwoHop,
  onCreateAccount,
  routeAttention,
  routeListRequest,
  onOpenRouteDetail,
  businessStreamLive = false,
  inventorySnapshotSeq,
  telemetryQueue,
}: {
  inventory: Inventory;
  names: Map<string, string>;
  regions?: Map<string, string>;
  relayHostAddresses?: ReadonlyMap<string, RelayHostAddresses>;
  disabled: boolean;
  standalone?: boolean;
  active?: boolean;
  networkActive?: boolean;
  view?: RouteWorkspaceView;
  defaultView?: RouteWorkspaceView;
  onViewChange?: (view: RouteWorkspaceView) => void;
  save: (operation: string, body: unknown) => Promise<boolean>;
  latency: {
    values: Map<string, RouteLatency>;
    now: number;
    busy?: boolean;
    error: string;
    refresh?: (force?: boolean) => Promise<void>;
  };
  loadSpeeds?: (body: SpeedBody, signal?: AbortSignal) => Promise<SpeedList>;
  focusRouteRequest?: { seq: number; routeId: string; accountId?: string; entryId?: string; egressId?: string; label?: string } | null;
  onFocusRouteResolved?: (seq: number) => void;
  onRefreshInventory?: () => void;
  onOpenAccountSubscription?: (accountId: string, routeIds?: string[]) => void;
  onOpenNodes?: () => void;
  onCreateRoute?: (preset?: RouteCanvasPreset) => void;
  onCreateTwoHop?: () => void;
  onCreateAccount?: () => void;
  routeAttention?: ReadonlyMap<string, RouteAttention>;
  routeListRequest?: RouteListRequest;
  onOpenRouteDetail?: (route: Inventory["routes"][number], landingId?: string) => void;
  businessStreamLive?: boolean;
  inventorySnapshotSeq?: number;
  telemetryQueue?: readonly { seq: number; routes: BusinessTelemetryRouteEvent[] }[];
}) {
  const effectiveNetworkActive = networkActive ?? active;
  const privacy = usePrivacy();
  const manage = useControlRequest();
  const [uncontrolledView, setUncontrolledView] = useState<RouteWorkspaceView>(defaultView);
  const view: RouteWorkspaceView = controlledView ?? uncontrolledView;
  const [nativeExpanded, setNativeExpanded] = useState(false);
  const [nativeAccountId, setNativeAccountId] = useState("");
  const [nativeReadSeq, setNativeReadSeq] = useState(0);
  const [nativeRead, setNativeRead] = useState<{ key: string; phase: "loading" | "loaded" | "error"; view?: SubscriptionOrderView }>();
  const nativeAccounts = inventory.accounts.filter(({ entryIds }) => entryIds?.length);
  const nativeAccount = nativeAccounts.length === 1
    ? nativeAccounts[0]
    : nativeAccounts.find(({ account }) => account.id === nativeAccountId);
  const selectedNativeId = nativeAccount?.account.id;
  const nativeReadKey = nativeAccount
    ? `${nativeAccount.account.id}/${nativeAccount.account.desiredRevision}/${inventory.availability?.revision ?? ""}/${inventorySnapshotSeq ?? 0}/${nativeReadSeq}`
    : undefined;
  const currentNativeRead = nativeRead?.key === nativeReadKey ? nativeRead : undefined;
  const nativeItems = currentNativeRead?.phase === "loaded" ? currentNativeRead.view?.items : undefined;
  const nativePublication = useMemo(() => singleHopPublication(nativeItems), [nativeItems]);
  const canReadNative = effectiveNetworkActive && inventory.state === "owned" && nativeExpanded && view !== "manage";
  useEffect(() => {
    if (!canReadNative || !selectedNativeId || !nativeReadKey) {
      setNativeRead(undefined);
      return;
    }
    const controller = new AbortController();
    setNativeRead({ key: nativeReadKey, phase: "loading" });
    void manage<SubscriptionOrderView>("subscription-order", { accountId: selectedNativeId }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setNativeRead({ key: nativeReadKey, phase: "loaded", view: result });
      })
      .catch(() => {
        if (!controller.signal.aborted) setNativeRead({ key: nativeReadKey, phase: "error" });
      });
    return () => controller.abort();
  }, [canReadNative, manage, nativeReadKey, selectedNativeId]);
  const nativeEntries = useMemo(() => {
    const byEntry = new Map<string, string[]>();
    for (const { account, entryIds } of inventory.accounts) {
      for (const entryId of entryIds ?? []) {
        const accounts = byEntry.get(entryId);
        if (accounts) accounts.push(account.id);
        else byEntry.set(entryId, [account.id]);
      }
    }
    return [...byEntry].sort(([a], [b]) => (names.get(a) ?? a).localeCompare(names.get(b) ?? b) || a.localeCompare(b));
  }, [inventory.accounts, names]);
  const [listMounted, setListMounted] = useState(view === "list");
  useEffect(() => {
    if (view === "list") setListMounted(true);
  }, [view]);
  const setView = (next: RouteWorkspaceView) => {
    if (controlledView === undefined) setUncontrolledView(next);
    onViewChange?.(next);
  };
  const effectiveDisabled = disabled || !active;
  const manageDisabled = effectiveDisabled || view !== "manage";
  const routeLatency = useMemo(
    () => ({
      values: latency.values,
      now: latency.now,
      busy: latency.busy ?? false,
      error: latency.error,
      refresh: latency.refresh ?? (async () => {}),
    }),
    [latency.busy, latency.error, latency.now, latency.refresh, latency.values],
  );
  const lastRoutesRef = useRef(inventory.routes);
  const lastSnapshotSeqRef = useRef(inventorySnapshotSeq);
  const lastTelemetrySeqRef = useRef(0);
  const [routeTrafficTracker, setRouteTrafficTracker] = useState<RouteTrafficTrackerState>(() =>
    advanceRouteTrafficTracker(createEmptyRouteTrafficTracker(), inventory.routes, Date.now()),
  );
  useEffect(() => {
    const snapshotChanged =
      inventorySnapshotSeq !== undefined
        ? lastSnapshotSeqRef.current !== inventorySnapshotSeq
        : lastRoutesRef.current !== inventory.routes;
    const pendingEntries = (telemetryQueue ?? []).filter((entry) => entry.seq > lastTelemetrySeqRef.current);
    if (!snapshotChanged && pendingEntries.length === 0) return;
    const now = Date.now();
    if (snapshotChanged) {
      lastRoutesRef.current = inventory.routes;
      lastSnapshotSeqRef.current = inventorySnapshotSeq;
    }
    if (pendingEntries.length > 0) {
      lastTelemetrySeqRef.current = pendingEntries[pendingEntries.length - 1].seq;
    }
    setRouteTrafficTracker((prev) => {
      let next = snapshotChanged ? advanceRouteTrafficTracker(prev, inventory.routes, now) : prev;
      for (const entry of pendingEntries) {
        if (entry.routes.length > 0) {
          next = applyRouteTelemetryEvents(next, entry.routes, now);
        }
      }
      return next;
    });
  }, [inventory.routes, inventorySnapshotSeq, telemetryQueue]);
  const routeTraffic = useMemo(
    () => resolveAllRouteTraffic(routeTrafficTracker, inventory.routes, latency.now, businessStreamLive),
    [routeTrafficTracker, inventory.routes, latency.now, businessStreamLive],
  );
  const [topologyFocus, setTopologyFocus] = useState<{ seq: number; selection: TopologySelection } | undefined>(undefined);
  const displayInventory = useMemo(() => privacy.displayInventory(inventory), [inventory, privacy]);
  const displayNames = useMemo(() => privacy.displayNames(names), [names, privacy]);
  const groupedOverview = useMemo(() => landingGroupTopology(displayInventory, displayNames), [displayInventory, displayNames]);
  const [subTab, setSubTab] = useState<SubTab>("pools");
  const manageTabRefs = useRef<Record<SubTab, HTMLButtonElement | null>>({
    pools: null,
    landings: null,
    observatory: null,
    cutover: null,
  });
  const pendingManageFocus = useRef<SubTab | null>(null);
  const [poolEditorTarget, setPoolEditorTarget] = useState<PoolEditorTarget>(null);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [drainTarget, setDrainTarget] = useState<{ poolId: string; nodeId: string } | null>(null);
  const [drainReason, setDrainReason] = useState("");
  const [drainResumeAt, setDrainResumeAt] = useState("");
  const [drainError, setDrainError] = useState("");
  const [confirmRemoveMember, setConfirmRemoveMember] = useState<string>("");
  const [confirmDeletePool, setConfirmDeletePool] = useState<string>("");
  const [cutoverPlans, setCutoverPlans] = useState<Record<string, InspectedCutoverState>>({});
  const [inspectError, setInspectError] = useState("");
  const inspectSeq = useRef<Record<string, number>>({});
  const inspectAbort = useRef<Record<string, AbortController>>({});

  useEffect(() => {
    return () => {
      for (const controller of Object.values(inspectAbort.current)) {
        controller.abort();
      }
      inspectAbort.current = {};
    };
  }, []);

  // Close portal editors and abort background cutover inspect requests whenever leaving the active Routes workspace
  useEffect(() => {
    if (active) return;
    setPoolEditorTarget(null);
    setEditingEntryId(null);
    for (const controller of Object.values(inspectAbort.current)) {
      controller.abort();
    }
    inspectAbort.current = {};
    setCutoverPlans((prev) => {
      const hasPending = Object.values(prev).some((state) => state.pending);
      if (!hasPending) return prev;
      return Object.fromEntries(Object.entries(prev).filter(([, state]) => !state.pending));
    });
  }, [active]);

  // Abort pending cutover pre-checks when leaving the manage view so returning can re-inspect cleanly
  useEffect(() => {
    if (view === "manage") return;
    for (const controller of Object.values(inspectAbort.current)) {
      controller.abort();
    }
    inspectAbort.current = {};
    setCutoverPlans((prev) => {
      const hasPending = Object.values(prev).some((state) => state.pending);
      if (!hasPending) return prev;
      return Object.fromEntries(Object.entries(prev).filter(([, state]) => !state.pending));
    });
  }, [view]);

  const pools = inventory.relayPools ?? [];
  const entries = useMemo(() => inventory.runtimes.filter((rt) => rt.role === "entry"), [inventory.runtimes]);
  const editingPool =
    poolEditorTarget?.mode === "edit" ? pools.find((p) => p.id === poolEditorTarget.id) ?? null : null;
  const showPoolSheet = poolEditorTarget?.mode === "create" || (poolEditorTarget?.mode === "edit" && !!editingPool);
  const editingEntry = editingEntryId ? entries.find((e) => e.id === editingEntryId) ?? null : null;
  const occupiedLandings = useMemo(
    () => inventory.runtimes.filter((rt) => rt.role === "landing" && (rt.occupiedPort24000?.length ?? 0) > 0),
    [inventory.runtimes],
  );
  const cutovers = inventory.socketCutovers ?? [];
  const runtimesById = useMemo(() => new Map(inventory.runtimes.map((rt) => [rt.id, rt])), [inventory.runtimes]);
  const nodeName = (id: string) => (privacy.masked ? privacy.nodeName(id, names.get(id)) : (names.get(id) ?? id));
  const nodeLabelText = (id: string) => formatNodeWithFlag(nodeName(id), regions?.get(id));
  const poolDisplayName = (pool: Pick<RelayPoolView, "id" | "name">) => privacy.poolName(pool.id, pool.name);
  const accountLabelFor = (id: string) => privacy.accountName(id, accountDisplayLabel(inventory.accounts, id));
  const openAddPoolExit = onCreateRoute
    ? (pool: RelayPoolView) => onCreateRoute(buildPoolAddExitPreset(pool))
    : undefined;

  const submitPoolMutation = async (pool: RelayPoolView, nextMembers: RelayPoolMemberView[]) => {
    await save(
      "relay-pools",
      buildRelayPoolChangePayload({
        id: pool.id,
        name: pool.name,
        revision: pool.revision,
        expectedRevision: pool.revision,
        strategy: pool.strategy,
        members: nextMembers,
      }),
    );
  };

  const reorderMember = async (pool: RelayPoolView, index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= pool.members.length) return;
    const copy = [...pool.members];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIndex, 0, moved);
    await submitPoolMutation(pool, copy);
  };

  const submitDrain = async (pool: RelayPoolView, nodeId: string) => {
    setDrainError("");
    const date = drainResumeAt ? new Date(drainResumeAt) : undefined;
    if (date && (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now())) {
      setDrainError("请选择未来的自动恢复时间，或留空改为手动恢复。");
      return;
    }
    const reason = drainReason.trim();
    if (reason && !isValidDrainReason(reason)) {
      setDrainError(`排空原因最多 ${MAX_DRAIN_REASON_RUNES} 个字符，且不能包含换行或控制字符。`);
      return;
    }
    const nextMembers = pool.members.map((member) =>
      member.nodeId === nodeId
        ? {
            ...normalizeRelayPoolMember(member),
            drained: true,
            drainReason: reason || undefined,
            drainResumeAt: date?.toISOString(),
          }
        : normalizeRelayPoolMember(member),
    );
    const ok = await save(
      "relay-pools",
      buildRelayPoolChangePayload({
        id: pool.id,
        name: pool.name,
        revision: pool.revision,
        expectedRevision: pool.revision,
        strategy: pool.strategy,
        members: nextMembers,
      }),
    );
    if (ok) {
      setDrainTarget(null);
      setDrainReason("");
      setDrainResumeAt("");
    }
  };

  const resumeMember = async (pool: RelayPoolView, nodeId: string) => {
    const nextMembers = pool.members.map((member) =>
      member.nodeId === nodeId
        ? {
            ...normalizeRelayPoolMember(member),
            drained: false,
            drainReason: undefined,
            drainResumeAt: undefined,
          }
        : normalizeRelayPoolMember(member),
    );
    await save(
      "relay-pools",
      buildRelayPoolChangePayload({
        id: pool.id,
        name: pool.name,
        revision: pool.revision,
        expectedRevision: pool.revision,
        strategy: pool.strategy,
        members: nextMembers,
      }),
    );
  };

  const removeMemberImmediately = async (pool: RelayPoolView, nodeId: string) => {
    const nextMembers = pool.members.filter((member) => member.nodeId !== nodeId).map(normalizeRelayPoolMember);
    const ok = await save(
      "relay-pools",
      buildRelayPoolChangePayload({
        id: pool.id,
        name: pool.name,
        revision: pool.revision,
        expectedRevision: pool.revision,
        strategy: pool.strategy,
        members: nextMembers,
      }),
    );
    if (ok) setConfirmRemoveMember("");
  };

  const deletePool = async (pool: RelayPoolView) => {
    const ok = await save(
      "relay-pools",
      buildRelayPoolChangePayload({
        id: pool.id,
        name: pool.name,
        revision: pool.revision,
        expectedRevision: pool.revision,
        strategy: pool.strategy,
        members: [],
        delete: true,
      }),
    );
    if (ok) setConfirmDeletePool("");
  };

  const inspectCutover = async (targetNodeId: string, address: string, targetRevision: string) => {
    const key = `${targetNodeId}/${address}`;
    inspectAbort.current[key]?.abort();
    const controller = new AbortController();
    inspectAbort.current[key] = controller;
    const seq = (inspectSeq.current[key] ?? 0) + 1;
    inspectSeq.current[key] = seq;
    setInspectError("");
    // Immediately invalidate prior inspect while re-inspect is in flight so stale previews cannot start.
    setCutoverPlans((prev) => ({
      ...prev,
      [key]: { seq, pending: true },
    }));
    try {
      const plan = await manage<SocketCutoverPlan>(
        "socket-cutover",
        {
          action: "inspect",
          targetNodeId,
          address,
        },
        controller.signal,
      );
      if (controller.signal.aborted || inspectSeq.current[key] !== seq) return;
      setCutoverPlans((prev) => ({
        ...prev,
        [key]: { seq, pending: false, plan, inspectedRevision: targetRevision },
      }));
    } catch (failure) {
      if (controller.signal.aborted || inspectSeq.current[key] !== seq) return;
      const message = failure instanceof Error ? failure.message : "端口 24000 占用检查失败。";
      setInspectError(message);
      setCutoverPlans((prev) => ({
        ...prev,
        [key]: { seq, pending: false, failed: message },
      }));
    } finally {
      if (inspectAbort.current[key] === controller) {
        delete inspectAbort.current[key];
      }
    }
  };

  useEffect(() => {
    if (view !== "manage" || !pendingManageFocus.current) return;
    const target = pendingManageFocus.current;
    if (subTab === target) {
      pendingManageFocus.current = null;
      manageTabRefs.current[target]?.focus();
    }
  }, [view, subTab]);

  const openTopology = (selection?: TopologySelection) => {
    pendingManageFocus.current = null;
    setTopologyFocus((prev) => ({ seq: (prev?.seq ?? 0) + 1, selection: selection ?? null }));
    setView("topology");
  };

  const openManage = (tab?: SubTab) => {
    const target = tab ?? subTab;
    setTopologyFocus(undefined);
    pendingManageFocus.current = target;
    setSubTab(target);
    setView("manage");
  };

  const switchTopView = (next: RouteWorkspaceView) => {
    setTopologyFocus(undefined);
    pendingManageFocus.current = null;
    setView(next);
  };

  const openList = () => {
    switchTopView("list");
  };

  const openAddNodeToPool = (poolId: string, nodeId: string) => {
    if (effectiveDisabled) return;
    const targetPool = pools.find((p) => p.id === poolId);
    if (!targetPool) return;
    if (targetPool.members.some((m) => m.nodeId === nodeId)) return;
    if (!isRelayPoolCandidateRuntime(runtimesById.get(nodeId))) return;
    setPoolEditorTarget((prev) => ({
      mode: "edit",
      id: targetPool.id,
      appendNodeId: nodeId,
      seq: (prev && "seq" in prev ? prev.seq ?? 0 : 0) + 1,
    }));
  };

  return (
    <div className="gl-pools-workspace">
      <div className="gl-workspace-viewbar" role="group" aria-label="线路视图">
        <div className="gl-segment gl-workspace-view-tabs">
          <button type="button" aria-pressed={view === "overview"} onClick={() => switchTopView("overview")}>
            <Layers aria-hidden="true" />
            线路概览
          </button>
          <button type="button" aria-pressed={view === "list"} onClick={() => switchTopView("list")}>
            <List aria-hidden="true" />
            线路列表
          </button>
          <button type="button" aria-pressed={view === "topology"} onClick={() => switchTopView("topology")}>
            <Network aria-hidden="true" />
            拓扑图
          </button>
        </div>
        <Button
          type="button"
          variant={view === "manage" ? "secondary" : "outline"}
          className="gl-workspace-manage-trigger"
          aria-pressed={view === "manage"}
          onClick={() => switchTopView("manage")}
        >
          <SlidersHorizontal aria-hidden="true" />
          高级管理
        </Button>
      </div>

      {view !== "manage" && nativeEntries.length > 0 ? (
        <details className="gl-context-details gl-native-entries" open={nativeExpanded}
          onToggle={(event) => setNativeExpanded(event.currentTarget.open)}>
          <summary>
            <strong>单跳代理</strong>
            <small>入口兼作出口</small>
            <span>{nativeEntries.length} 个账户已授权入口</span>
          </summary>
          <p>入口获授权后，按账户核对本次读取的订阅发布状态。</p>
          <div className="gl-overview-actions">
            {nativeAccounts.length > 1 ? (
              <SelectControl aria-label="核对单跳发布的账户" value={selectedNativeId ?? ""} onValueChange={setNativeAccountId}
                placeholder="选择账户" options={nativeAccounts.map(({ account }) => ({ value: account.id, label: accountLabelFor(account.id) }))}/>
            ) : null}
            {nativeAccount ? (
              <Button type="button" size="sm" variant="outline" disabled={!canReadNative || currentNativeRead?.phase === "loading"}
                onClick={() => setNativeReadSeq((seq) => seq + 1)}>重新读取发布状态</Button>
            ) : null}
          </div>
          {currentNativeRead?.phase === "loading" ? <p role="status">正在读取订阅清单…</p> : null}
          {currentNativeRead?.phase === "error" ? <p role="status">订阅清单读取失败，可重新读取发布状态。</p> : null}
          <ul className="gl-overview-route-list" aria-label="已配置的单跳代理">
            {nativeEntries.map(([entryId, accountIds]) => (
              <li className="gl-overview-route-row" key={entryId}>
                <strong><NodeLabel name={nodeName(entryId)} regionCode={regions?.get(entryId)} /></strong>
                <div className="gl-native-entry-accounts">
                  {accountIds.map((accountId) => {
                    const label = accountLabelFor(accountId);
                    return (
                      <span key={accountId} className="gl-native-entry-account">
                        {onOpenAccountSubscription ? (
                          <Button type="button" variant="link" size="sm" aria-label={`查看 ${label} 的订阅`}
                            onClick={() => onOpenAccountSubscription(accountId)}>{label}</Button>
                        ) : label}
                        {nativeAccount && accountId === selectedNativeId ? (
                          <SingleHopPublishStatus inventory={inventory} account={nativeAccount} entryId={entryId}
                            publication={nativePublication} now={latency.now}/>
                        ) : null}
                      </span>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {view === "overview" ? (
        <RouteOverview
          inventory={groupedOverview.inventory}
          names={groupedOverview.names}
          regions={regions}
          latencies={latency.values}
          now={latency.now}
          latencyFailed={!!latency.error}
          routeTraffic={routeTraffic}
          canCreateRoute={!effectiveDisabled}
          onOpenList={openList}
          onOpenTopology={openTopology}
          onOpenManage={openManage}
          onOpenNodes={onOpenNodes}
          onOpenAccountSubscription={onOpenAccountSubscription}
          onCreateRoute={onCreateRoute ? () => onCreateRoute() : undefined}
          onCreateTwoHop={onCreateTwoHop}
          onCreateAccount={onCreateAccount}
          onOpenRouteDetail={onOpenRouteDetail}
          singleHopEntryCount={nativeEntries.length}
        />
      ) : null}

      {listMounted ? (
        <div className="gl-routes-list-pane" hidden={view !== "list"}>
          <RouteWorkspace
            inventory={inventory}
            names={names}
            regions={regions}
            disabled={effectiveDisabled || view !== "list"}
            save={save}
            latency={routeLatency}
            loadSpeeds={loadSpeeds ?? emptyLoadSpeeds}
            active={active && view === "list"}
            visible={effectiveNetworkActive && view === "list"}
            focusRouteRequest={focusRouteRequest}
            routeAttention={routeAttention}
            routeListRequest={routeListRequest}
            onFocusRouteResolved={onFocusRouteResolved}
            onRefreshInventory={onRefreshInventory}
            onOpenAccountSubscription={onOpenAccountSubscription}
            onOpenNodes={onOpenNodes}
            onOpenTopology={openTopology}
            onOpenManagePools={() => openManage("pools")}
            onOpenManageLandings={() => openManage("landings")}
            onCreateRoute={onCreateRoute ? () => onCreateRoute() : undefined}
            onCreateAccount={onCreateAccount}
          />
        </div>
      ) : null}

      {view === "topology" ? (
        <RelayTopology
          inventory={inventory}
          names={names}
          regions={regions}
          latencies={latency.values}
          now={latency.now}
          latencyFailed={!!latency.error}
          routeTraffic={routeTraffic}
          active={active && view === "topology"}
          disabled={effectiveDisabled}
          focusRequest={topologyFocus}
          onEditPool={(pool) => {
            if (!effectiveDisabled) setPoolEditorTarget({ mode: "edit", id: pool.id });
          }}
          onRequestAddNodeToPool={effectiveDisabled ? undefined : openAddNodeToPool}
          onEditEntryObservatory={(entry) => {
            if (!effectiveDisabled) setEditingEntryId(entry.id);
          }}
          onAddEntryToCorridor={
            effectiveDisabled || !onCreateRoute ? undefined : (preset) => onCreateRoute(preset)
          }
          onAddPoolExit={openAddPoolExit}
          routeAttention={routeAttention}
          onOpenRouteDetail={onOpenRouteDetail}
        />
      ) : null}

      {view === "manage" ? (
        <>
          <div className="gl-toolbar gl-pools-toolbar">
            <div className="gl-segment" role="group" aria-label="线路管理视图">
              <button
                ref={(el) => { manageTabRefs.current.pools = el; }}
                type="button"
                aria-pressed={subTab === "pools"}
                onClick={() => setSubTab("pools")}
              >
                中转池管理（{pools.length}）
              </button>
              <button
                ref={(el) => { manageTabRefs.current.landings = el; }}
                type="button"
                aria-pressed={subTab === "landings"}
                onClick={() => setSubTab("landings")}
              >
                落地组（{inventory.landingGroups?.length ?? 0}）
              </button>
              <button
                ref={(el) => { manageTabRefs.current.observatory = el; }}
                type="button"
                aria-pressed={subTab === "observatory"}
                onClick={() => setSubTab("observatory")}
              >
                入口探测与源地址（{entries.length}）
              </button>
              <button
                ref={(el) => { manageTabRefs.current.cutover = el; }}
                type="button"
                aria-pressed={subTab === "cutover"}
                onClick={() => setSubTab("cutover")}
              >
                端口 24000 切窗（{cutovers.length + occupiedLandings.length}）
              </button>
            </div>
            {subTab === "pools" ? (
              <Button type="button" disabled={manageDisabled} onClick={() => setPoolEditorTarget({ mode: "create" })}>
                <Plus />
                新增中转池
              </Button>
            ) : null}
          </div>

          {subTab === "pools" ? (
        <section className="gl-pools-section" aria-label="中转池列表">
          {pools.length === 0 ? (
            <div className="gl-empty">
              <h3>尚未创建中转池</h3>
              <p>创建有序中转池后，即可在「线路」中点击「新增线路」为固定落地绑定三跳代理。</p>
            </div>
          ) : (
            <div className="gl-pools-grid">
              {pools.map((pool) => {
                const pendingEntries = pool.revocation?.pendingEntries ?? [];
                const pendingLandings = pool.revocation?.pendingLandings ?? [];
                const revocationComplete = pool.revocation ? pool.revocation.complete : true;
                return (
                  <article key={pool.id} className="gl-pool-card" data-pool-id={pool.id}>
                    <header className="gl-pool-card-header">
                      <div>
                        <h3>
                          {poolDisplayName(pool)} <small>（{privacy.identifier(pool.id)} · rev {pool.revision}）</small>
                        </h3>
                        <p className="gl-context-copy">
                          按负载选路 · 目标候选数 {pool.strategy.expected} · 最大往返延迟 {pool.strategy.maxRttMs} ms · 容差{" "}
                          {pool.strategy.tolerance ?? 0} · 关联线路 {pool.routeIds.length} 条
                        </p>
                      </div>
                      <div className="gl-pool-card-actions">
                        {openAddPoolExit ? (
                          <Button
                            type="button"
                            variant="outline"
                            disabled={manageDisabled || poolExitAccounts(inventory, pool.id).length === 0}
                            onClick={() => openAddPoolExit(pool)}
                          >
                            <Plus aria-hidden="true" />
                            添加出口
                          </Button>
                        ) : null}
                        <Button type="button" variant="outline" disabled={manageDisabled} onClick={() => setPoolEditorTarget({ mode: "edit", id: pool.id })}>
                          <Settings2 />
                          编辑池
                        </Button>
                        {confirmDeletePool === pool.id ? (
                          <div className="gl-inline-confirm" role="group" aria-label={`确认删除中转池 ${poolDisplayName(pool)}`}>
                            <Button type="button" variant="outline" disabled={manageDisabled} onClick={() => setConfirmDeletePool("")}>
                              取消
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              disabled={manageDisabled || pool.routeIds.length > 0}
                              onClick={() => void deletePool(pool)}
                            >
                              确认删除
                            </Button>
                          </div>
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            disabled={manageDisabled || pool.routeIds.length > 0}
                            title={pool.routeIds.length > 0 ? "仍有线路引用该中转池，请先删除对应线路。" : "删除中转池"}
                            onClick={() => setConfirmDeletePool(pool.id)}
                          >
                            删除池
                          </Button>
                        )}
                      </div>
                    </header>

                    <div className="gl-pool-revocation-bar" data-complete={revocationComplete ? "true" : "false"}>
                      <span className="gl-status" data-tone={revocationComplete ? "good" : "warning"}>
                        {revocationComplete ? "节点应用回执已同步" : "撤销 / 变更回执待同步"}
                      </span>
                      {!revocationComplete ? (
                        <small>
                          {pendingEntries.length > 0 ? `待回执入口：${pendingEntries.map(nodeLabelText).join("、")}` : ""}
                          {pendingEntries.length > 0 && pendingLandings.length > 0 ? "；" : ""}
                          {pendingLandings.length > 0 ? `待回执落地：${pendingLandings.map(nodeLabelText).join("、")}` : ""}
                          （离线已摘除中转不阻塞撤销完成）
                        </small>
                      ) : null}
                    </div>

                    {pool.members.length === 0 ? (
                      <p className="gl-context-copy">
                        中转池为空。关联线路需有可用成员才能转发。
                      </p>
                    ) : (
                      <ol className="gl-pool-member-list">
                        {pool.members.map((member, index) => {
                          const rt = runtimesById.get(member.nodeId);
                          const removeKey = `${pool.id}/${member.nodeId}`;
                          const isDrainingThis = drainTarget?.poolId === pool.id && drainTarget.nodeId === member.nodeId;
                          return (
                            <li key={member.nodeId} className="gl-pool-member-row">
                              <div className="gl-pool-member-main">
                                <span className="gl-pool-order-badge">#{index + 1}</span>
                                <div className="gl-pool-member-info">
                                  <strong><NodeLabel name={nodeName(member.nodeId)} regionCode={regions?.get(member.nodeId)} /></strong>
                                  <small>
                                    入站 {[member.ingressIpv4, member.ingressIpv6].filter(Boolean).map((v) => privacy.ip(v)).join(" / ") || "—"} · 出站{" "}
                                    {[member.egressIpv4, member.egressIpv6].filter(Boolean).map((v) => privacy.ip(v)).join(" / ") || "—"}
                                  </small>
                                  <div className="gl-pool-member-badges">
                                    <span className="gl-status" data-tone={member.drained ? "warning" : "good"}>
                                      期望：{member.drained ? "成员已排空" : "参与选路"}
                                    </span>
                                    <span className="gl-status" data-tone={member.runtimeReady ? "good" : "muted"}>
                                      回执：{formatRevisionReceipt(rt?.revision, rt?.appliedRevision, member.runtimeReady)}
                                    </span>
                                    {member.nodeSuspended ? (
                                      <span className="gl-status" data-tone="warning">
                                        节点级临时停用
                                      </span>
                                    ) : null}
                                  </div>
                                  {member.drained ? (
                                    <small>
                                      排空说明：{member.drainReason ? privacy.text(member.drainReason) : "未填写原因"}
                                      {member.drainResumeAt && !isZeroTimestamp(member.drainResumeAt)
                                        ? ` · 计划恢复 ${new Date(member.drainResumeAt).toLocaleString()}`
                                        : " · 手动恢复"}
                                    </small>
                                  ) : null}
                                </div>
                                <div className="gl-pool-member-ops">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    disabled={manageDisabled || index === 0}
                                    aria-label={`上移 ${poolDisplayName(pool)} 成员 ${nodeName(member.nodeId)}`}
                                    onClick={() => void reorderMember(pool, index, -1)}
                                  >
                                    <ArrowUp />
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    disabled={manageDisabled || index === pool.members.length - 1}
                                    aria-label={`下移 ${poolDisplayName(pool)} 成员 ${nodeName(member.nodeId)}`}
                                    onClick={() => void reorderMember(pool, index, 1)}
                                  >
                                    <ArrowDown />
                                  </Button>
                                  {member.drained ? (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      disabled={manageDisabled}
                                      onClick={() => void resumeMember(pool, member.nodeId)}
                                    >
                                      恢复候选
                                    </Button>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      disabled={manageDisabled}
                                      onClick={() => {
                                        setDrainTarget({ poolId: pool.id, nodeId: member.nodeId });
                                        setDrainReason(member.drainReason ?? "");
                                        setDrainResumeAt("");
                                        setDrainError("");
                                      }}
                                    >
                                      排空
                                    </Button>
                                  )}
                                  {confirmRemoveMember === removeKey ? (
                                    <div className="gl-inline-confirm" role="group" aria-label={`确认摘除成员 ${nodeName(member.nodeId)}`}>
                                      <Button type="button" variant="outline" disabled={manageDisabled} onClick={() => setConfirmRemoveMember("")}>
                                        取消
                                      </Button>
                                      <Button
                                        type="button"
                                        variant="destructive"
                                        disabled={manageDisabled}
                                        onClick={() => void removeMemberImmediately(pool, member.nodeId)}
                                      >
                                        确认摘除
                                      </Button>
                                    </div>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      disabled={manageDisabled}
                                      onClick={() => setConfirmRemoveMember(removeKey)}
                                    >
                                      {member.runtimeReady ? "摘除" : "离线摘除"}
                                    </Button>
                                  )}
                                </div>
                              </div>

                              {confirmRemoveMember === removeKey ? (
                                <p className="gl-context-copy">
                                  {member.runtimeReady
                                    ? "摘除后将从入口候选和下游落地 EIH 24000 授权中撤销该成员的凭证，无需停用整池。"
                                    : "该中转当前离线；离线摘除会立即向在线入口和下游落地提交撤销配置，撤销进度以入口与落地回执为准。"}
                                </p>
                              ) : null}

                              {isDrainingThis ? (
                                <form
                                  className="gl-drain-inline-form"
                                  onSubmit={(event) => {
                                    event.preventDefault();
                                    void submitDrain(pool, member.nodeId);
                                  }}
                                >
                                  <p className="gl-context-copy">
                                    成员排空仅将此节点移出「{poolDisplayName(pool)}」候选，不影响该主机作为固定落地的其他线路。
                                  </p>
                                  <div className="gl-drain-inline-fields">
                                    <label>
                                      排空原因（可选）
                                      <Input
                                        type={privacy.masked ? "password" : "text"}
                                        disabled={manageDisabled}
                                        placeholder="例如：路由维护 / 晚高峰绕行"
                                        value={drainReason}
                                        onChange={(event) => setDrainReason(event.target.value)}
                                      />
                                    </label>
                                    <label>
                                      自动恢复时间（可选，本机时区；留空手动恢复）
                                      <Input
                                        type="datetime-local"
                                        disabled={manageDisabled}
                                        value={drainResumeAt}
                                        onChange={(event) => setDrainResumeAt(event.target.value)}
                                      />
                                    </label>
                                  </div>
                                  {drainError ? (
                                    <p role="alert" className="text-destructive">
                                      {drainError}
                                    </p>
                                  ) : null}
                                  <div className="gl-drain-inline-actions">
                                    <Button type="button" variant="outline" disabled={manageDisabled} onClick={() => setDrainTarget(null)}>
                                      <X />
                                      取消
                                    </Button>
                                    <Button type="submit" disabled={manageDisabled}>
                                      确认排空
                                    </Button>
                                  </div>
                                </form>
                              ) : null}
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {subTab === "landings" ? <LandingGroupWorkspace inventory={inventory} names={names} disabled={manageDisabled} save={save} /> : null}

      {subTab === "observatory" ? (
        <section className="gl-pools-section" aria-label="入口探测与源地址配置">
          <div className="gl-table-scroll">
            <table className="gl-data-table">
              <thead>
                <tr>
                  <th>入口节点</th>
                  <th>应用回执与能力</th>
                  <th>公网中转源地址</th>
                  <th>探活设置</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const cfg = inventory.entryRelayConfigs?.[entry.id];
                  const obs = effectiveEntryObservatory(entry.id, inventory.entryRelayConfigs);
                  return (
                    <tr key={entry.id}>
                      <td>
                        <strong><NodeLabel name={nodeName(entry.id)} regionCode={regions?.get(entry.id)} /></strong>
                        <small className="gl-route-meta">{privacy.identifier(entry.id)}</small>
                      </td>
                      <td>
                        <span className="gl-status" data-tone={entry.runtimeReady ? "good" : "muted"}>
                          {formatRevisionReceipt(entry.revision, entry.appliedRevision, entry.runtimeReady)}
                        </span>
                        <small className="gl-route-meta">{entry.relayPoolCapable ? "支持中转池" : "未上报池化能力"}</small>
                      </td>
                      <td>
                        <div>IPv4: {privacy.ip(cfg?.sourceIpv4 || entry.publicIpv4) || "—"}</div>
                        <small className="gl-route-meta">IPv6: {privacy.ip(cfg?.sourceIpv6 || entry.publicIpv6) || "—"}</small>
                      </td>
                      <td>
                        <div>{privacy.url(obs.config.destination)}</div>
                        <small className="gl-route-meta">
                          间隔 {obs.config.intervalSec}s · 采样 {obs.config.sampling} 次 · 超时 {obs.config.timeoutSec}s
                          {obs.custom ? "（已自定义）" : "（默认）"}
                        </small>
                      </td>
                      <td>
                        <Button type="button" variant="outline" disabled={manageDisabled} onClick={() => setEditingEntryId(entry.id)}>
                          编辑配置
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {subTab === "cutover" ? (
        <section className="gl-pools-section" aria-label="端口 24000 切窗">
          {inspectError ? (
            <p role="alert" className="gl-inline-error">
              {privacy.sanitizeMessage(inspectError)}
            </p>
          ) : null}

          <div className="gl-cutover-block">
            <h3>进行中的端口 24000 切窗（{cutovers.length}）</h3>
            {cutovers.length === 0 ? (
              <p className="gl-context-copy">当前没有活跃的端口 24000 受控切窗窗口。</p>
            ) : (
              <div className="gl-pools-grid">
                {cutovers.map((cutover) => (
                  <article key={cutover.id} className="gl-pool-card">
                    <header className="gl-pool-card-header">
                      <div>
                        <h3>
                          <NodeLabel name={nodeName(cutover.targetNodeId)} regionCode={regions?.get(cutover.targetNodeId)} /> · {privacy.ip(cutover.address)}:{cutover.port}
                        </h3>
                        <p className="gl-context-copy">
                          阶段：{cutoverPhaseLabel(cutover.phase)} · 目标监听修订 R{cutover.listenerRevision}（
                          {cutover.listenerApplied ? "监听回执已确认" : "等待监听回执"}）
                        </p>
                        <p className="gl-context-copy">
                          关联入口：{cutover.consumerEntryIds.map(nodeLabelText).join("、") || "无"}
                          {cutover.pendingEntries.length > 0 ? ` · 待回执入口：${cutover.pendingEntries.map(nodeLabelText).join("、")}` : ""}
                        </p>
                      </div>
                      <div className="gl-pool-card-actions">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={manageDisabled}
                          onClick={() => void save("socket-cutover", { action: "advance", cutoverId: cutover.id })}
                        >
                          <RefreshCw />
                          推进切窗
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={manageDisabled}
                          onClick={() => void save("socket-cutover", { action: "rollback", cutoverId: cutover.id })}
                        >
                          回滚切窗
                        </Button>
                      </div>
                    </header>
                  </article>
                ))}
              </div>
            )}
          </div>

          <div className="gl-cutover-block">
            <h3>检测到单用户占用端口 24000 的落地（{occupiedLandings.length}）</h3>
            {occupiedLandings.length === 0 ? (
              <p className="gl-context-copy">未发现被单用户 SS2022 占用的端口 24000 监听地址。</p>
            ) : (
              <div className="gl-pools-grid">
                {occupiedLandings.map((rt) =>
                  (rt.occupiedPort24000 ?? []).map((address) => {
                    const key = `${rt.id}/${address}`;
                    const inspected = cutoverPlans[key];
                    const plan = inspected?.plan;
                    const gate = canStartSocketCutover(inspected, rt.revision);
                    return (
                      <article key={key} className="gl-pool-card" data-cutover-target={key}>
                        <header className="gl-pool-card-header">
                          <div>
                            <h3>
                              <NodeLabel name={nodeName(rt.id)} regionCode={regions?.get(rt.id)} /> · {privacy.ip(address)}:24000
                            </h3>
                            <p className="gl-context-copy">
                              {formatRevisionReceipt(rt.revision, rt.appliedRevision, rt.runtimeReady)} · 单用户端口 24000
                              需先检查全部消费方影响范围，再开启方案 A 受控切窗升级为多用户 EIH 24000。
                            </p>
                          </div>
                          <div className="gl-pool-card-actions">
                            <Button type="button" variant="outline" disabled={manageDisabled} onClick={() => void inspectCutover(rt.id, address, rt.revision)}>
                              检查占用与影响范围
                            </Button>
                            <Button
                              type="button"
                              disabled={manageDisabled || !gate.allowed}
                              title={gate.allowed ? "确认以上影响范围后开启受控切窗" : privacy.sanitizeMessage(gate.reason)}
                              onClick={async () => {
                                const ok = await save("socket-cutover", {
                                  action: "start",
                                  targetNodeId: rt.id,
                                  address,
                                  expectedTargetRevision: rt.revision,
                                  expectedScopeDigest: plan?.scopeDigest,
                                });
                                if (!ok) {
                                  const nextSeq = (inspectSeq.current[key] ?? 0) + 1;
                                  inspectSeq.current[key] = nextSeq;
                                  setCutoverPlans((prev) => ({
                                    ...prev,
                                    [key]: {
                                      seq: nextSeq,
                                      pending: false,
                                      invalidated: "启动切窗未确认，目标修订或受影响消费方范围可能已变化，请重新检查占用与影响范围后再试。",
                                    },
                                  }));
                                }
                              }}
                            >
                              开启 24000 切窗
                            </Button>
                          </div>
                        </header>
                        {!gate.allowed ? <p className="gl-context-copy">{privacy.sanitizeMessage(gate.reason)}</p> : null}
                        {inspected && plan ? (
                          <div className="gl-cutover-inspect-box" role="region" aria-label={`端口 24000 切窗影响范围 ${nodeName(rt.id)} ${privacy.ip(address)}`}>
                            <p className="gl-context-copy">
                              检查基准：目标修订 R{inspected.inspectedRevision} · 单用户占用：{plan.occupied ? "是" : "否"} · 可迁移消费方{" "}
                              {gate.migratableCount} 项（总关联 {plan.consumers.length} 项）
                              {plan.blockingConsumers.length > 0
                                ? ` · 阻塞节点：${plan.blockingConsumers.map(nodeLabelText).join("、")}`
                                : " · 无阻塞项"}
                            </p>
                            {plan.consumers.length > 0 ? (
                              <ul className="gl-cutover-consumers">
                                {plan.consumers.map((c, idx) => (
                                  <li key={`${c.kind}:${c.entryId}:${c.peerKey ?? c.grantId ?? idx}`}>
                                    <strong><NodeLabel name={nodeName(c.entryId)} regionCode={regions?.get(c.entryId)} /></strong> · {cutoverConsumerKindLabel(c.kind)}
                                    {isCutoverConsumerMigratable(c.kind) ? "（随切窗迁移）" : ""}
                                    {c.source ? ` · 源 ${privacy.ip(c.source)}` : ""}
                                    {c.egressIp ? ` · 出口 ${privacy.ip(c.egressIp)}` : ""}
                                    {c.udp ? " · UDP" : ""}
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="gl-context-copy">未检测到关联消费方。</p>
                            )}
                            {gate.allowed ? (
                              <>
                                <p className="gl-context-copy">
                                  切窗迁移范围：上述清单中的受影响消费方将在目标监听切换为多用户 EIH 24000 后，随推进切窗统一切换至新凭据。
                                </p>
                                <p className="gl-context-copy">
                                  进程重启影响：应用配置时会重启目标节点及上述入口节点上的整个 Glivela/Xray worker 进程，同一进程承载的其他无关线路（含直连或其他落地线路）的在途连接也可能发生短暂中断；切窗完成前请避免并发修改相关节点配置。
                                </p>
                              </>
                            ) : null}
                          </div>
                        ) : null}
                      </article>
                    );
                  }),
                )}
              </div>
            )}
          </div>
        </section>
      ) : null}
        </>
      ) : null}

      {active && showPoolSheet ? (
        <Sheet open onOpenChange={(open) => { if (!open) setPoolEditorTarget(null); }}>
          <SheetContent className="gl-panel-sheet overflow-y-auto" data-standalone={standalone || undefined}>
            <SheetHeader>
              <SheetTitle>
                {poolEditorTarget?.mode === "create"
                  ? "新增中转池"
                  : poolEditorTarget?.appendNodeId
                    ? `加入中转池 · ${poolDisplayName(editingPool!)}`
                    : `编辑中转池 · ${poolDisplayName(editingPool!)}`}
              </SheetTitle>
              <SheetDescription>保存后提交配置，节点生效以实际回执为准。</SheetDescription>
            </SheetHeader>
            <div className="gl-dialog-body">
              <RelayPoolEditor
                key={
                  poolEditorTarget?.mode === "create"
                    ? "create"
                    : `edit:${editingPool!.id}:${poolEditorTarget?.appendNodeId ?? ""}:${poolEditorTarget?.seq ?? 0}`
                }
                inventory={inventory}
                names={names}
                regions={regions}
                relayHostAddresses={relayHostAddresses}
                initial={poolEditorTarget?.mode === "edit" ? editingPool ?? undefined : undefined}
                initialAppendNodeId={poolEditorTarget?.mode === "edit" ? poolEditorTarget.appendNodeId : undefined}
                disabled={effectiveDisabled}
                save={async (op, body) => {
                  const ok = await save(op, body);
                  if (ok) setPoolEditorTarget(null);
                  return ok;
                }}
              />
            </div>
          </SheetContent>
        </Sheet>
      ) : null}

      {active && editingEntry ? (
        <Sheet open onOpenChange={(open) => { if (!open) setEditingEntryId(null); }}>
          <SheetContent className="gl-panel-sheet overflow-y-auto" data-standalone={standalone || undefined}>
            <SheetHeader>
              <SheetTitle>入口探测与源地址 · {nodeLabelText(editingEntry.id)}</SheetTitle>
              <SheetDescription>配置公网中转源地址和探活。探活间隔至少 10 秒。</SheetDescription>
            </SheetHeader>
            <div className="gl-dialog-body">
              <EntryObservatoryEditor
                key={editingEntry.id}
                entry={editingEntry}
                name={nodeName(editingEntry.id)}
                regionCode={regions?.get(editingEntry.id)}
                initialConfig={inventory.entryRelayConfigs?.[editingEntry.id]}
                disabled={effectiveDisabled}
                save={async (op, body) => {
                  const ok = await save(op, body);
                  if (ok) setEditingEntryId(null);
                  return ok;
                }}
              />
            </div>
          </SheetContent>
        </Sheet>
      ) : null}
    </div>
  );
}
