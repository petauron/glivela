import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { type SpeedBody, type SpeedList } from "./LinkSpeed";
import { useRouteLatencies, type RouteLatency } from "./RouteLatency";
import { NetworkPanel, useNetworkOptimization } from "./NetworkOptimization";
import { RealityTarget } from "./RealityTarget";
import { useBusinessEventsURL, useControlRequest, useHostBusinessEventScopes } from "./ControlAccess";
import {
  describeNonOwnedState,
  formatNodeWithFlag,
  groupRuntimesByPhysicalHost,
  hostNames,
  hostRegions,
  isSuspensionActive,
  repoDocURL,
  summarizePhysicalHost,
} from "./control-format";
import type { BusinessTelemetryEvent, BusinessTelemetryRouteEvent, EntryObservatoryPathView, Inventory, Route } from "./control-types";
import { PanelShell, type PanelPage } from "./PanelShell";
import type { RouteListRequest } from "./node-routes";
import { NodeWorkspace } from "./NodeWorkspace";
import { AccountWorkspace } from "./AccountWorkspace";
import { RouteCanvas } from "./RouteCanvas";
import { CorridorQuickAdd } from "./CorridorQuickAdd";
import { canUseCorridorQuickAdd } from "./corridor-quick-add-model";
import type { RouteCanvasPreset } from "./route-canvas-model";
import { RelayPoolWorkspace, type RouteWorkspaceView } from "./RelayPoolWorkspace";
import { degradedLandingGroups, findTwoHopLatency, indexTwoHopLatencies, relayHostAddressesByNode, summarizePooledRoute, type RelayAddressAgent } from "./relay-pool-model";
import { AvailabilityEditor, CreateAccount, CreateRoute } from "./ControlForms";
import { IPQuality, useIPQuality } from "./IPQuality";
import {
  accountDisplayLabel,
  deliveredRouteDisplayLabel,
  evaluateLiveRouteStage,
  evaluateRouteDeliveryStage,
  summarizeDeliveryStages,
  type RecentRouteDelivery,
  type RouteAttention,
  type RouteDeliveryStage,
} from "./route-delivery";
import {
  buildPrivacyIndex,
  createPrivacyMask,
  readPrivacyMaskPreference,
  writePrivacyMaskPreference,
} from "./privacy-mask";
import { PrivacyProvider } from "./PrivacyContext";
import "./Panel.css";

type ManageResult = {
  state?: string;
  subscriptionToken?: string;
  subscriptionUrl?: string;
  deleted?: boolean;
  revocation?: { pendingEntries?: string[]; pendingLandings?: string[]; complete?: boolean };
  phase?: string;
  completed?: boolean;
  rolledBack?: boolean;
};

type DiagnosticRoute = RouteAttention & {
  route: Route;
  label: string;
  tone: RouteDeliveryStage["tone"];
};

function observatoryPathKey(path: EntryObservatoryPathView): string {
  return `${path.entryId}\0${path.grantId ?? ""}\0${path.poolId}\0${path.relayNodeId}\0${path.egressId}\0${path.outboundTag}`;
}

function mergeObservatoryPaths(
  prev: readonly EntryObservatoryPathView[] | undefined,
  updates: readonly EntryObservatoryPathView[],
): EntryObservatoryPathView[] {
  if (updates.length === 0) return prev ? [...prev] : [];
  const byKey = new Map<string, EntryObservatoryPathView>();
  for (const item of updates) byKey.set(observatoryPathKey(item), item);
  const merged: EntryObservatoryPathView[] = [];
  for (const item of prev ?? []) {
    const key = observatoryPathKey(item);
    const updated = byKey.get(key);
    if (updated) {
      merged.push(updated);
      byKey.delete(key);
    } else {
      merged.push(item);
    }
  }
  for (const remaining of byKey.values()) merged.push(remaining);
  return merged;
}

export function GlivelaControl({
  standalone = false,
  hostActive = true,
  agents = [],
  sites = [],
  initialPage = "nodes",
  initialRoutesView = "overview",
  readOnly = false,
}: {
  standalone?: boolean;
  hostActive?: boolean;
  agents?: (RelayAddressAgent & { name: string; siteId?: string })[];
  sites?: { id: string; name: string }[];
  initialPage?: PanelPage;
  initialRoutesView?: RouteWorkspaceView;
  readOnly?: boolean;
}) {
  const manage = useControlRequest();
  const businessEventsURL = useBusinessEventsURL();
  const hostBusinessEventScopes = useHostBusinessEventScopes();
  const [docHidden, setDocHidden] = useState(() => typeof document !== "undefined" && Boolean(document.hidden));
  useEffect(() => {
    const onVisibility = () => setDocHidden(Boolean(document.hidden));
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  const panelVisible = hostActive && !docHidden;
  const [displayNow, setDisplayNow] = useState(() => Date.now());
  useEffect(() => {
    if (!panelVisible) return;
    setDisplayNow(Date.now());
    const timer = window.setInterval(() => setDisplayNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [panelVisible]);
  const [telemetryQueue, setTelemetryQueue] = useState<{ seq: number; routes: BusinessTelemetryRouteEvent[] }[]>([]);
  const [inventorySnapshotSeq, setInventorySnapshotSeq] = useState(0);
  const [businessStreamLive, setBusinessStreamLive] = useState(false);
  const telemetrySeq = useRef(0);
  const hasLoadedInventoryRef = useRef(false);
  const wasVisibleRef = useRef(false);
  const liveInventoryRef = useRef(false);
  const [networkNode, setNetworkNode] = useState("");
  const [dialog, setDialog] = useState<"account" | "route" | "availability" | null>(null);
  const loadSpeeds = useCallback((body: SpeedBody, signal?: AbortSignal) => manage<SpeedList>("link-speeds", body, signal), [manage]);
  const loadRouteLatencies = useCallback(
    (body: { refresh: boolean; force: boolean }, signal: AbortSignal) =>
      manage<{ latencies: RouteLatency[] }>("route-latencies", body, signal),
    [manage],
  );
  const [inventory, setInventory] = useState<Inventory>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refreshWarning, setRefreshWarning] = useState("");
  const [watchInterrupted, setWatchInterrupted] = useState(false);
  const [watchGeneration, setWatchGeneration] = useState(0);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [manualRefreshSeq, setManualRefreshSeq] = useState(0);
  const [readingSubscription, setReadingSubscription] = useState(false);
  const [token, setToken] = useState("");
  const [tokenAccountId, setTokenAccountId] = useState("");
  const [page, setPage] = useState<PanelPage>(initialPage);
  const [pendingHostsOnly, setPendingHostsOnly] = useState(false);
  const [routesView, setRoutesView] = useState<RouteWorkspaceView>(initialRoutesView);
  const [privacyMasked, setPrivacyMasked] = useState<boolean>(() => readPrivacyMaskPreference());
  const setMasked = useCallback((next: boolean) => {
    setPrivacyMasked(next);
    writePrivacyMaskPreference(next);
  }, []);
  const togglePrivacy = useCallback(() => {
    setPrivacyMasked((prev) => {
      const next = !prev;
      writePrivacyMaskPreference(next);
      return next;
    });
  }, []);

  const mountedRef = useRef(true);
  const pageRef = useRef<PanelPage>(initialPage);
  pageRef.current = page;
  const pending = useRef(false);
  const nextSeq = useRef(0);
  const appliedSeq = useRef(0);
  const minAcceptSeq = useRef(0);
  const feedbackEpoch = useRef(0);
  const tokenRequestSeq = useRef(0);
  const deliverySeq = useRef(0);
  const focusSeq = useRef(0);
  const stopBusinessEvents = useRef<(() => void) | null>(null);
  const lastWriteRefreshError = useRef("");

  const [recentDelivery, setRecentDelivery] = useState<RecentRouteDelivery | null>(null);
  const [focusRouteRequest, setFocusRouteRequest] = useState<{
    seq: number;
    routeId: string;
    accountId?: string;
    entryId?: string;
    egressId?: string;
    label?: string;
  } | null>(null);
  const [focusAccountRequest, setFocusAccountRequest] = useState<{
    seq: number;
    accountId: string;
    routeIds?: string[];
    focusSection?: "subscription";
  } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopBusinessEvents.current?.();
    };
  }, []);

  const cancelBusinessWatch = useCallback(() => {
    if (!stopBusinessEvents.current) return;
    stopBusinessEvents.current();
    // Restart after the explicit request, including when its response is unchanged.
    setWatchGeneration((generation) => generation + 1);
  }, []);

  const refresh = useCallback(
    async (signal?: AbortSignal, syncSubscription = false) => {
      const seq = ++nextSeq.current;
      const next = await manage<Inventory>("business", {}, signal);
      if (mountedRef.current && !signal?.aborted && seq >= minAcceptSeq.current && seq > appliedSeq.current) {
        appliedSeq.current = seq;
        hasLoadedInventoryRef.current = true;
        setInventory(next);
        setInventorySnapshotSeq((value) => value + 1);
        setTelemetryQueue([]);
        if (syncSubscription) setManualRefreshSeq((seq) => seq + 1);
        setRefreshWarning("");
        setRecentDelivery((prev) =>
          prev?.refreshPending ? { ...prev, refreshPending: false, refreshError: undefined } : prev,
        );
      }
      return next;
    },
    [manage],
  );

  // Explicit read-only inventory refresh (never re-submits writes, never sends duplicate business requests)
  const manualRefresh = useCallback(async () => {
    if (pending.current || refreshing) return false;
    const epoch = ++feedbackEpoch.current;
    cancelBusinessWatch();
    setRefreshing(true);
    setError("");
    try {
      await refresh(undefined, true);
      if (mountedRef.current && feedbackEpoch.current === epoch) {
        setNotice("状态已刷新");
      }
      return true;
    } catch (failure) {
      if (mountedRef.current && feedbackEpoch.current === epoch) {
        setError(failure instanceof Error ? failure.message : "读取最新状态失败");
      }
      return false;
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  }, [cancelBusinessWatch, refresh, refreshing]);

  const runManagedBatch = useCallback(
    async (
      runner: (ops: {
        executeOp: <T>(operation: string, body: unknown) => Promise<T>;
        reloadInventory: () => Promise<Inventory>;
      }) => Promise<void>,
    ) => {
      if (pending.current) return;
      pending.current = true;
      ++feedbackEpoch.current;
      ++tokenRequestSeq.current;
      minAcceptSeq.current = ++nextSeq.current;
      cancelBusinessWatch();
      setBusy(true);
      setReadingSubscription(false);
      setError("");
      setNotice("");
      setRefreshWarning("");
      setToken("");
      setTokenAccountId("");
      try {
        await runner({
          executeOp: <T,>(operation: string, body: unknown) => manage<T>(operation, body),
          reloadInventory: async () => {
            const seq = ++nextSeq.current;
            const next = await manage<Inventory>("business", {});
            if (mountedRef.current && seq >= minAcceptSeq.current && seq > appliedSeq.current) {
              appliedSeq.current = seq;
              hasLoadedInventoryRef.current = true;
              setInventory(next);
              setInventorySnapshotSeq((value) => value + 1);
              setTelemetryQueue([]);
              setRefreshWarning("");
            }
            return next;
          },
        });
      } finally {
        pending.current = false;
        if (mountedRef.current) setBusy(false);
      }
    },
    [cancelBusinessWatch, manage],
  );

  useEffect(() => {
    if (!panelVisible) {
      wasVisibleRef.current = false;
      return;
    }
    const returningToForeground = !wasVisibleRef.current && hasLoadedInventoryRef.current;
    wasVisibleRef.current = true;
    // Initial visible mount always loads inventory (and probes host capability header).
    // When returning to foreground on a live SSE Routes page, SSE reconnect delivers
    // the fresh snapshot directly without a duplicate business POST.
    if (returningToForeground && liveInventoryRef.current) return;
    const controller = new AbortController();
    void refresh(controller.signal).catch((failure: unknown) => {
      if (mountedRef.current && !controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : "读取失败");
      }
    });
    return () => controller.abort();
  }, [panelVisible, refresh]);

  const change = async (operation: string, body: unknown): Promise<boolean> => {
    // Read-only business refresh: single read, never duplicates business requests or clears delivery context
    if (operation === "business") {
      return manualRefresh();
    }

    // Read-only explicit account subscription lookup:
    // - Does NOT run post-write inventory refresh
    // - Guards against stale responses after page switch or newer request
    // - Never races an active mutating write
    if (operation === "account-subscription") {
      if (readOnly || pending.current) return false;
      const reqSeq = ++tokenRequestSeq.current;
      const epoch = ++feedbackEpoch.current;
      const startPage = pageRef.current;
      setReadingSubscription(true);
      setError("");
      setNotice("");
      setToken("");
      setTokenAccountId("");
      try {
        const result = await manage<ManageResult>(operation, body);
        if (!mountedRef.current || tokenRequestSeq.current !== reqSeq || pageRef.current !== startPage) {
          return false;
        }
        const subject = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
        const subjectAccountId =
          typeof subject.accountId === "string"
            ? subject.accountId
            : typeof subject.id === "string"
              ? subject.id
              : "";
        if (result.subscriptionUrl || result.subscriptionToken) {
          setToken(result.subscriptionUrl ?? result.subscriptionToken ?? "");
          setTokenAccountId(subjectAccountId);
        }
        if (feedbackEpoch.current === epoch) {
          setNotice("已读取订阅链接；请私下保存，不代表线路验证通过。");
        }
        return true;
      } catch (failure) {
        if (mountedRef.current && tokenRequestSeq.current === reqSeq && feedbackEpoch.current === epoch) {
          setError(failure instanceof Error ? failure.message : "订阅链接读取失败");
        }
        return false;
      } finally {
        if (mountedRef.current && tokenRequestSeq.current === reqSeq) {
          setReadingSubscription(false);
        }
      }
    }

    // Mutating write path:
    // Step 1: Authoritative write (API rejection / unconfirmed -> returns false, preserves drafts & error semantics).
    // Step 2: Once server confirms write, post-write refresh is isolated; refresh failure still returns true
    //         and surfaces a read-only "已保存，状态暂未更新 / 刷新状态" warning without re-writing.
    if (readOnly || pending.current) return false;
    pending.current = true;
    const actionEpoch = ++feedbackEpoch.current;
    ++tokenRequestSeq.current;
    minAcceptSeq.current = ++nextSeq.current;
    cancelBusinessWatch();
    lastWriteRefreshError.current = "";
    setBusy(true);
    setReadingSubscription(false);
    setError("");
    setNotice("");
    setRefreshWarning("");
    setToken("");
    setTokenAccountId("");
    try {
      let result: ManageResult;
      try {
        result = await manage<ManageResult>(operation, body);
      } catch (failure) {
        if (mountedRef.current && feedbackEpoch.current === actionEpoch) {
          setError(failure instanceof Error ? failure.message : "操作未确认");
        }
        return false;
      }

      if (mountedRef.current && operation !== "accounts" && (result.subscriptionUrl || result.subscriptionToken)) {
        const subject = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
        setToken(result.subscriptionUrl ?? result.subscriptionToken ?? "");
        setTokenAccountId(
          typeof subject.accountId === "string"
            ? subject.accountId
            : typeof subject.id === "string"
              ? subject.id
              : "",
        );
      }

      const relayPoolNotice = (() => {
        if (result.deleted) return "中转池已删除。";
        const rev = result.revocation;
        if (rev && !rev.complete) {
          const pendingNodes = (rev.pendingEntries?.length ?? 0) + (rev.pendingLandings?.length ?? 0);
          return `中转池配置已提交；仍有 ${pendingNodes} 个受影响节点待上报应用回执（离线已摘除中转不阻塞撤销完成）。`;
        }
        return "中转池配置已保存；节点应用回执与探活采样将分别同步。";
      })();
      const cutoverNotice = result.completed
        ? "端口 24000 切窗已完成。"
        : result.rolledBack
          ? "端口 24000 切窗回滚已提交；请等待相关节点应用回执。"
          : "端口 24000 切窗操作已提交；请等待相关节点应用回执。";
      const baseNotice =
        operation === "accounts"
          ? "账户已创建。请到「订阅访问」确认可发布节点，再复制链接到客户端试连。"
          : operation === "subscription-order"
          ? "订阅顺序已保存，OpenClash 刷新订阅后生效。"
          : operation === "retire-landing"
            ? "落地身份已撤销，专属线路和诊断已清理；未登录或卸载退租主机。"
            : operation === "retire-returned-entry"
              ? "入口身份已撤销，专属线路与密钥已清理；历史归档和备份尚需另行确认。"
              : operation === "retire-entry"
                ? "入口已从控制端退役；离线主机的停止与清理尚未验证。"
                : operation === "relay-pools"
                  ? relayPoolNotice
                  : operation === "entry-observatory"
                    ? "入口探测与源地址配置已保存；节点生效以入口应用回执为准。"
                    : operation === "socket-cutover"
                      ? cutoverNotice
                      : operation === "routes" && body && typeof body === "object" && "delete" in body && body.delete === true
                        ? "线路已删除，请刷新客户端订阅。"
                        : "配置已保存；节点应用和真实线路验证仍须分别通过。";

      let refreshErrMsg = "";
      try {
        await refresh();
      } catch (refreshFailure) {
        refreshErrMsg = refreshFailure instanceof Error ? refreshFailure.message : "读取最新状态失败";
      }
      lastWriteRefreshError.current = refreshErrMsg;

      if (mountedRef.current && feedbackEpoch.current === actionEpoch) {
        if (refreshErrMsg) {
          setNotice(baseNotice);
          setRefreshWarning(refreshErrMsg);
        } else {
          setNotice(baseNotice);
          setRefreshWarning("");
        }
      }
      return true;
    } finally {
      pending.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  const realNames = useMemo(() => (inventory ? hostNames(inventory, agents) : new Map<string, string>()), [inventory, agents]);
  const relayHostAddresses = useMemo(
    () => (inventory && agents.length ? relayHostAddressesByNode(inventory, agents) : undefined),
    [inventory, agents],
  );
  const owned = inventory?.state === "owned";
  const latencyConsumer = page === "routes" || page === "diagnostics" || page === "accounts" || dialog === "route";
  const rawLatency = useRouteLatencies(owned && panelVisible && latencyConsumer, loadRouteLatencies);
  const latency = useMemo(
    () => ({ ...rawLatency, now: Math.max(rawLatency.now, displayNow) }),
    [rawLatency, displayNow],
  );
  const network = useNetworkOptimization(!!inventory && panelVisible && (page === "nodes" || Boolean(networkNode)));

  const liveInventory = owned && page === "routes" && inventory?.businessEventStream === true;
  liveInventoryRef.current = liveInventory;
  const desiredEventScope = routesView === "topology" || routesView === "overview" ? "topology" : "state";
  const controllerSupportsScope = Boolean(inventory?.businessEventScopes?.includes(desiredEventScope));
  const hostSupportsScope = hostBusinessEventScopes === null || hostBusinessEventScopes.includes(desiredEventScope);
  const scopedBusinessEventsURL = controllerSupportsScope && hostSupportsScope
    ? `${businessEventsURL}?scope=${encodeURIComponent(desiredEventScope)}`
    : businessEventsURL;
  useEffect(() => {
    setBusinessStreamLive(false);
    if (!liveInventory || !panelVisible || busy || refreshing) return;
    let source: EventSource | undefined;
    let retry: number | undefined;
    let backoff = 1000;
    const stop = () => {
      window.clearTimeout(retry);
      retry = undefined;
      source?.close();
      source = undefined;
      setBusinessStreamLive(false);
      if (stopBusinessEvents.current === stop) stopBusinessEvents.current = null;
    };
    const connect = () => {
      retry = undefined;
      if (!panelVisible || document.hidden || pending.current || !mountedRef.current) return;
      const current = new EventSource(scopedBusinessEventsURL, { withCredentials: true });
      source = current;
      stopBusinessEvents.current = stop;
      let seq = ++nextSeq.current;
      const interrupted = () => {
        if (source !== current) return;
        current.close();
        source = undefined;
        setBusinessStreamLive(false);
        setWatchInterrupted(true);
        retry = window.setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 10_000);
      };
      current.onerror = interrupted;
      current.onmessage = (event) => {
        if (source !== current || pending.current) return;
        try {
          const parsed = JSON.parse(event.data) as Inventory | BusinessTelemetryEvent;
          if (parsed.businessEventStream !== true) {
            throw new Error("Invalid business event");
          }
          if ("businessEventKind" in parsed && parsed.businessEventKind === "telemetry") {
            const hasRoutes = Array.isArray(parsed.routes);
            const hasObservatory = Array.isArray(parsed.observatoryPaths);
            if (!hasRoutes && !hasObservatory) {
              throw new Error("Invalid business telemetry event");
            }
            setWatchInterrupted(false);
            backoff = 1000;
            if (hasRoutes && parsed.routes!.length > 0) {
              const batchSeq = ++telemetrySeq.current;
              setTelemetryQueue((prev) => [...prev.slice(-15), { seq: batchSeq, routes: parsed.routes! }]);
              const cumulativeById = new Map<string, NonNullable<BusinessTelemetryRouteEvent["cumulativeTraffic"]>>();
              for (const item of parsed.routes!) {
                if (item.cumulativeTraffic) cumulativeById.set(item.id, item.cumulativeTraffic);
              }
              if (cumulativeById.size > 0) {
                setInventory((prev) =>
                  prev
                    ? {
                        ...prev,
                        routes: prev.routes.map((route) => {
                          const nextCumulative = cumulativeById.get(route.id);
                          return nextCumulative ? { ...route, cumulativeTraffic: nextCumulative } : route;
                        }),
                      }
                    : prev,
                );
              }
            }
            if (hasObservatory && parsed.observatoryPaths!.length > 0) {
              setInventory((prev) =>
                prev ? { ...prev, observatoryPaths: mergeObservatoryPaths(prev.observatoryPaths, parsed.observatoryPaths!) } : prev,
              );
            }
            return;
          }
          const next = parsed as Inventory;
          if (!Array.isArray(next.routes) || !Array.isArray(next.runtimes)) {
            throw new Error("Invalid business event");
          }
          setWatchInterrupted(false);
          setBusinessStreamLive(true);
          backoff = 1000;
          const messageSeq = seq;
          seq = ++nextSeq.current;
          if (messageSeq < minAcceptSeq.current || messageSeq <= appliedSeq.current) return;
          appliedSeq.current = messageSeq;
          hasLoadedInventoryRef.current = true;
          setInventory(next);
          setInventorySnapshotSeq((value) => value + 1);
          setTelemetryQueue([]);
          setRefreshWarning("");
          setRecentDelivery((prev) =>
            prev?.refreshPending ? { ...prev, refreshPending: false, refreshError: undefined } : prev,
          );
        } catch {
          interrupted();
        }
      };
    };
    connect();
    return () => {
      stop();
    };
  }, [busy, liveInventory, panelVisible, scopedBusinessEventsURL, refreshing, watchGeneration]);

  const siteOnlyRegions = useMemo(
    () => (inventory ? hostRegions(inventory, agents, sites) : new Map<string, string>()),
    [inventory, agents, sites],
  );
  const needsQualityRegionFallback = useMemo(
    () =>
      !!inventory &&
      (inventory.nodes.some((node) => !siteOnlyRegions.has(node.id)) ||
        inventory.runtimes.some((runtime) => !siteOnlyRegions.has(runtime.id))),
    [inventory, siteOnlyRegions],
  );
  const quality = useIPQuality(!!inventory && (page === "nodes" || page === "quality"), needsQualityRegionFallback, panelVisible);
  const regions = useMemo(
    () =>
      inventory
        ? quality.records.length
          ? hostRegions(inventory, agents, sites, quality.records)
          : siteOnlyRegions
        : new Map<string, string>(),
    [inventory, agents, sites, quality.records, siteOnlyRegions],
  );
  const privacyIndex = useMemo(
    () =>
      buildPrivacyIndex({
        inventory,
        realNames,
        agents,
        qualityNodeIds: quality.records.map((record) => record.nodeId),
      }),
    [agents, inventory, quality.records, realNames],
  );
  const privacy = useMemo(
    () =>
      createPrivacyMask({
        masked: privacyMasked,
        toggle: togglePrivacy,
        setMasked,
        index: privacyIndex,
      }),
    [privacyIndex, privacyMasked, setMasked, togglePrivacy],
  );
  const names = useMemo(() => privacy.displayNames(realNames), [privacy, realNames]);
  const [routeDialogMode, setRouteDialogMode] = useState<"quick-add" | "canvas" | "classic">("canvas");
  const [routeCanvasPreset, setRouteCanvasPreset] = useState<RouteCanvasPreset | null>(null);
  const [routeDialogSeq, setRouteDialogSeq] = useState(0);
  const [routeCanvasLocked, setRouteCanvasLocked] = useState(false);
  const [classicRouteDirty, setClassicRouteDirty] = useState(false);
  const [confirmReturnCanvas, setConfirmReturnCanvas] = useState(false);
  const [pauseNode, setPauseNode] = useState("");
  const [createdAccountId, setCreatedAccountId] = useState("");
  const [singleHopGuide, setSingleHopGuide] = useState(false);
  const nodeRouteTrigger = useRef<HTMLButtonElement>(null);
  const restoreNodeRouteFocus = useRef(false);
  const [routeListRequest, setRouteListRequest] = useState<RouteListRequest>();

  const openRouteEditor = useCallback(
    (preset?: RouteCanvasPreset, simple = false) => {
      setRouteCanvasPreset(preset ?? null);
      const useQuickAdd = Boolean(inventory && canUseCorridorQuickAdd(preset, inventory));
      setRouteDialogMode(simple ? "classic" : useQuickAdd ? "quick-add" : "canvas");
      setClassicRouteDirty(false);
      setConfirmReturnCanvas(false);
      setRouteDialogSeq((seq) => seq + 1);
      setDialog("route");
    },
    [inventory],
  );

  const closeDialog = useCallback(() => {
    setDialog(null);
    setRouteCanvasPreset(null);
    setRouteCanvasLocked(false);
    setClassicRouteDirty(false);
    setConfirmReturnCanvas(false);
  }, []);

  useEffect(() => {
    if (dialog || !restoreNodeRouteFocus.current) return;
    restoreNodeRouteFocus.current = false;
    if (page === "nodes") nodeRouteTrigger.current?.focus();
  }, [dialog, page]);

  const navigateTo = useCallback((next: PanelPage) => {
    ++feedbackEpoch.current;
    ++tokenRequestSeq.current;
    setReadingSubscription(false);
    setPage(next);
    setPendingHostsOnly(false);
    setSingleHopGuide(false);
    if (next === "routes") {
      // Ordinary sidebar entry into「线路」always defaults to「线路概览」
      setRoutesView("overview");
      setFocusRouteRequest(null);
    }
    setNotice("");
    setError("");
    setToken("");
    setTokenAccountId("");
  }, []);

  const handleRoutesViewChange = useCallback((next: RouteWorkspaceView) => {
    setRoutesView(next);
    if (next !== "list") {
      setFocusRouteRequest(null);
    }
  }, []);

  const recordDelivery = useCallback((delivery: Omit<RecentRouteDelivery, "seq">) => {
    const seq = ++deliverySeq.current;
    const next: RecentRouteDelivery = { ...delivery, seq };
    setRecentDelivery(next);
    if (delivery.refreshPending && delivery.refreshError) {
      setRefreshWarning(delivery.refreshError);
    }
    return next;
  }, []);

  const focusSavedRoute = useCallback(
    (routeId: string, label?: string, accountId?: string, entryId?: string, egressId?: string) => {
      const seq = ++focusSeq.current;
      navigateTo("routes");
      setRoutesView("list");
      setFocusRouteRequest({ seq, routeId, accountId, entryId, egressId, label });
    },
    [navigateTo],
  );

  const focusAccountSubscription = useCallback(
    (accountId: string, routeIds?: string[]) => {
      const seq = ++focusSeq.current;
      navigateTo("accounts");
      setFocusAccountRequest({
        seq,
        accountId,
        routeIds: routeIds && routeIds.length > 0 ? routeIds : undefined,
        focusSection: "subscription",
      });
    },
    [navigateTo],
  );

  const saveDialog = async (operation: string, body: unknown) => {
    const ok = await change(operation, body);
    if (ok) {
      const refreshErr = lastWriteRefreshError.current;
      closeDialog();
      if (operation === "accounts") {
        const accountId = (body as { id: string }).id;
        setPage("accounts");
        setCreatedAccountId(accountId);
        if (inventory?.accounts.length === 0) {
          setFocusAccountRequest({
            seq: ++focusSeq.current,
            accountId,
            focusSection: "subscription",
          });
        }
      } else if (operation === "routes" && body && typeof body === "object") {
        const payload = body as Record<string, unknown>;
        const routeId = typeof payload.id === "string" ? payload.id : "";
        const accountId = typeof payload.accountId === "string" ? payload.accountId : "";
        const entryId = typeof payload.entryId === "string" ? payload.entryId : "";
        const egressId = typeof payload.egressId === "string" ? payload.egressId : "";
        const relayPoolId = typeof payload.relayPoolId === "string" ? payload.relayPoolId : undefined;
        const routeLabel =
          entryId && egressId
            ? `${formatNodeWithFlag(names.get(entryId) ?? entryId, regions.get(entryId))} → ${formatNodeWithFlag(names.get(egressId) ?? egressId, regions.get(egressId))}`
            : undefined;
        setPage("routes");
        setRoutesView("list");
        if (routeId && accountId) {
          recordDelivery({
            source: "classic",
            accountId,
            routes: [{ routeId, accountId, entryId, egressId, relayPoolId, label: routeLabel }],
            refreshPending: Boolean(refreshErr),
            refreshError: refreshErr || undefined,
          });
          setFocusRouteRequest({ seq: ++focusSeq.current, routeId, accountId, entryId: entryId || undefined, egressId: egressId || undefined, label: routeLabel });
        }
      }
    }
    return ok;
  };

  const disabled = busy || !owned || readOnly;
  const activeEndpointCount = useMemo(
    () => (inventory ? inventory.endpoints.filter((e) => !e.retired).length : 0),
    [inventory],
  );
  const openAccountPrerequisite = useCallback(() => {
    closeDialog();
    navigateTo("accounts");
    if (!disabled && activeEndpointCount > 0) {
      setDialog("account");
    }
  }, [activeEndpointCount, closeDialog, disabled, navigateTo]);
  const openSubscriptions = () => {
    if (inventory?.accounts.length === 1) {
      focusAccountSubscription(inventory.accounts[0].account.id);
    } else {
      navigateTo("accounts");
    }
  };
  const openSingleHop = () => {
    if (!inventory?.accounts.length) {
      openAccountPrerequisite();
      return;
    }
    closeDialog();
    openSubscriptions();
    setSingleHopGuide(true);
  };
  const canStartFirstAccount =
    owned && inventory.accounts.length === 0 && inventory.runtimes.some(
      (runtime) =>
        runtime.role === "entry" &&
        runtime.runtimeReady &&
        !isSuspensionActive(inventory.availability?.nodes[runtime.id], latency.now) &&
        inventory.endpoints.some((endpoint) => !endpoint.retired && endpoint.entryId === runtime.id),
    );
  const diagnosticSummary = useMemo(() => {
    const attentionRoutes: DiagnosticRoute[] = [];
    if (!inventory) return { pausedNodes: 0, notReadyNodes: 0, attentionRoutes };
    const pausedNodes = inventory.runtimes.filter((rt) =>
      isSuspensionActive(inventory.availability?.nodes[rt.id], latency.now),
    ).length;
    const notReadyNodes = inventory.runtimes.filter(
      (rt) => !isSuspensionActive(inventory.availability?.nodes[rt.id], latency.now) && !rt.runtimeReady,
    ).length;
    const sampleIndex = indexTwoHopLatencies(latency.values);
    const landingGroups = new Map((inventory.landingGroups ?? []).map((group) => [group.id, group]));
    for (const route of inventory.routes) {
      if (!route.enabled) continue;
      const stage = evaluateLiveRouteStage(inventory, route, latency.now);
      const groupId = route.landingGroup?.active ? route.landingGroup.primaryGroupId : undefined;
      const egressLabel = groupId
        ? privacy.landingGroupName(groupId, landingGroups.get(groupId)?.name)
        : formatNodeWithFlag(names.get(route.egressId) ?? route.egressId, regions.get(route.egressId));
      const entryLabel = formatNodeWithFlag(names.get(route.entryId) ?? route.entryId, regions.get(route.entryId));
      const labelForLanding = (landingId?: string) => landingId && landingId === route.ipv4EgressId
        ? `${entryLabel} → ${formatNodeWithFlag(names.get(landingId) ?? landingId, regions.get(landingId))}（IPv4 分流）`
        : `${entryLabel} → ${egressLabel}`;
      if (stage.kind === "blocked" || stage.kind === "waiting") {
        attentionRoutes.push({
          route, label: labelForLanding(stage.landingId), landingId: stage.landingId, reason: stage.label, tone: stage.tone,
        });
        continue;
      }
      const degraded = stage.kind === "verified" ? degradedLandingGroups(route, landingGroups) : [];
      if (degraded.length) {
        const destinations = degraded.map((group) => privacy.landingGroupName(group.id, group.name));
        attentionRoutes.push({
          route,
          label: `${entryLabel} → ${destinations.join("、")}`,
          landingId: degraded.length === 1 ? degraded[0].id : undefined,
          reason: "主用落地暂无可用路径，备用可用",
          backupAvailable: true,
          tone: "warning",
        });
        continue;
      }
      if (stage.kind !== "verified" || route.landingGroup?.active) continue;
      if (route.relayPoolId) {
        const poolRoute = summarizePooledRoute(route, inventory, latency.now);
        if (poolRoute.admittedCount > 0 && poolRoute.unhealthyCount === poolRoute.admittedCount) {
          attentionRoutes.push({ route, label: labelForLanding(), reason: "已准入中转路径探活均失败", tone: "bad" });
        }
        continue;
      }
      const samples = [findTwoHopLatency(latency.values, route, route.egressId, route.port, sampleIndex)];
      if (route.ipv4EgressId && route.ipv4Port) {
        samples.push(findTwoHopLatency(latency.values, route, route.ipv4EgressId, route.ipv4Port, sampleIndex));
      }
      const problem = samples.find((sample) => sample?.state === "unreachable") ??
        samples.find((sample) => sample?.state === "unavailable");
      if (!problem) continue;
      const landingId = problem.landingId;
      const unreachable = problem.state === "unreachable";
      attentionRoutes.push({
        route, label: labelForLanding(landingId), landingId,
        reason: unreachable ? "TCP 探活连续不可达" : "探活不可用（节点离线或暂停）",
        tone: unreachable ? "bad" : "warning",
      });
    }
    attentionRoutes.sort((a, b) => Number(b.tone === "bad") - Number(a.tone === "bad"));
    return { pausedNodes, notReadyNodes, attentionRoutes };
  }, [inventory, latency.now, latency.values, names, privacy, regions]);
  const routeAttention = useMemo(
    () => new Map<string, RouteAttention>(diagnosticSummary.attentionRoutes.map(
      ({ route, reason, landingId, backupAvailable }) => [route.id, { reason, landingId, backupAvailable }],
    )),
    [diagnosticSummary.attentionRoutes],
  );
  const openRouteList = (filter: RouteListRequest["filter"], hostId?: string) => {
    navigateTo("routes");
    setRoutesView("list");
    setRouteListRequest((request) => ({ seq: (request?.seq ?? 0) + 1, filter, hostId }));
  };
  const openRouteDetail = (route: Route, landingId = route.egressId) => {
    focusSavedRoute(route.id, undefined, route.accountId, route.entryId, landingId);
  };
  const nonOwnedInfo = inventory && !owned ? describeNonOwnedState(inventory.state) : null;
  const hostGroups = useMemo(() => (inventory ? groupRuntimesByPhysicalHost(inventory) : []), [inventory]);
  const hostCounts = useMemo(() => {
    let readyCount = 0;
    const pendingIds = new Set<string>();
    let partiallyPausedCount = 0;
    let pausedCount = 0;
    for (const host of hostGroups) {
      const status = summarizePhysicalHost(host.runtimes, inventory?.availability, latency.now);
      if (status.pendingRoleCount > 0) pendingIds.add(host.id);
      else if (status.kind === "ready") readyCount++;
      else if (status.kind === "paused") pausedCount++;
      else partiallyPausedCount++;
    }
    return { readyCount, pendingIds, pausedCount, partiallyPausedCount };
  }, [hostGroups, inventory?.availability, latency.now]);

  const nodeSubtitle = inventory ? (
    <>
      {hostGroups.length} 台主机 · {hostCounts.readyCount} 台已应用
      {hostCounts.pendingIds.size > 0 || pendingHostsOnly ? (
        <> · <Button type="button" variant="link" size="sm" aria-pressed={pendingHostsOnly}
          onClick={() => setPendingHostsOnly(!pendingHostsOnly)}>{hostCounts.pendingIds.size} 台待核验</Button></>
      ) : null}
      {hostCounts.partiallyPausedCount > 0 ? ` · ${hostCounts.partiallyPausedCount} 台部分停用` : ""}
      {hostCounts.pausedCount > 0 ? ` · ${hostCounts.pausedCount} 台已停用` : ""}
    </>
  ) : "读取节点运行状态";

  const deliveryPrimaryStage = useMemo(() => {
    if (!inventory || !recentDelivery) return null;
    const stages = recentDelivery.routes.map((r) =>
      evaluateRouteDeliveryStage(inventory, r, latency.now, recentDelivery.refreshPending),
    );
    return summarizeDeliveryStages(stages);
  }, [inventory, latency.now, recentDelivery]);

  const resolvedRouteCanvasPreset = useMemo(() => {
    if (!routeCanvasPreset) return null;
    const activeNames = privacy.masked ? names : realNames;
    const labelNode = (id: string) =>
      activeNames.get(id) ?? (privacy.masked ? privacy.nodeName(id) : id);
    const labelPool = (id: string) => {
      const live = inventory?.relayPools?.find((item) => item.id === id);
      return privacy.masked ? privacy.poolName(id, live?.name ?? id) : (live?.name ?? id);
    };

    let contextTitle = privacy.masked
      ? privacy.sanitizeMessage(routeCanvasPreset.contextTitle)
      : routeCanvasPreset.contextTitle;
    let contextNote = privacy.masked
      ? privacy.sanitizeMessage(routeCanvasPreset.contextNote)
      : routeCanvasPreset.contextNote;

    if (routeCanvasPreset.addPoolExit && routeCanvasPreset.existingPoolId) {
      contextTitle = `添加出口 · ${labelPool(routeCanvasPreset.existingPoolId)}`;
      contextNote = "选择固定出口，将它们接到该账户在池里的现有入口。";
    } else if (routeCanvasPreset.corridorKind === "direct") {
      const landingId = routeCanvasPreset.egressId ?? routeCanvasPreset.corridorExitIds?.[0] ?? routeCanvasPreset.corridorHubId ?? "";
      if (landingId) {
        const landingLabel = labelNode(landingId);
        contextTitle = `添加双跳代理 · ${landingLabel}`;
        contextNote = routeCanvasPreset.egressId
          ? `已选用双跳代理与固定出口「${landingLabel}」。请选择已授权的入口。`
          : "已选用双跳代理。原出口当前不可用，请选择入口与有效的固定出口。";
      }
    } else if (routeCanvasPreset.corridorKind === "pool") {
      const poolId = routeCanvasPreset.existingPoolId ?? routeCanvasPreset.corridorHubId ?? "";
      if (poolId) {
        const poolLabel = labelPool(poolId);
        contextTitle = `添加到中转池走廊 · ${poolLabel}`;
        const livePool = inventory?.relayPools?.find((item) => item.id === poolId);
        if (livePool) {
          if (routeCanvasPreset.egressId) {
            contextNote = `已预选中转池「${poolLabel}」与唯一固定出口「${labelNode(routeCanvasPreset.egressId)}」；复用现有池不会修改池成员。`;
          } else {
            const exitCount = routeCanvasPreset.corridorExitCount ?? routeCanvasPreset.corridorExitIds?.length ?? 0;
            contextNote = `已预选中转池「${poolLabel}」；该走廊包含 ${exitCount} 个出口，请继续选择入口与本次目标固定出口（不会修改池成员）。`;
          }
        } else {
          contextNote = "原中转池已变动，请先重新选择或新建中转池，再选择入口与固定出口。";
        }
      }
    }

    return {
      ...routeCanvasPreset,
      contextTitle,
      contextNote,
    };
  }, [inventory?.relayPools, names, privacy, realNames, routeCanvasPreset]);

  return (
    <PrivacyProvider value={privacy}>
    <PanelShell
      page={page}
      onNavigate={navigateTo}
      subtitle={page === "nodes" ? nodeSubtitle : undefined}
      busy={busy || refreshing || readingSubscription}
      onRefresh={() => void manualRefresh()}
      standalone={standalone}
      privacyMasked={privacy.masked}
      onTogglePrivacy={privacy.toggle}
      actions={
        page === "nodes" && canStartFirstAccount && !readOnly ? (
          <Button disabled={disabled} onClick={openAccountPrerequisite}>
            <Plus />
            创建首个账户
          </Button>
        ) : inventory && page === "accounts" ? (
          <Button disabled={disabled} onClick={() => setDialog("account")}>
            <Plus />
            新增账户
          </Button>
        ) : inventory && page === "routes" && routesView !== "manage" ? (
          inventory.accounts.length === 0 && !disabled ? (
            <Button onClick={openAccountPrerequisite}>
              <Plus />
              先新增账户
            </Button>
          ) : (
            <Button
              disabled={disabled}
              onClick={() => openRouteEditor()}
            >
              <Plus />
              新增线路
            </Button>
          )
        ) : undefined
      }
    >
      {error ? (
        <Alert variant="destructive" className="gl-message">
          <AlertDescription>{privacy.sanitizeMessage(error)}</AlertDescription>
        </Alert>
      ) : null}
      {notice ? (
        <p role="status" className="gl-message gl-notice">
          {privacy.sanitizeMessage(notice)}
        </p>
      ) : null}
      {refreshWarning ? (
        <div className="gl-message gl-refresh-warning" role="status">
          <div>
            <span>已保存，列表未更新。</span>
            <details className="gl-context-details">
              <summary>刷新失败详情</summary>
              <p>{privacy.sanitizeMessage(refreshWarning)}</p>
            </details>
          </div>
          <Button type="button" variant="outline" disabled={busy || refreshing} onClick={() => void manualRefresh()}>
            <RefreshCw />
            刷新状态
          </Button>
        </div>
      ) : null}
      {liveInventory && watchInterrupted ? (
        <p className="gl-message gl-refresh-warning" role="status">
          实时状态连接中断，正在重连。
        </p>
      ) : null}

      {inventory && recentDelivery && recentDelivery.routes.length > 0 && deliveryPrimaryStage ? (
        <section className="gl-message gl-delivery-banner" aria-label="刚保存的线路交付状态">
          <div className="gl-delivery-banner-head">
            <div className="gl-delivery-banner-title">
              <strong>
                {recentDelivery.partial
                  ? `已部分保存 ${recentDelivery.routes.length}/${recentDelivery.totalPlannedCount ?? recentDelivery.routes.length} 条线路`
                  : recentDelivery.routes.length > 1
                    ? `已保存 ${recentDelivery.routes.length} 条线路`
                    : `配置已保存：${deliveredRouteDisplayLabel(recentDelivery.routes[0], names, regions)}`}
              </strong>
              <small>所属账户：{privacy.accountName(recentDelivery.accountId, accountDisplayLabel(inventory.accounts, recentDelivery.accountId))}</small>
            </div>
            <button
              type="button"
              className="gl-icon-button"
              aria-label="关闭刚保存线路提示"
              onClick={() => setRecentDelivery(null)}
            >
              <X />
            </button>
          </div>
          <div className="gl-delivery-banner-stage">
            <span className="gl-status" data-tone={deliveryPrimaryStage.tone}>
              转发状态 · {deliveryPrimaryStage.label}
            </span>
            {deliveryPrimaryStage.detail ? <p className="gl-context-copy">{deliveryPrimaryStage.detail}</p> : null}
          </div>
          <div className="gl-delivery-banner-actions">
            {recentDelivery.routes.length === 1 ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const r = recentDelivery.routes[0];
                  focusSavedRoute(r.routeId, deliveredRouteDisplayLabel(r, names, regions), r.accountId, r.entryId, r.egressId);
                }}
              >
                查看这条线路
              </Button>
            ) : (
              recentDelivery.routes.map((r) => (
                <Button
                  key={r.routeId}
                  type="button"
                  variant="outline"
                  onClick={() => focusSavedRoute(r.routeId, deliveredRouteDisplayLabel(r, names, regions), r.accountId, r.entryId, r.egressId)}
                >
                  查看：{deliveredRouteDisplayLabel(r, names, regions)}（{privacy.masked ? privacy.identifier(r.routeId) : r.routeId.slice(0, 6)}）
                </Button>
              ))
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                focusAccountSubscription(
                  recentDelivery.accountId,
                  recentDelivery.routes.map((r) => r.routeId),
                )
              }
            >
              查看账户订阅清单
            </Button>
            {recentDelivery.refreshPending || deliveryPrimaryStage.kind === "missing" ? (
              <Button type="button" variant="outline" disabled={busy || refreshing} onClick={() => void manualRefresh()}>
                <RefreshCw />
                刷新状态
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {!inventory ? (
        <div className="gl-empty" role="status">
          <p>{error ? "未能读取面板数据，请点击刷新状态重试。" : "正在读取…"}</p>
        </div>
      ) : (
        <>
          {nonOwnedInfo ? (
            <Alert className="gl-message" data-non-owned-state={inventory.state}>
              <AlertDescription>
                <strong>{nonOwnedInfo.title}</strong>：{nonOwnedInfo.detail}
                {nonOwnedInfo.docs.length > 0 ? (
                  <span className="gl-doc-links">
                    参考文档：
                    {nonOwnedInfo.docs.map((doc) => (
                      <a key={doc.path} href={repoDocURL(doc.path)} target="_blank" rel="noreferrer">
                        {doc.label}
                      </a>
                    ))}
                  </span>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="gl-tab-body gl-nodes-body" hidden={page !== "nodes"}>
            {page === "nodes" && owned && inventory.accounts.length > 0 ? (
              <div className="gl-overview-actions mb-3" role="group" aria-label="常用操作">
                <Button type="button" onClick={openSubscriptions}>
                  {readOnly ? "查看订阅状态" : "获取订阅"}
                </Button>
                <Button
                  ref={nodeRouteTrigger}
                  type="button"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => {
                    restoreNodeRouteFocus.current = true;
                    openRouteEditor();
                  }}
                >
                  新增线路
                </Button>
                <Button type="button" variant="outline" onClick={() => navigateTo("diagnostics")}>排查断线</Button>
              </div>
            ) : null}
            <NodeWorkspace
              standalone={standalone}
              pendingHostIds={pendingHostsOnly ? hostCounts.pendingIds : undefined}
              onClearHostFilter={() => setPendingHostsOnly(false)}
              onOpenHostRoutes={(hostId) => openRouteList("all", hostId)}
              now={latency.now}
              onEgressSaved={async () => { await refresh(); }}
              onRefresh={() => void manualRefresh()}
              inventory={inventory}
              names={names}
              regions={regions}
              agents={agents}
              sites={sites}
              onBind={(nodeId, expectedAgentId, agentId) => change("host-binding", { nodeId, expectedAgentId, agentId })}
              quality={quality}
              network={network}
              disabled={disabled}
              onNetwork={setNetworkNode}
              onPause={(id) => {
                setPauseNode(id);
                setDialog("availability");
              }}
              onRetireReturnedEntry={(id, confirmation, confirmHostReturned) => {
                const node = inventory.runtimes.find((n) => n.id === id);
                const availability = inventory.availability;
                return node?.certificateId && availability
                  ? change("retire-returned-entry", {
                      id,
                      certificateId: node.certificateId,
                      expectedRevision: node.revision,
                      expectedAvailabilityRevision: availability.revision,
                      confirmation,
                      confirmHostReturned,
                    })
                  : Promise.resolve(false);
              }}
              onRetireLanding={(id, confirmation, confirmHostReturned) => {
                const node = inventory.runtimes.find((n) => n.id === id);
                const availability = inventory.availability;
                return node?.certificateId && availability
                  ? change("retire-landing", {
                      id,
                      certificateId: node.certificateId,
                      expectedRevision: node.revision,
                      expectedAvailabilityRevision: availability.revision,
                      confirmation,
                      confirmHostReturned,
                    })
                  : Promise.resolve(false);
              }}
              onRetire={(id) => {
                const node = inventory.runtimes.find((n) => n.id === id);
                const availability = inventory.availability;
                if (node && availability)
                  void change("retire-entry", {
                    id,
                    expectedRevision: node.revision,
                    expectedAvailabilityRevision: availability.revision,
                  });
              }}
            />
          </div>
          <div className="gl-tab-body" hidden={page !== "accounts"}>
            {singleHopGuide ? (
              <p className="gl-message" role="note">
                单跳由同一台入口接入和出网。在现有账户点「查看订阅状态」核对已授权入口；需要授权其他入口时，点「新增账户」并勾选对应入口。
              </p>
            ) : null}
            <AccountWorkspace
              inventory={inventory}
              active={page === "accounts" && panelVisible}
              disabled={disabled}
              save={change}
              token={token}
              tokenAccountId={tokenAccountId}
              createdAccountId={createdAccountId}
              focusAccountRequest={focusAccountRequest}
              recentDelivery={recentDelivery}
              routeAttention={routeAttention}
              names={names}
              regions={regions}
              now={latency.now}
              syncSeq={manualRefreshSeq}
              onRefreshInventory={manualRefresh}
              onOpenNodes={() => navigateTo("nodes")}
              onOpenRoutes={() => navigateTo("routes")}
              onOpenSubscriptionStatus={focusAccountSubscription}
              onViewRoute={(routeId, accountId) => {
                const matched = recentDelivery?.routes.find((r) => r.routeId === routeId);
                const live = inventory.routes.find((r) => r.id === routeId);
                const resolvedAccountId = accountId ?? matched?.accountId ?? live?.accountId;
                const resolvedLabel = matched
                  ? deliveredRouteDisplayLabel(matched, names, regions)
                  : live
                    ? `${formatNodeWithFlag(names.get(live.entryId) ?? live.entryId, regions.get(live.entryId))} → ${formatNodeWithFlag(names.get(live.egressId) ?? live.egressId, regions.get(live.egressId))}`
                    : undefined;
                focusSavedRoute(routeId, resolvedLabel, resolvedAccountId, matched?.entryId ?? live?.entryId, matched?.egressId ?? live?.egressId);
              }}
              onCreate={() => setDialog("account")}
            />
          </div>
          <div className="gl-tab-body gl-pools-body" hidden={page !== "routes"}>
            <RelayPoolWorkspace
              inventory={inventory}
              names={names}
              regions={regions}
              relayHostAddresses={relayHostAddresses}
              disabled={disabled}
              standalone={standalone}
              active={page === "routes"}
              networkActive={page === "routes" && panelVisible}
              businessStreamLive={businessStreamLive}
              inventorySnapshotSeq={inventorySnapshotSeq}
              telemetryQueue={telemetryQueue}
              view={routesView}
              onViewChange={handleRoutesViewChange}
              save={change}
              latency={latency}
              loadSpeeds={loadSpeeds}
              focusRouteRequest={focusRouteRequest}
              onFocusRouteResolved={(seq) =>
                setFocusRouteRequest((prev) => (prev?.seq === seq ? null : prev))
              }
              onRefreshInventory={() => void manualRefresh()}
              onOpenAccountSubscription={(accountId, routeIds) => focusAccountSubscription(accountId, routeIds)}
              onOpenNodes={() => navigateTo("nodes")}
              onCreateRoute={openRouteEditor}
              onCreateTwoHop={() => openRouteEditor(undefined, true)}
              onCreateAccount={openAccountPrerequisite}
              routeAttention={routeAttention}
              routeListRequest={routeListRequest}
              onOpenRouteDetail={openRouteDetail}
            />
          </div>
          <div className="gl-tab-body gl-settings-body" hidden={page !== "quality"}>
            <IPQuality control={quality} names={names} regions={regions} />
          </div>
          <div className="gl-tab-body gl-settings-body" hidden={page !== "diagnostics"}>
            <section className="gl-settings-section gl-diag-triage" aria-label="断线排查与线路定位">
              <h2>断线排查与线路定位</h2>
              <p>
                出现无法连接、延迟飙升或订阅异常时，请先定位具体线路查看已知状态、TCP 探活、路径 MTU 与点对点测速，而不是直接停用节点。
              </p>
              <div className="gl-diag-summary-strip">
                <span>需关注的启用线路：{routeAttention.size} 条</span>
                {diagnosticSummary.notReadyNodes > 0 ? (
                  <Button type="button" variant="link" size="sm" onClick={() => {
                    navigateTo("nodes");
                    setPendingHostsOnly(true);
                  }}>未就绪节点角色：{diagnosticSummary.notReadyNodes} 个（查看主机）</Button>
                ) : <span>未就绪节点角色：0 个</span>}
                <span>临时停用节点角色：{diagnosticSummary.pausedNodes} 个</span>
              </div>
              {diagnosticSummary.attentionRoutes.length > 0 ? (
                <ul className="gl-diag-route-list" aria-label="当前需关注的线路">
                  {diagnosticSummary.attentionRoutes.slice(0, 8).map((item) => (
                    <li key={item.route.id} className="gl-diag-route-row">
                      <div>
                        <strong>{item.label}</strong>
                        <small className="gl-secondary">
                          {privacy.accountName(item.route.accountId, accountDisplayLabel(inventory.accounts, item.route.accountId))} ·{" "}
                          <span className="gl-status" data-tone={item.tone}>
                            {item.reason}
                          </span>
                        </small>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => focusSavedRoute(item.route.id, item.label, item.route.accountId, item.route.entryId, item.landingId ?? item.route.egressId)}
                      >
                        定位线路详情
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="gl-context-copy">
                  {inventory.routes.length === 0
                    ? "还没有转发线路。入口直连异常可先查看节点状态。"
                    : "暂无线路需要关注。"}
                </p>
              )}
              <div className="gl-overview-actions mt-3">
                {routeAttention.size > 0 ? (
                  <Button type="button" onClick={() => openRouteList("attention")}>
                    查看全部需关注的启用线路（{routeAttention.size} 条）
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant={routeAttention.size > 0 ? "outline" : "default"}
                  onClick={() => openRouteList("all")}
                >
                  查看线路
                </Button>
                <Button type="button" variant="outline" onClick={() => navigateTo("nodes")}>
                  查看节点状态与网络优化
                </Button>
                <Button type="button" variant="outline" onClick={() => navigateTo("quality")}>
                  查看出口 IP 质量与解锁
                </Button>
              </div>
            </section>
            <div className="gl-settings-section">
              <p className="gl-context-copy mb-3">
                下方「临时停用与恢复验证」用于计划维护或流量用尽时手动暂停节点发布与验收，不用于修复网络断线。
              </p>
              <AvailabilityEditor inventory={inventory} names={names} regions={regions} disabled={disabled} save={change} />
            </div>
          </div>
          <div className="gl-tab-body gl-settings-body" hidden={page !== "settings"}>
            <p className="gl-context-copy mb-3">
              此处用于维护入口的 REALITY 目标与 SNI，以及退役节点。
              如果只是定位断线，先在「诊断」查看线路状态和现有探活结果。
            </p>
            <RealityTarget endpoints={inventory.endpoints} names={names} regions={regions} disabled={disabled} />
            <details className="gl-maintenance">
              <summary>维护与卸载</summary>
              <p>
                先停止线路或落地的 Glivela 节点端，使用持久配置执行本地 retire-node -config，确认 Xray 已停止且所属防火墙规则已清理，再由 Vastora
                保留数据卸载。退役未确认时不要删除应用。
              </p>
            </details>
          </div>
          {dialog ? (
            <Sheet
              open
              onOpenChange={(open) => {
                if (!open && !(dialog === "route" && routeCanvasLocked)) {
                  closeDialog();
                }
              }}
            >
              <SheetContent
                className={`gl-panel-sheet overflow-y-auto${
                  dialog === "route" && routeDialogMode === "canvas"
                    ? " gl-route-canvas-sheet"
                    : dialog === "route" && routeDialogMode === "quick-add"
                      ? " gl-corridor-quick-add-sheet"
                      : ""
                }`}
                data-standalone={standalone || undefined}
              >
                <SheetHeader>
                  <SheetTitle>
                    {dialog === "account"
                      ? "新增账户"
                      : dialog === "route"
                        ? routeDialogMode === "quick-add" && resolvedRouteCanvasPreset
                          ? resolvedRouteCanvasPreset.contextTitle
                          : routeDialogMode === "canvas"
                            ? "新建线路画布"
                            : "新增转发线路"
                        : "临时停用与恢复验证"}
                  </SheetTitle>
                  <SheetDescription>
                    {dialog === "account"
                      ? "选择至少一个入口以授权单跳代理。同一台入口接入和出网，账户创建后可查看订阅。"
                      : dialog === "route"
                        ? routeDialogMode === "quick-add" && resolvedRouteCanvasPreset
                          ? resolvedRouteCanvasPreset.addPoolExit
                            ? resolvedRouteCanvasPreset.contextNote
                            : resolvedRouteCanvasPreset.corridorKind === "pool"
                              ? "选择要加入的入口节点，复用当前中转池一键补齐目标出口线路。"
                              : "选择要加入的入口节点，确认后建立到所选出口的双跳代理。"
                          : routeDialogMode === "canvas"
                            ? "单跳通过账户授权入口。新增转发线路时，按所选路径填写入口和出口。"
                            : "只选择已登记并授权的传输关系。"
                        : "保留配置、身份、授权和账本。"}
                  </SheetDescription>
                </SheetHeader>
                <div className="gl-dialog-body">
                  {dialog === "account" ? (
                    <CreateAccount
                      inventory={inventory}
                      names={names}
                      regions={regions}
                      now={latency.now}
                      disabled={disabled}
                      save={saveDialog}
                      onOpenNodes={() => {
                        closeDialog();
                        navigateTo("nodes");
                      }}
                    />
                  ) : dialog === "route" ? (
                    routeDialogMode === "quick-add" && resolvedRouteCanvasPreset ? (
                      <CorridorQuickAdd
                        key={`qa-${routeDialogSeq}`}
                        inventory={inventory}
                        names={names}
                        regions={regions}
                        relayHostAddresses={relayHostAddresses}
                        now={latency.now}
                        busy={busy}
                        preset={resolvedRouteCanvasPreset}
                        onLockChange={setRouteCanvasLocked}
                        executeBatch={runManagedBatch}
                        onRefreshInventory={manualRefresh}
                        onDeliveryRecorded={(delivery) => {
                          recordDelivery(delivery);
                        }}
                        onViewSavedRoute={(routeId, delivery) => {
                          const saved = recordDelivery(delivery);
                          const item = saved.routes.find((r) => r.routeId === routeId);
                          closeDialog();
                          focusSavedRoute(routeId, item ? deliveredRouteDisplayLabel(item, names, regions) : undefined, saved.accountId, item?.entryId, item?.egressId);
                        }}
                        onViewAccountSubscription={(accountId, delivery) => {
                          const saved = recordDelivery(delivery);
                          closeDialog();
                          focusAccountSubscription(
                            accountId,
                            saved.routes.map((r) => r.routeId),
                          );
                        }}
                        onSwitchToFullCanvas={resolvedRouteCanvasPreset.addPoolExit ? undefined : () => {
                          setRouteDialogMode("canvas");
                          setRouteDialogSeq((seq) => seq + 1);
                        }}
                        onClose={() => {
                          closeDialog();
                          setPage("routes");
                        }}
                      />
                    ) : routeDialogMode === "canvas" ? (
                      <RouteCanvas
                        key={routeDialogSeq}
                        inventory={inventory}
                        names={names}
                        regions={regions}
                        relayHostAddresses={relayHostAddresses}
                        now={latency.now}
                        busy={busy}
                        initialPreset={resolvedRouteCanvasPreset ?? undefined}
                        onLockChange={setRouteCanvasLocked}
                        executeBatch={runManagedBatch}
                        onRefreshInventory={manualRefresh}
                        onDeliveryRecorded={(delivery) => {
                          recordDelivery(delivery);
                        }}
                        onViewSavedRoute={(routeId, delivery) => {
                          const saved = recordDelivery(delivery);
                          const item = saved.routes.find((r) => r.routeId === routeId);
                          closeDialog();
                          focusSavedRoute(routeId, item ? deliveredRouteDisplayLabel(item, names, regions) : undefined, saved.accountId, item?.entryId, item?.egressId);
                        }}
                        onViewAccountSubscription={(accountId, delivery) => {
                          const saved = recordDelivery(delivery);
                          closeDialog();
                          focusAccountSubscription(
                            accountId,
                            saved.routes.map((r) => r.routeId),
                          );
                        }}
                        onCreateAccount={openAccountPrerequisite}
                        onOpenSingleHop={openSingleHop}
                        onClose={closeDialog}
                        onFinish={() => {
                          closeDialog();
                          navigateTo("routes");
                          setRoutesView("list");
                        }}
                        onSwitchToClassicForm={() => {
                          setRouteCanvasPreset(null);
                          setClassicRouteDirty(false);
                          setConfirmReturnCanvas(false);
                          setRouteDialogMode("classic");
                        }}
                      />
                    ) : (
                      <div className="gl-rc-classic-wrap">
                        <div className="gl-rc-classic-switch">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              if (classicRouteDirty) {
                                setConfirmReturnCanvas(true);
                                return;
                              }
                              setRouteDialogMode("canvas");
                            }}
                          >
                            返回引导式画布
                          </Button>
                        </div>
                        {confirmReturnCanvas ? (
                          <div className="gl-unsaved" role="alert">
                            <h3>返回画布将放弃当前经典表单草稿</h3>
                            <p>经典表单已有未保存的选择，返回引导式画布将清空这些内容，不会发起任何写入。</p>
                            <div>
                              <Button type="button" variant="outline" onClick={() => setConfirmReturnCanvas(false)}>
                                继续填写表单
                              </Button>
                              <Button
                                type="button"
                                onClick={() => {
                                  setConfirmReturnCanvas(false);
                                  setClassicRouteDirty(false);
                                  setRouteDialogMode("canvas");
                                }}
                              >
                                放弃草稿并返回画布
                              </Button>
                            </div>
                          </div>
                        ) : null}
                        <CreateRoute
                          inventory={inventory}
                          names={names}
                          regions={regions}
                          disabled={disabled}
                          save={saveDialog}
                          latencies={latency.values}
                          now={latency.now}
                          latencyFailed={!!latency.error}
                          onDirtyChange={setClassicRouteDirty}
                          onOpenAccounts={openAccountPrerequisite}
                          onOpenNodes={() => {
                            closeDialog();
                            navigateTo("nodes");
                          }}
                        />
                      </div>
                    )
                  ) : (
                    <AvailabilityEditor key={pauseNode} inventory={inventory} names={names} regions={regions} disabled={disabled} save={saveDialog} initialNodeID={pauseNode} expanded />
                  )}
                </div>
              </SheetContent>
            </Sheet>
          ) : null}
          {network.error && page === "nodes" ? (
            <p role="status" className="gl-message gl-secondary">
              {privacy.sanitizeMessage(network.error)}
            </p>
          ) : null}
          {networkNode ? (
            <NetworkPanel nodeId={networkNode} name={names.get(networkNode) ?? privacy.nodeName(networkNode)} regionCode={regions.get(networkNode)} control={network} onClose={() => setNetworkNode("")} />
          ) : null}
        </>
      )}
    </PanelShell>
    </PrivacyProvider>
  );
}
