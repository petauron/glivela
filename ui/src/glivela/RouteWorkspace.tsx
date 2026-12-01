import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronRight, Layers, Link2, Network, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LatencyCell, type RouteLatency } from "./RouteLatency";
import { LinkSpeed, RouteSpeedSummary, speedKey, useLinkSpeed, type SpeedBody, type SpeedList } from "./LinkSpeed";
import { formatNodeWithFlag, groupRuntimesByPhysicalHost, isSuspensionActive, nodeRegionSearchText, physicalHostDisplayName, routeLabels } from "./control-format";
import { relatedRoutesForHost, type RouteListRequest } from "./node-routes";
import { NodeLabel } from "./NodeLabel";
import { LandingGroupRouteEditor } from "./LandingGroups";
import type { Inventory, Route } from "./control-types";
import { PathMTU } from "./PathMTU";
import { accountDisplayLabel, evaluateLiveRouteStage, type RouteAttention } from "./route-delivery";
import {
  buildRouteChangePayload,
  degradedLandingGroups,
  findTwoHopLatency,
  formatSampleAge,
  indexTwoHopLatencies,
  routeTopologyKind,
  summarizePooledRoute,
  type FullPathStatus,
  type PooledRouteSummary,
  type TopologySelection,
} from "./relay-pool-model";
import { usePrivacy } from "./PrivacyContext";
import { LandingGroupPathDetails } from "./LandingGroupPathDetails";

const proxyTypeLabels = {
  "two-hop": "双跳代理",
  "pooled": "三跳代理",
  "legacy-three-hop": "",
} as const;

const proxyTypeLabel = (route: Route) => proxyTypeLabels[routeTopologyKind(route)];

function PooledLatencyCell({ summary }: { summary: PooledRouteSummary }) {
  if (summary.awaitingAdmission) {
    return <span className="gl-status" data-tone="warning">等待节点确认</span>;
  }
  if (summary.blockedByEmptyPool) {
    return (
      <span className="gl-status" data-tone="bad" title="中转池内没有已准入的可用候选，线路按安全阻断策略暂停转发，不会回退直连。">
        池空阻断
      </span>
    );
  }
  if (summary.bestDelayMs != null) {
    return (
      <div className="gl-pooled-telemetry-cell" title="入口 burstObservatory 对经过中转池的完整路径采样。">
        <span className="gl-latency-value" data-tone={summary.bestDelayMs > 100 ? "slow" : "fast"}>
          {summary.bestDelayMs} ms
        </span>
        <small className="gl-secondary">
          {summary.healthyCount}/{summary.admittedCount} 健康
          {summary.staleCount > 0 ? ` · ${summary.staleCount} 过期` : ""}
        </small>
      </div>
    );
  }
  if (summary.unhealthyCount > 0) {
    return (
      <span className="gl-status" data-tone="warning">
        探测失败 ({summary.unhealthyCount}/{summary.admittedCount})
      </span>
    );
  }
  if (summary.staleCount > 0) {
    return (
      <span className="gl-status" data-tone="warning">
        样本过期 ({summary.staleCount})
      </span>
    );
  }
  return <span className="gl-secondary">尚无观测样本</span>;
}

function relayAdmissionLabel(path: FullPathStatus, admissionKnown: boolean): string {
  if (path.memberDrained) return "已排空";
  if (path.nodeSuspended) return "节点临时停用";
  if (!admissionKnown) return "未上报逐成员准入";
  return path.admitted ? "已准入" : "未准入";
}

function relayNotAdmittedEvidence(path: FullPathStatus): string {
  if (path.memberDrained) return "该成员已暂停接新连接。";
  if (path.nodeSuspended) return "该中转节点处于临时停用状态。";
  if (path.relayNodeId === path.entryId || path.relayNodeId === path.egressId) {
    return "该成员与此线路的入口或出口使用了同一节点身份。";
  }
  const missing = [
    !path.entryRuntimeReady && "入口",
    !path.relayRuntimeReady && "中转节点",
    !path.landingRuntimeReady && "出口",
  ].filter(Boolean);
  return missing.length > 0
    ? `${missing.join("、")}尚未确认当前配置。先在「节点」核对运行和应用回执。`
    : "控制端未提供此成员的准入原因。可在「检查中转池」核对此线路的地址族和成员配置。";
}

export function RouteWorkspace({
  inventory,
  names,
  regions,
  disabled,
  save,
  latency,
  loadSpeeds,
  active,
  visible = true,
  focusRouteRequest,
  routeAttention,
  routeListRequest,
  onFocusRouteResolved,
  onRefreshInventory,
  onOpenAccountSubscription,
  onOpenNodes,
  onOpenTopology,
  onOpenManagePools,
  onOpenManageLandings,
  onOpenManageCutover,
  onCreateRoute,
  onCreateAccount,
}: {
  inventory: Inventory;
  names: Map<string, string>;
  regions?: Map<string, string>;
  disabled: boolean;
  save: (operation: string, body: unknown) => Promise<boolean>;
  latency: { values: Map<string, RouteLatency>; now: number; busy: boolean; error: string; refresh: (force?: boolean) => Promise<void> };
  loadSpeeds: (body: SpeedBody, signal?: AbortSignal) => Promise<SpeedList>;
  active: boolean;
  visible?: boolean;
  focusRouteRequest?: { seq: number; routeId: string; accountId?: string; entryId?: string; egressId?: string; label?: string } | null;
  routeAttention?: ReadonlyMap<string, RouteAttention>;
  routeListRequest?: RouteListRequest;
  onFocusRouteResolved?: (seq: number) => void;
  onRefreshInventory?: () => void;
  onOpenAccountSubscription?: (accountId: string, routeIds?: string[]) => void;
  onOpenNodes?: () => void;
  onOpenTopology?: (selection?: TopologySelection) => void;
  onOpenManagePools?: () => void;
  onOpenManageLandings?: () => void;
  onOpenManageCutover?: () => void;
  onCreateRoute?: () => void;
  onCreateAccount?: () => void;
}) {
  const privacy = usePrivacy();
  const unsupportedLandingId = useId();
  const [query, setQuery] = useState("");
  const [hostId, setHostId] = useState("");
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState("");
  const [deleteKey, setDeleteKey] = useState("");
  const [pendingFocus, setPendingFocus] = useState<{ seq: number; routeId: string; accountId?: string; entryId?: string; egressId?: string; label?: string } | null>(null);
  const [landingFocusSeq, setLandingFocusSeq] = useState(0);
  const [landingHighlighted, setLandingHighlighted] = useState(false);
  const lastHandledFocusSeq = useRef(0);
  const lastHandledListRequest = useRef(0);
  const lastHandledLandingFocusSeq = useRef(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const landingSectionRef = useRef<HTMLElement | null>(null);
  const landingHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const returnFocusRef = useRef<HTMLButtonElement | null>(null);
  const probeSectionRef = useRef<HTMLElement | null>(null);
  const speedSectionRef = useRef<HTMLDivElement | null>(null);
  const speed = useLinkSpeed(loadSpeeds, active);
  const rows = inventory.routes;
  const poolsById = new Map((inventory.relayPools ?? []).map((p) => [p.id, p]));
  const landingGroups = inventory.landingGroups ?? [];
  const landingGroupsById = new Map(landingGroups.map((item) => [item.id, item]));
  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  const nodeName = (id: string) => (privacy.masked ? privacy.nodeName(id, names.get(id)) : (names.get(id) ?? id));
  const nodeLabelText = (id: string) => formatNodeWithFlag(nodeName(id), regions?.get(id));
  const poolName = (id?: string) => (id ? privacy.poolName(id, poolsById.get(id)?.name ?? id) : "");
  const groupName = (id: string) => privacy.landingGroupName(id, landingGroupsById.get(id)?.name ?? id);
  const groupSearchText = (id?: string) => {
    if (!id) return "";
    const group = landingGroupsById.get(id);
    return [
      groupName(id),
      ...(group?.members.map((member) => `${nodeName(member.nodeId)} ${nodeRegionSearchText(regions?.get(member.nodeId))}`) ?? []),
    ].join(" ");
  };
  const legLandingGroupInfo = (row: Route, landingId: string) => {
    const binding = row.landingGroup;
    const isIpv4Leg = Boolean(row.ipv4EgressId && landingId === row.ipv4EgressId);
    const groupId = isIpv4Leg ? binding?.ipv4GroupId : binding?.primaryGroupId;
    const readyIds = isIpv4Leg ? (binding?.ipv4ReadyIds ?? []) : (binding?.primaryReadyIds ?? []);
    const group = groupId ? landingGroupsById.get(groupId) : undefined;
    return {
      isIpv4Leg,
      isSplitRoute: Boolean(row.ipv4EgressId),
      groupId,
      groupName: groupId ? groupName(groupId) : "",
      active: Boolean(binding?.active && groupId),
      prepared: Boolean(binding && !binding.active && groupId),
      applied: Boolean(binding?.applied),
      readyIds,
      totalMembers: group?.members.length ?? 0,
    };
  };
  const landingUnsupportedReason = (row: Route): string => {
    if (row.clientChainId) return "客户端链式线路不支持绑定落地组。";
    if (row.pendingLegacyCutover) return "该线路正处于旧三跳待切换阶段，请先完成中转池切换后再配置落地组。";
    if (row.retiringLegacyTransport) return "旧三跳传输退场中，请等待入口回执清理完成后再配置落地组。";
    return "";
  };
  const routeTopologySelection = (row: Route, landingId: string): TopologySelection => {
    if (row.relayPoolId) return { kind: "pool", id: row.relayPoolId };
    if (row.relayId) return { kind: "legacy-relay", id: `legacy-relay:${row.relayId}` };
    const binding = row.landingGroup;
    const groupId = landingId === row.ipv4EgressId ? binding?.ipv4GroupId : binding?.primaryGroupId;
    return { kind: "landing", id: (binding?.active && groupId) || landingId };
  };
  const groupedName = (row: Route, landingId: string) => {
    const binding = row.landingGroup;
    const groupId = landingId === row.ipv4EgressId ? binding?.ipv4GroupId : binding?.primaryGroupId;
    return binding?.active && groupId ? groupName(groupId) : nodeName(landingId);
  };
  const label = (row: Route) => `${nodeName(row.entryId)} → ${groupedName(row, row.egressId)}`;
  const accountName = (id: string) => privacy.accountName(id, accountDisplayLabel(inventory.accounts, id));
  const landingIds = (row: Route) => [...new Set([row.egressId, row.ipv4EgressId].filter((id): id is string => !!id))];
  const isThreeHop = (row: Route) => !!row.relayId || !!row.relayPoolId;
  const latencyIndex = indexTwoHopLatencies(latency.values);
  const routeLatency = (row: Route, landingId: string) =>
    isThreeHop(row) ? undefined : findTwoHopLatency(
      latency.values, row, landingId, landingId === row.ipv4EgressId ? row.ipv4Port ?? 0 : row.port, latencyIndex,
    );
  const state = (row: Route) => routeLabels[row.state] ?? "未确认";
  const paused = (id: string) => isSuspensionActive(inventory.availability?.nodes[id], latency.now);
  const pooledSummary = (row: Route) =>
    row.relayPoolId ? summarizePooledRoute(row, inventory, latency.now, latency.values, latencyIndex) : undefined;

  const listState = (row: Route) => {
    if (!row.enabled) return { enabled: false, detail: "线路开关已关闭。" };
    const account = inventory.accounts.find((item) => item.account.id === row.accountId);
    if (account && !account.account.plan.enabled) return { enabled: false, label: "账户已停用", detail: "账户已停用，线路开关仍为启用。" };
    if (row.state === "policy-disabled") return { enabled: false, label: "策略限制", detail: "账户额度或策略限制了此线路，线路开关仍为启用。" };
    if (row.state === "temporarily-suspended" || paused(row.entryId) || (!row.landingGroup?.active && landingIds(row).some(paused)) || (!!row.relayId && paused(row.relayId))) {
      return { enabled: false, label: "节点临时停用", detail: "相关入口、中转或落地暂时停用，线路开关仍为启用。" };
    }
    if (row.landingGroup?.active) {
      if (!row.landingGroup.applied) return { enabled: false, label: "待应用", detail: "等待入口应用当前落地组配置。" };
      return row.state === "verified"
        ? { enabled: true, detail: "落地组路径已核验。" }
        : { enabled: false, label: "待核验", detail: "等待所选落地组路径通过探测。" };
    }
    if (row.relayPoolId) {
      const admitted = row.activeRelayIds ? row.activeRelayIds.length : row.activeRelays ?? 0;
      if (admitted === 0) {
        return {
          enabled: false,
          label: "池空阻断",
          tone: "warning" as const,
          detail: "中转池当前没有已准入的可用中转，线路已按安全策略阻断，不会回退直连。",
        };
      }
      if (!inventory.runtimes.some((node) => node.id === row.entryId && node.runtimeReady)) {
        return {
          enabled: false,
          label: "未确认",
          detail: "线路已配置中转池，但入口尚未上报当前修订的应用回执。",
        };
      }
      return {
        enabled: true,
        detail: `线路已启用，当前有 ${admitted} 个已准入中转候选；实际健康与延迟以入口路径探活采样为准。`,
      };
    }
    if (row.relayId && [row.entryId, row.relayId, row.egressId].some((id) => !inventory.runtimes.some((node) => node.id === id && node.runtimeReady))) {
      return { enabled: false, label: "未确认", detail: "线路开关已启用，但入口、中转或落地尚未确认当前配置；请检查节点状态。" };
    }
    return { enabled: true, detail: "线路已启用；实际连通性以检测结果为准。" };
  };

  const matchesSearch = (row: Route, q: string) => {
    const trimmed = q.trim().toLocaleLowerCase();
    if (!trimmed) return true;
    const binding = row.landingGroup;
    const exitKindText = binding?.active ? "落地组" : binding ? "落地组 待切换 已准备 固定出口" : "固定出口";
    return [
      proxyTypeLabel(row),
      row.relayId ? "固定中转" : "",
      exitKindText,
      label(row),
      privacy.routeCustomName(row.name),
      privacy.masked ? "" : row.id,
      nodeRegionSearchText(regions?.get(row.entryId)),
      row.relayId ? `${nodeName(row.relayId)} ${nodeRegionSearchText(regions?.get(row.relayId))}` : "",
      poolName(row.relayPoolId),
      poolName(row.pendingRelayPoolId),
      ...landingIds(row).map((id) => `${nodeName(id)} ${groupedName(row, id)} ${nodeRegionSearchText(regions?.get(id))}`),
      groupSearchText(binding?.primaryGroupId),
      groupSearchText(binding?.ipv4GroupId),
      accountName(row.accountId),
    ].join(" ")
      .toLocaleLowerCase()
      .includes(trimmed);
  };
  const matchesFilter = (row: Route, f: string) =>
    f === "all" || (f === "attention" ? Boolean(routeAttention?.has(row.id)) : f === "enabled" ? row.enabled : !row.enabled);

  const hostFilter = useMemo(() => {
    if (!hostId) return undefined;
    const host = groupRuntimesByPhysicalHost(inventory).find((item) => item.id === hostId);
    const runtimes = host?.runtimes ?? [];
    const name = physicalHostDisplayName(hostId, runtimes, names);
    return {
      name: privacy.masked ? privacy.nodeName(hostId, name) : name,
      routes: relatedRoutesForHost(inventory, runtimes),
    };
  }, [hostId, inventory, names, privacy]);
  const shown = rows.filter((row) => (!hostFilter || hostFilter.routes.has(row.id)) && matchesFilter(row, filter) && matchesSearch(row, query));
  const activeLandingGroupRoutes = rows.filter((row) => row.landingGroup?.active).length;
  const preparedLandingGroupRoutes = rows.filter((row) => row.landingGroup && !row.landingGroup.active).length;
  const groups = new Map<string, Route[]>();
  for (const row of shown) groups.set(row.entryId, [...(groups.get(row.entryId) ?? []), row]);
  const itemKey = (row: Route, landingId: string) => `server/${row.id}/${landingId}`;
  const requestedLanding = (row: Route, landingId?: string) => {
    const ipv4 = row.ipv4EgressId;
    if (ipv4 && landingId && (landingId === ipv4 ||
        (row.landingGroup?.active && landingId === row.landingGroup.ipv4GroupId))) {
      return ipv4;
    }
    return row.egressId;
  };
  const current = rows.find((row) => landingIds(row).some((landingId) => itemKey(row, landingId) === selected));
  const currentLandingId = current && landingIds(current).find((landingId) => itemKey(current, landingId) === selected);
  const currentProxyType = current ? proxyTypeLabel(current) : "";
  const currentPooled = current && !current.landingGroup?.active ? pooledSummary(current) : undefined;
  const currentRelayAdmissionKnown = current?.activeRelayIds !== undefined || !current?.activeRelays;
  const currentDeliveryStage = current ? evaluateLiveRouteStage(inventory, current, latency.now) : undefined;
  const currentTroubleshootCauses = (() => {
    if (!current) return [] as string[];
    const causes: string[] = [];
    if (!current.enabled) {
      causes.push("该线路开关已关闭。");
    } else {
      const account = inventory.accounts.find((a) => a.account.id === current.accountId);
      if (account && !account.account.plan.enabled) {
        causes.push(`所属账户「${accountName(current.accountId)}」当前已停用。`);
      }
      if (current.state === "policy-disabled") {
        causes.push("账户额度已满或已过到期时间，策略限制了该线路放行。");
      }
      const checkNode = (id: string, roleLabel: string) => {
        const pause = inventory.availability?.nodes[id];
        if (isSuspensionActive(pause, latency.now)) {
          causes.push(`${roleLabel}「${nodeName(id)}」处于临时停用状态（${pause?.reason === "traffic-exhausted" ? "流量用尽" : "维护"}）。`);
          return;
        }
        const rt = runtimesById.get(id);
        if (!rt || !rt.runtimeReady) {
          causes.push(`${roleLabel}「${nodeName(id)}」尚未上报就绪回执或当前离线。`);
        }
      };
      checkNode(current.entryId, "入口");
      if (current.relayId) checkNode(current.relayId, "中转");
      if (!current.landingGroup?.active) {
        for (const lId of landingIds(current)) checkNode(lId, lId === current.ipv4EgressId ? "IPv4 落地" : "固定出口落地");
      } else {
        if (!current.landingGroup.applied) causes.push("入口尚未回报当前落地组配置应用回执。");
        if (current.landingGroup.primaryGroupId && current.landingGroup.primaryReadyIds.length === 0) {
          causes.push(`落地组「${groupName(current.landingGroup.primaryGroupId)}」当前 0 台路径通过探测。`);
        }
        if (current.landingGroup.ipv4GroupId && current.landingGroup.ipv4ReadyIds.length === 0) {
          causes.push(`IPv4 落地组「${groupName(current.landingGroup.ipv4GroupId)}」当前 0 台路径通过探测。`);
        }
        if (currentDeliveryStage?.kind === "verified") {
          for (const group of degradedLandingGroups(current, landingGroupsById)) {
            causes.push(`「${groupName(group.id)}」主用暂无可用路径，备用可用。`);
          }
        }
      }
      if (currentPooled) {
        if (currentPooled.blockedByEmptyPool) {
          causes.push(`中转池「${poolName(current.relayPoolId)}」暂无已准入的可用中转（线路已阻断，不会回退直连）。`);
        } else if (currentPooled.awaitingAdmission) {
          causes.push("入口或中转成员还在同步配置，当前没有已准入的候选。");
        } else {
          for (const path of currentPooled.paths) {
            if (path.telemetry.state === "unhealthy") {
              causes.push(
                `经「${nodeName(path.relayNodeId)}」路径探活失败${path.telemetry.lastErrorReason ? `（${privacy.sanitizeMessage(path.telemetry.lastErrorReason)}）` : ""}。`,
              );
            }
          }
        }
      } else if (!current.relayId && !current.landingGroup?.active) {
        for (const lId of landingIds(current)) {
          const sample = routeLatency(current, lId);
          if (sample?.state === "unreachable") {
            causes.push(`入口「${nodeName(current.entryId)}」到「${nodeName(lId)}」最近 3 次 TCP 探活均不可达。`);
          } else if (sample?.state === "unavailable") {
            causes.push(`入口「${nodeName(current.entryId)}」到「${nodeName(lId)}」探活不可用（节点离线或暂停）。`);
          } else if (sample && (sample.state === "stale" || (sample.checkedAt && latency.now - Date.parse(sample.checkedAt) > 120_000))) {
            causes.push(`到「${nodeName(lId)}」的 TCP 探活结果已过期，可在下方「TCP 连接记录」查看或触发全量 TCP 探活。`);
          }
        }
      }
      if (latency.error) {
        causes.push(`延迟探活刷新失败：${privacy.sanitizeMessage(latency.error)}`);
      }
    }
    return causes;
  })();
  const currentHasNodeIssue = Boolean(
    current &&
      (paused(current.entryId) ||
        (!current.landingGroup?.active && landingIds(current).some(paused)) ||
        (current.relayId ? paused(current.relayId) : false) ||
        !inventory.runtimes.some((n) => n.id === current.entryId && n.runtimeReady) ||
        (!current.landingGroup?.active && landingIds(current).some((id) => !inventory.runtimes.some((n) => n.id === id && n.runtimeReady)))),
  );

  useEffect(() => {
    if (!visible || !routeListRequest || routeListRequest.seq === lastHandledListRequest.current) return;
    lastHandledListRequest.current = routeListRequest.seq;
    returnFocusRef.current = null;
    setFilter(routeListRequest.filter);
    setHostId(routeListRequest.hostId ?? "");
    setQuery("");
    setSelected("");
    setDeleteKey("");
    setLandingHighlighted(false);
    setPendingFocus(null);
  }, [routeListRequest, visible]);

  useEffect(() => {
    if (!visible || !focusRouteRequest || focusRouteRequest.seq === lastHandledFocusSeq.current) return;
    lastHandledFocusSeq.current = focusRouteRequest.seq;
    returnFocusRef.current = null;
    setDeleteKey("");
    const target = inventory.routes.find(
      (row) =>
        row.id === focusRouteRequest.routeId &&
        (!focusRouteRequest.accountId || row.accountId === focusRouteRequest.accountId),
    );
    if (target) {
      // Clear conflicting filter or search query so the targeted route by exact ID is always visible and selected
      if (hostFilter && !hostFilter.routes.has(target.id)) setHostId("");
      if (!matchesFilter(target, filter)) setFilter("all");
      if (query && !matchesSearch(target, query)) setQuery("");
      setLandingHighlighted(false);
      setSelected(itemKey(target, requestedLanding(target, focusRouteRequest.egressId)));
      setPendingFocus(null);
      onFocusRouteResolved?.(focusRouteRequest.seq);
    } else {
      // Clear stale selection immediately so an old route inspector never covers the missing-route refresh notice
      setLandingHighlighted(false);
      setSelected("");
      setPendingFocus(focusRouteRequest);
    }
  }, [filter, focusRouteRequest, hostFilter, inventory.routes, onFocusRouteResolved, query, visible]);

  useEffect(() => {
    if (!visible || !pendingFocus) return;
    const target = inventory.routes.find(
      (row) =>
        row.id === pendingFocus.routeId &&
        (!pendingFocus.accountId || row.accountId === pendingFocus.accountId),
    );
    if (!target) return;
    // Clear conflicting filter or search query so the targeted route by exact ID is always visible and selected
    if (hostFilter && !hostFilter.routes.has(target.id)) setHostId("");
    if (!matchesFilter(target, filter)) setFilter("all");
    if (query && !matchesSearch(target, query)) setQuery("");
    setLandingHighlighted(false);
    setSelected(itemKey(target, requestedLanding(target, pendingFocus.egressId)));
    const resolvedSeq = pendingFocus.seq;
    setPendingFocus(null);
    onFocusRouteResolved?.(resolvedSeq);
  }, [filter, hostFilter, inventory.routes, onFocusRouteResolved, pendingFocus, query, visible]);

  const openRouteDetail = (key: string, focusTarget?: "landing", trigger?: HTMLButtonElement | null) => {
    if (pendingFocus) {
      const dismissedSeq = pendingFocus.seq;
      setPendingFocus(null);
      onFocusRouteResolved?.(dismissedSeq);
    }
    setDeleteKey("");
    setSelected(key);
    returnFocusRef.current = trigger ?? null;
    if (focusTarget === "landing") {
      setLandingHighlighted(true);
      setLandingFocusSeq((seq) => seq + 1);
    } else {
      setLandingHighlighted(false);
    }
  };

  const closeInspector = useCallback(() => {
    setDeleteKey("");
    setSelected("");
    setLandingHighlighted(false);
    const trigger = returnFocusRef.current;
    returnFocusRef.current = null;
    (trigger?.isConnected ? trigger : searchInputRef.current)?.focus();
  }, []);

  useEffect(() => {
    if (!visible || !current || landingFocusSeq === 0 || landingFocusSeq === lastHandledLandingFocusSeq.current) return;
    lastHandledLandingFocusSeq.current = landingFocusSeq;
    landingSectionRef.current?.scrollIntoView?.({ block: "nearest", behavior: "auto" });
    landingHeadingRef.current?.focus?.({ preventScroll: false });
  }, [current, landingFocusSeq, visible]);

  const isInspectorOpen = Boolean(visible && current);
  useEffect(() => {
    if (!isInspectorOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="listbox"]')) return;
      event.preventDefault();
      closeInspector();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeInspector, isInspectorOpen]);

  const reason = (row: Route, landingId: string) => {
    if (!row.enabled) return "该线路已停用。";
    if (isThreeHop(row)) return "请通过客户端测速。";
    if (!listState(row).enabled) return listState(row).detail;
    const authorized = inventory.routes.some(
      (route) =>
        route.enabled &&
        !["disabled", "temporarily-suspended", "policy-disabled"].includes(route.state) &&
        route.entryId === row.entryId &&
        (route.egressId === landingId || route.ipv4EgressId === landingId),
    );
    if (!authorized || row.entryId === landingId) return "该入口与落地配对未启用测速。";
    const ready = new Set(inventory.runtimes.filter((node) => node.runtimeReady).map((node) => node.id));
    if (!ready.has(row.entryId) || !ready.has(landingId)) return "两端节点就绪后可测速。";
    const measured = routeLatency(row, landingId);
    if (measured?.latencyMs != null && measured.latencyMs > 100) return "线路参考延迟超过 100ms，无法开始测速。";
    return "";
  };

  const toggle = (row: Route) => {
    const account = inventory.accounts.find((a) => a.account.id === row.accountId);
    if (!account) return;
    void save("routes", buildRouteChangePayload(row, { enabled: !row.enabled, expectedRevision: account.account.desiredRevision }));
  };
  const toggleUDP = (row: Route) => {
    const account = inventory.accounts.find((a) => a.account.id === row.accountId);
    if (!account) return;
    void save("routes", buildRouteChangePayload(row, { udp: !row.udp, expectedRevision: account.account.desiredRevision }));
  };
  const toggleHideNative = (row: Route) => {
    const account = inventory.accounts.find((a) => a.account.id === row.accountId);
    if (!account) return;
    void save("routes", buildRouteChangePayload(row, { hideNative: !row.hideNative, expectedRevision: account.account.desiredRevision }));
  };
  const hiddenBySibling = (row: Route) =>
    inventory.routes.some(
      (other) => other.id !== row.id && other.accountId === row.accountId && other.entryId === row.entryId && other.enabled && other.hideNative,
    );
  const remove = async (row: Route) => {
    const account = inventory.accounts.find((a) => a.account.id === row.accountId);
    if (!account || row.enabled) return;
    const ok = await save("routes", buildRouteChangePayload(row, { enabled: false, delete: true, expectedRevision: account.account.desiredRevision }));
    if (ok) {
      setDeleteKey("");
      setSelected("");
      setLandingHighlighted(false);
      returnFocusRef.current = null;
    }
  };

  return (
    <div className="gl-split gl-route-split">
      <div className="gl-primary">
        <div className="gl-toolbar gl-route-toolbar">
          <div className="gl-search">
            <Search aria-hidden="true" />
            <input ref={searchInputRef} aria-label="搜索线路" placeholder="搜索入口、中转、落地、落地组或账户…" value={query} onChange={(e) => setQuery(e.target.value)} />
            {query ? (
              <button type="button" className="gl-search-clear" aria-label="清除搜索" onClick={() => {
                setQuery("");
                searchInputRef.current?.focus();
              }}>
                <X aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <div className="gl-segment" role="group" aria-label="按线路状态筛选" title="按线路开关筛选；需关注仅统计开关开启且存在阻断、待核验或已知探活异常的线路。">
            {[
              ["all", "全部"],
              ["enabled", "开关开启"],
              ["disabled", "开关关闭"],
              ...(routeAttention ? [["attention", `需关注的启用线路（${routeAttention.size}）`]] : []),
            ].map(([id, text]) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {text}
              </button>
            ))}
          </div>
        </div>
        {hostFilter ? (
          <div className="gl-overview-actions mb-3 items-center" role="group" aria-label="关联主机筛选">
            <span>关联主机 · {hostFilter.name}（{hostFilter.routes.size} 条转发线路）</span>
            <Button type="button" variant="ghost" size="sm" onClick={() => setHostId("")}>清除节点筛选</Button>
          </div>
        ) : null}
        {pendingFocus ? (
          <div className="gl-delivery-missing-bar" role="status">
            <span>
              目标线路（{pendingFocus.entryId && pendingFocus.egressId ? `${nodeLabelText(pendingFocus.entryId)} → ${nodeLabelText(pendingFocus.egressId)}` : privacy.masked ? (pendingFocus.label ? privacy.sanitizeMessage(pendingFocus.label) : privacy.identifier(pendingFocus.routeId)) : (pendingFocus.label || pendingFocus.routeId)}）暂未出现在当前本地清单中；如刚完成保存，可点击刷新状态同步（不会重复写入）。
            </span>
            <div className="gl-delivery-missing-actions">
              {onRefreshInventory ? (
                <Button type="button" variant="outline" disabled={disabled} onClick={onRefreshInventory}>
                  <RefreshCw />
                  刷新状态
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  const dismissedSeq = pendingFocus.seq;
                  setPendingFocus(null);
                  onFocusRouteResolved?.(dismissedSeq);
                }}
              >
                收起提示
              </Button>
            </div>
          </div>
        ) : null}
        {latency.error ? (
          <p role="status" className="gl-inline-error">
            {privacy.sanitizeMessage(latency.error)}
          </p>
        ) : null}
        {[...latency.values.values()].some((value) => value.historyUnavailable) ? (
          <p role="status" className="gl-inline-error">
            延迟历史暂时无法保存，重启后可能丢失；当前检测不受影响。
          </p>
        ) : null}
        {speed.connectionError ? (
          <p role="status" className="gl-inline-error">
            测速结果暂时无法更新：{privacy.sanitizeMessage(speed.connectionError)}
          </p>
        ) : null}
        <div className="gl-table-scroll">
          <table className="gl-data-table gl-routes">
            <thead>
              <tr>
                <th>线路与路径</th>
                <th>TCP 延迟 / 探活</th>
                <th>线路测速</th>
                <th>操作</th>
              </tr>
            </thead>
            {[...groups].map(([entryId, group]) => (
              <tbody key={entryId}>
                <tr className="gl-route-group">
                  <th colSpan={4} scope="rowgroup">
                    <div className="gl-route-group-bar">
                      <span className="gl-route-group-entry">
                        入口 · <NodeLabel name={nodeName(entryId)} regionCode={regions?.get(entryId)} />
                        <span className="gl-route-group-count">{group.length} 组</span>
                      </span>
                      {landingGroups.length > 0 && !runtimesById.get(entryId)?.landingGroupCapable ? (
                        <span className="gl-route-group-note">入口暂不支持落地组</span>
                      ) : null}
                    </div>
                  </th>
                </tr>
                {group.flatMap((row) =>
                  landingIds(row).map((landingId, index) => {
                    const key = itemKey(row, landingId);
                    const status = evaluateLiveRouteStage(inventory, row, latency.now);
                    const leg = legLandingGroupInfo(row, landingId);
                    const attention = routeAttention?.get(row.id);
                    const attentionReason = !attention?.landingId || attention.landingId === landingId ||
                      leg.active && attention.landingId === leg.groupId
                      ? attention?.reason
                      : undefined;
                    const summary = pooledSummary(row);
                    const name = groupedName(row, landingId);
                    const unsupportedReason = landingUnsupportedReason(row);
                    const rowLabel = `${label(row)}${index > 0 ? ` · IPv4 ${nodeName(landingId)}` : ""}`;
                    const meta = [
                      proxyTypeLabel(row),
                      row.relayPoolId
                        ? `经池 ${poolName(row.relayPoolId)} (${summary?.admittedCount ?? 0}/${summary?.totalMembers ?? 0})`
                        : row.relayId
                          ? `经 ${nodeLabelText(row.relayId)}`
                          : "",
                      row.pendingLegacyCutover ? `待切池 ${poolName(row.pendingRelayPoolId)}` : "",
                      row.retiringLegacyTransport ? "旧三跳退场中" : "",
                      privacy.routeCustomName(row.name),
                      row.hideNative ? (row.enabled ? "隐藏单跳 VLESS" : "已设隐藏单跳 VLESS") : "",
                      inventory.accounts.length > 1 ? accountName(row.accountId) : "",
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <tr key={key} data-route-id={row.id} data-selected={selected === key} onClick={() => openRouteDetail(key)}>
                        <td>
                          <div className="gl-route-heading">
                            <div className="gl-route-title-row">
                              <span className="gl-status" data-tone={status.tone} title={status.detail}>
                                {status.label}
                              </span>
                              <button
                                type="button"
                                className="gl-route-name"
                                title={name}
                                aria-label={name}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  openRouteDetail(key, undefined, event.currentTarget);
                                }}
                              >
                                <NodeLabel name={name} regionCode={leg.active ? undefined : regions?.get(landingId)} />
                              </button>
                              {leg.isSplitRoute ? (
                                <span className="gl-route-pill" data-tone="muted">
                                  {leg.isIpv4Leg ? "IPv4 分流" : "IPv6 主流"}
                                </span>
                              ) : null}
                              {leg.active ? (
                                <span className="gl-route-pill" data-tone="accent">
                                  落地组
                                </span>
                              ) : leg.prepared ? (
                                <span className="gl-route-pill" data-tone="warning">
                                  待切换 · {leg.groupName}
                                </span>
                              ) : landingGroups.length > 0 && !unsupportedReason ? (
                                <span className="gl-route-pill" data-tone="muted">
                                  固定出口
                                </span>
                              ) : null}
                            </div>
                            <div className="gl-route-path-line">
                              <span className="gl-route-hop">
                                <NodeLabel name={nodeName(row.entryId)} regionCode={regions?.get(row.entryId)} />
                              </span>
                              {row.relayPoolId ? (
                                <>
                                  <ArrowRight className="gl-route-path-arrow" aria-hidden="true" />
                                  <span className="gl-route-hop" data-hop="relay">
                                    中转池 · {poolName(row.relayPoolId)}
                                  </span>
                                </>
                              ) : row.relayId ? (
                                <>
                                  <ArrowRight className="gl-route-path-arrow" aria-hidden="true" />
                                  <span className="gl-route-hop" data-hop="relay">
                                    <NodeLabel name={nodeName(row.relayId)} regionCode={regions?.get(row.relayId)} />
                                  </span>
                                </>
                              ) : null}
                              <ArrowRight className="gl-route-path-arrow" aria-hidden="true" />
                              <span className="gl-route-hop" data-hop={leg.active ? "landing-group" : "landing"}>
                                {leg.active ? (
                                  `落地组 · ${leg.groupName}`
                                ) : (
                                  <NodeLabel name={nodeName(landingId)} regionCode={regions?.get(landingId)} />
                                )}
                              </span>
                            </div>
                            {hostFilter ? <small className="gl-route-meta">关联角色 · {hostFilter.routes.get(row.id)?.join("、")}</small> : null}
                            {meta ? (
                              <small className="gl-route-meta" title={meta}>
                                {meta}
                              </small>
                            ) : null}
                            {filter === "attention" && attentionReason && attentionReason !== status.label ? (
                              <small className="gl-route-meta">{attentionReason}</small>
                            ) : null}
                          </div>
                        </td>
                        <td>
                          {leg.active ? (
                            !leg.applied ? (
                              <span className="gl-status" data-tone="warning">待入口应用回执</span>
                            ) : (
                              <div className="gl-pooled-telemetry-cell">
                                <span className="gl-status" data-tone={leg.readyIds.length > 0 ? "good" : "bad"}>
                                  {leg.totalMembers > 0 ? `${leg.readyIds.length}/${leg.totalMembers}` : leg.readyIds.length} 台路径可用
                                </span>
                                <small className="gl-secondary">落地组探活</small>
                              </div>
                            )
                          ) : (
                            <div className="gl-route-telemetry-stack">
                              {summary ? (
                                <PooledLatencyCell summary={summary} />
                              ) : (
                                <LatencyCell hideEmpty value={routeLatency(row, landingId)} now={latency.now} failed={!!latency.error} />
                              )}
                              {leg.prepared ? (
                                <small className="gl-route-prep-telemetry">
                                  {!leg.applied
                                    ? "待切换 · 等待入口回执"
                                    : leg.readyIds.length > 0
                                      ? `待切换 · ${leg.readyIds.length}${leg.totalMembers > 0 ? `/${leg.totalMembers}` : ""} 台路径可用`
                                      : "待切换 · 等待路径探测"}
                                </small>
                              ) : null}
                            </div>
                          )}
                        </td>
                        <td>
                          {row.landingGroup?.active ? "—" : row.relayPoolId ? (
                            <span className="gl-secondary">三跳代理 · 中转池</span>
                          ) : row.relayId ? (
                            "—"
                          ) : (
                            <RouteSpeedSummary test={speed.latest.get(speedKey(row.entryId, landingId))} />
                          )}
                        </td>
                        <td>
                          <div className="gl-route-row-actions">
                            <Button
                              type="button"
                              size="sm"
                              variant={leg.prepared ? "default" : unsupportedReason ? "ghost" : "outline"}
                              className="gl-route-landing-trigger"
                              title={unsupportedReason || (leg.prepared ? "查看待切换落地组并完成切换" : "打开该线路的最终落地与落地组管理")}
                              aria-label={`管理 ${rowLabel} 的落地`}
                              onClick={(event) => {
                                event.stopPropagation();
                                openRouteDetail(key, "landing", event.currentTarget);
                              }}
                            >
                              <Layers aria-hidden="true" />
                              <span>管理落地</span>
                            </Button>
                            <button
                              type="button"
                              className="gl-icon-button"
                              aria-label={`查看 ${rowLabel} 线路详情`}
                              onClick={(event) => {
                                event.stopPropagation();
                                openRouteDetail(key, undefined, event.currentTarget);
                              }}
                            >
                              <ChevronRight aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }),
                )}
              </tbody>
            ))}
          </table>
          {!shown.length ? (
            <div className="gl-empty">
              <Search />
              <h3>
                {rows.length === 0
                  ? inventory.accounts.length === 0
                    ? "还没有账户"
                    : "还没有配置转发线路"
                  : filter === "attention" && !query && !hostFilter ? "当前没有需关注线路" : "没有匹配的线路"}
              </h3>
              {rows.length === 0 && inventory.accounts.length === 0 ? (
                <p>请先在「账户与订阅」创建账户，再新增线路。</p>
              ) : null}
              {rows.length === 0 ? (
                inventory.accounts.length === 0 && onCreateAccount ? (
                  <Button type="button" variant="outline" onClick={onCreateAccount}>
                    前往账户与订阅
                  </Button>
                ) : inventory.accounts.length > 0 && onCreateRoute ? (
                  <Button type="button" disabled={disabled} onClick={onCreateRoute}>
                    新增线路
                  </Button>
                ) : null
              ) : query || filter !== "all" || hostFilter ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setQuery("");
                    setFilter("all");
                    setHostId("");
                  }}
                >
                  清除筛选
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        {rows.length > 0 ? (
          <footer className="gl-list-footer">
            共 {rows.length} 条转发线路 · 当前显示 {shown.length} 条
            {activeLandingGroupRoutes > 0 ? ` · ${activeLandingGroupRoutes} 条已使用落地组` : ""}
            {preparedLandingGroupRoutes > 0 ? ` · ${preparedLandingGroupRoutes} 条落地组待切换` : ""}
          </footer>
        ) : null}
      </div>

      {visible && current ? (
        <aside className="gl-inspector" data-mobile-open="true" data-route-id={current.id} aria-label="线路详情">
          <header className="gl-route-inspector-head">
            <div className="gl-route-inspector-title">
              <div className="gl-route-inspector-title-row">
                <h2>线路详情</h2>
                {currentProxyType ? <span className="gl-route-pill" data-tone="muted">{currentProxyType}</span> : null}
              </div>
              <p className="gl-route-inspector-path">
                <NodeLabel name={nodeName(current.entryId)} regionCode={regions?.get(current.entryId)} />
                {current.relayPoolId ? (
                  <>
                    <ArrowRight className="gl-route-path-arrow" aria-hidden="true" />
                    <span>中转池 · {poolName(current.relayPoolId)}</span>
                  </>
                ) : current.relayId ? (
                  <>
                    <ArrowRight className="gl-route-path-arrow" aria-hidden="true" />
                    <NodeLabel name={nodeName(current.relayId)} regionCode={regions?.get(current.relayId)} />
                  </>
                ) : null}
                <ArrowRight className="gl-route-path-arrow" aria-hidden="true" />
                <span>
                  {current.landingGroup?.active && current.landingGroup.primaryGroupId ? (
                    `落地组 · ${groupName(current.landingGroup.primaryGroupId)}`
                  ) : (
                    <NodeLabel name={nodeName(current.egressId)} regionCode={regions?.get(current.egressId)} />
                  )}
                  {current.ipv4EgressId
                    ? ` + IPv4 ${current.landingGroup?.active && current.landingGroup.ipv4GroupId ? `落地组 · ${groupName(current.landingGroup.ipv4GroupId)}` : nodeLabelText(current.ipv4EgressId)}`
                    : ""}
                </span>
              </p>
            </div>
            <button type="button" className="gl-icon-button" aria-label="关闭线路详情" onClick={closeInspector}>
              <X aria-hidden="true" />
            </button>
          </header>
          {currentDeliveryStage ? (
            <div className="gl-delivery-stage-card" role="note" data-delivery-stage={currentDeliveryStage.kind}>
              <span className="gl-status" data-tone={currentDeliveryStage.tone}>
                转发状态 · {currentDeliveryStage.label}
              </span>
              <p className="gl-context-copy">{currentDeliveryStage.detail}</p>
              {onOpenAccountSubscription || onOpenTopology ? (
                <div className="gl-route-stage-actions">
                  {onOpenAccountSubscription ? (
                    <Button
                      type="button"
                      className="gl-wide"
                      variant="outline"
                      onClick={() => onOpenAccountSubscription(current.accountId, [current.id])}
                    >
                      <Link2 aria-hidden="true" />
                      查看账户订阅清单
                    </Button>
                  ) : null}
                  {onOpenTopology ? (
                    <Button
                      type="button"
                      className="gl-wide"
                      variant="outline"
                      onClick={() => onOpenTopology(routeTopologySelection(current, currentLandingId ?? current.egressId))}
                    >
                      <Network aria-hidden="true" />
                      在拓扑图中查看
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="gl-route-diag-card" role="note" aria-label="断线排查与当前已知原因">
            {currentTroubleshootCauses.length > 0 ? (
              <>
                <strong>排查线索</strong>
                <ul>
                  {currentTroubleshootCauses.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="gl-context-copy">未发现线路阻断。</p>
            )}
            <div className="gl-overview-actions">
              {current.landingGroup?.active ? (
                <Button type="button" variant="outline"
                  onClick={() => probeSectionRef.current?.scrollIntoView?.({ block: "start", behavior: "auto" })}>
                  查看落地组探活
                </Button>
              ) : !isThreeHop(current) ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => probeSectionRef.current?.scrollIntoView?.({ block: "start", behavior: "auto" })}
                  >
                    查看探活记录
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => speedSectionRef.current?.scrollIntoView?.({ block: "start", behavior: "auto" })}
                  >
                    定位线路测速
                  </Button>
                </>
              ) : currentPooled ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => probeSectionRef.current?.scrollIntoView?.({ block: "start", behavior: "auto" })}
                  >
                    查看路径探活
                  </Button>
                  {onRefreshInventory ? (
                    <Button type="button" variant="outline" onClick={onRefreshInventory}>
                      <RefreshCw />
                      刷新状态
                    </Button>
                  ) : null}
                  {onOpenManagePools && (currentPooled.admittedCount === 0 ||
                      currentPooled.admittedCount < currentPooled.totalMembers || currentPooled.unhealthyCount > 0) ? (
                    <Button type="button" variant="outline" onClick={onOpenManagePools}>
                      检查中转池
                    </Button>
                  ) : null}
                </>
              ) : null}
              {onOpenNodes && currentHasNodeIssue ? (
                <Button type="button" variant="outline" onClick={onOpenNodes}>
                  检查节点状态
                </Button>
              ) : null}
            </div>
          </div>
          {landingUnsupportedReason(current) ? (
            <section
              ref={landingSectionRef}
              className="gl-landing-group-binding gl-route-landing-panel"
              data-focused={landingHighlighted || undefined}
              aria-labelledby={unsupportedLandingId}
            >
              <h3 id={unsupportedLandingId} ref={landingHeadingRef} tabIndex={-1}>最终落地</h3>
              <p className="gl-context-copy">{landingUnsupportedReason(current)}</p>
              {current.pendingLegacyCutover && onOpenManageCutover ? (
                <div className="gl-pool-card-actions">
                  <Button type="button" variant="outline" onClick={onOpenManageCutover}>
                    <SlidersHorizontal aria-hidden="true" />
                    查看旧三跳切换
                  </Button>
                </div>
              ) : null}
            </section>
          ) : !current.landingGroup && landingGroups.length === 0 ? (
            <section
              ref={landingSectionRef}
              className="gl-landing-group-binding gl-route-landing-panel"
              data-focused={landingHighlighted || undefined}
              aria-labelledby={unsupportedLandingId}
            >
              <h3 id={unsupportedLandingId} ref={landingHeadingRef} tabIndex={-1}>最终落地</h3>
              <p className="gl-context-copy">
                当前使用固定出口（{nodeName(current.egressId)}{current.ipv4EgressId ? ` / IPv4 ${nodeName(current.ipv4EgressId)}` : ""}）。尚未创建落地组，可先在「高级管理 → 落地组」创建后再返回此线路准备与切换。
              </p>
              {onOpenManageLandings ? (
                <div className="gl-pool-card-actions">
                  <Button type="button" variant="outline" onClick={onOpenManageLandings}>
                    <SlidersHorizontal aria-hidden="true" />
                    前往落地组管理
                  </Button>
                </div>
              ) : null}
            </section>
          ) : (
            <LandingGroupRouteEditor
              key={current.id}
              route={current}
              groups={landingGroups}
              entryCapable={Boolean(runtimesById.get(current.entryId)?.landingGroupCapable)}
              names={names}
              disabled={disabled}
              save={save}
              sectionRef={landingSectionRef}
              headingRef={landingHeadingRef}
              highlighted={landingHighlighted}
            />
          )}
          <div className="gl-route-definitions">
            {(
              [
                ...(currentProxyType ? [{ title: "线路类型", value: currentProxyType }] : []),
                { title: "入口", value: nodeName(current.entryId), nodeId: current.entryId },
                ...(current.relayPoolId
                  ? [
                      { title: "中转池", value: poolName(current.relayPoolId) },
                      { title: "已准入候选", value: `${currentPooled?.admittedCount ?? 0} / ${currentPooled?.totalMembers ?? 0}` },
                    ]
                  : current.relayId
                    ? [{ title: "中转", value: nodeName(current.relayId), nodeId: current.relayId }]
                    : []),
                { title: "落地", value: groupedName(current, current.egressId), nodeId: current.landingGroup?.active && current.landingGroup.primaryGroupId ? undefined : current.egressId },
                ...(current.ipv4EgressId ? [{ title: "IPv4 落地", value: groupedName(current, current.ipv4EgressId), nodeId: current.landingGroup?.active && current.landingGroup.ipv4GroupId ? undefined : current.ipv4EgressId }] : []),
                ...(current.landingAddress && !(current.landingGroup?.active && current.landingGroup.primaryGroupId) ? [{ title: "落地地址", value: privacy.addressPort(current.landingAddress, current.port || 24000) }] : []),
                ...(current.egressIp ? [{ title: "指定出口", value: privacy.ip(current.egressIp) }] : []),
                ...(current.ingressFamily ? [{ title: "入中转地址族", value: current.ingressFamily.toUpperCase() }] : []),
                { title: "账户", value: accountName(current.accountId) },
                {
                  title: "单跳 VLESS",
                  value: current.hideNative
                    ? current.enabled
                      ? "已隐藏"
                      : hiddenBySibling(current)
                        ? "由他线隐藏"
                        : "已设隐藏"
                    : hiddenBySibling(current)
                      ? "由他线隐藏"
                      : "已保留",
                },
                { title: "线路开关", value: current.enabled ? "开启" : "关闭" },
                { title: "运行状态", value: currentDeliveryStage?.label ?? "未确认" },
              ] as Array<{ title: string; value: string; nodeId?: string }>
            ).map(({ title, value, nodeId }) => (
              <div key={title}>
                <h3>{title}</h3>
                <p title={value}>{nodeId ? <NodeLabel name={value} regionCode={regions?.get(nodeId)} /> : value}</p>
              </div>
            ))}
          </div>
          <p className="gl-context-copy">{current.udp ? "入口应用该线路的 UDP 配置后，刷新订阅可读取 UDP 能力。" : "UDP 未启用。"} UDP 443 保持阻断。</p>
          <p className="gl-context-copy">
            {current.hideNative
              ? current.enabled
                ? "订阅中已隐藏此入口的单跳 VLESS 节点，保留身份与历史流量。修改后请刷新订阅。"
                : hiddenBySibling(current)
                  ? "同入口的其他启用线路已隐藏单跳 VLESS 节点。"
                  : "重新启用此线路后，订阅将隐藏该入口的单跳 VLESS 节点，保留身份与历史流量。"
              : hiddenBySibling(current)
                ? "同入口的其他启用线路已隐藏单跳 VLESS 节点。关闭所有隐藏设置后可恢复显示。"
                : "此线路保留入口的单跳 VLESS 订阅项。"}
          </p>

          {current.pendingLegacyCutover ? (
            <section>
              <h3>旧三跳迁移切换</h3>
              <p className="gl-context-copy">
                该线路当前仍保留传统单中转运行，已关联目标中转池「{poolName(current.pendingRelayPoolId)}」。待中转与落地均上报 EIH 24000 回执后，可显式切换至中转池。
              </p>
              <Button
                className="gl-wide"
                variant="outline"
                disabled={disabled}
                onClick={() => void save("socket-cutover", { action: "cutover-legacy", grantId: current.id })}
              >
                切换至中转池
              </Button>
            </section>
          ) : null}

          <details className="gl-context-details gl-route-verification">
            <summary>查看验证信息</summary>
            <p>{state(current)}</p>
            <p className="gl-secondary">线路 ID：{privacy.identifier(current.id)}</p>
          </details>

          {current.landingGroup?.active ? (
            <section ref={probeSectionRef} className="gl-route-latencies">
              <LandingGroupPathDetails
                inventory={inventory}
                route={current}
                latencies={latency.values}
                latencyIndex={latencyIndex}
                now={latency.now}
                latencyFailed={!!latency.error}
                nodeName={nodeName}
                regions={regions}
              />
            </section>
          ) : currentPooled ? (
            <section ref={probeSectionRef} className="gl-route-latencies">
              <h3>路径探活</h3>
              {currentPooled.paths.length === 0 ? (
                <p className="gl-context-copy">
                  {currentPooled.pool && currentPooled.blockedByEmptyPool ? "中转池为空，线路已阻断。" : "暂无中转路径。"}
                </p>
              ) : (
                <ul className="gl-route-pool-paths">
                  {currentPooled.paths.map((path) => (
                    <li key={path.id} className="gl-route-pool-path-item">
                      <div className="gl-route-pool-path-head">
                        <div>
                          <strong>
                            #{path.memberOrder} <NodeLabel name={nodeName(path.relayNodeId)} regionCode={regions?.get(path.relayNodeId)} />
                          </strong>
                          <small className="gl-route-meta">
                            {relayAdmissionLabel(path, currentRelayAdmissionKnown)}
                          </small>
                        </div>
                        <div className="gl-route-pool-path-metric">
                          {path.telemetry.state === "healthy" ? (
                            <span className="gl-latency-value" data-tone={(path.telemetry.delayMs ?? 0) > 100 ? "slow" : "fast"}>
                              {path.telemetry.delayMs} ms
                            </span>
                          ) : path.telemetry.state === "unhealthy" ? (
                            <span className="gl-latency-value" data-tone="failure">
                              失败
                            </span>
                          ) : path.telemetry.state === "stale" ? (
                            <span className="gl-latency-value" data-tone="muted">
                              样本过期
                            </span>
                          ) : (
                            <span className="gl-secondary">尚无样本</span>
                          )}
                          <small className="gl-route-meta">
                            端到端 · {path.telemetry.sampledAt ? formatSampleAge(path.telemetry.sampledAt, latency.now) : "—"}
                            {path.telemetry.allSamples > 0 ? ` · ${path.telemetry.failedSamples}/${path.telemetry.allSamples} 失败` : ""}
                          </small>
                        </div>
                      </div>
                      {!path.admitted && currentRelayAdmissionKnown ? (
                        <p className="gl-secondary">{relayNotAdmittedEvidence(path)}</p>
                      ) : null}
                      {path.telemetry.state === "unhealthy" && path.telemetry.lastErrorReason ? (
                        <p className="gl-inline-error">最近探活失败原因：{privacy.sanitizeMessage(path.telemetry.lastErrorReason)}</p>
                      ) : null}
                      {path.admitted || path.leg1Latency || path.leg2Latency ? (
                        <div className="gl-route-pool-legs">
                          <div className="gl-route-pool-leg-row" data-leg="1" data-probe-key={path.leg1ProbeKey}>
                            <span
                              className="gl-route-pool-leg-label"
                              title={`${nodeName(path.entryId)} → ${nodeName(path.relayNodeId)} :24000`}
                            >
                              第一跳 · 入口 → 中转
                            </span>
                            <LatencyCell
                              value={path.leg1Latency}
                              now={latency.now}
                              failed={!!latency.error}
                              title="第一跳（入口到中转 24000）TCP 建连；失败率按最近检测的连接次数计算，不等于 ICMP 丢包率。"
                            />
                          </div>
                          <div className="gl-route-pool-leg-row" data-leg="2" data-probe-key={path.leg2ProbeKey}>
                            <span
                              className="gl-route-pool-leg-label"
                              title={`${nodeName(path.relayNodeId)} → ${nodeName(path.egressId)} :24000`}
                            >
                              第二跳 · 中转 → 落地
                            </span>
                            <LatencyCell
                              value={path.leg2Latency}
                              now={latency.now}
                              failed={!!latency.error}
                              title="第二跳（中转到落地 24000）TCP 建连；失败率按最近检测的连接次数计算，不等于 ICMP 丢包率。"
                            />
                          </div>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              <details className="gl-context-details">
                <summary>探活说明</summary>
                <p>端到端结果来自入口探活。两段 TCP 分别测试相邻节点的 24000 端口。采样失败只影响观测结果。</p>
              </details>
            </section>
          ) : current.relayId ? (
            <p className="gl-context-copy">旧三跳线路可在客户端检查连通性。</p>
          ) : (
            <>
              <section ref={probeSectionRef} className="gl-route-latencies">
                <div className="gl-route-section-head">
                  <h3>TCP 连接记录</h3>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={disabled || latency.busy}
                    title="向控制端请求全量刷新所有符合条件的 TCP 探活目标（含中转池逐段 TCP 检测，非单条线路单独探活）"
                    onClick={() => void latency.refresh(true)}
                  >
                    <RefreshCw className={latency.busy ? "gl-spinning" : ""} />
                    {latency.busy ? "检测中…" : "触发全量 TCP 探活"}
                  </Button>
                </div>
                <p className="gl-context-copy">
                  说明：「触发全量 TCP 探活」会向控制端请求刷新所有符合条件的 TCP 探活目标（含中转池逐段 TCP 检测），并非仅探测当前单条线路。
                </p>
                {landingIds(current).map((landingId) => (
                  <div className="gl-route-latency-detail" key={landingId}>
                    <p><NodeLabel name={nodeName(landingId)} regionCode={regions?.get(landingId)} /></p>
                    <LatencyCell value={routeLatency(current, landingId)} now={latency.now} failed={!!latency.error} />
                  </div>
                ))}
              </section>
              {landingIds(current).map((landingId) => (
                <PathMTU
                  key={`mtu/server/${current.id}/${landingId}`}
                  routeId={current.id}
                  mode="server"
                  landingId={landingId}
                  landingName={nodeName(landingId)}
                  landingRegionCode={regions?.get(landingId)}
                  disabled={disabled}
                />
              ))}
              <div ref={speedSectionRef}>
                {landingIds(current).map((landingId) => (
                  <LinkSpeed
                    key={`${current.id}/${landingId}`}
                    entryId={current.entryId}
                    entryName={nodeName(current.entryId)}
                    entryRegionCode={regions?.get(current.entryId)}
                    landingId={landingId}
                    landingName={nodeName(landingId)}
                    landingRegionCode={regions?.get(landingId)}
                    reason={reason(current, landingId)}
                    disabled={disabled}
                    control={speed}
                  />
                ))}
              </div>
            </>
          )}

          <section className="gl-route-impact-actions" aria-label="线路操作与影响范围">
            <Button
              className="gl-wide"
              variant="outline"
              disabled={disabled || !inventory.accounts.some((a) => a.account.id === current.accountId)}
              onClick={() => toggleUDP(current)}
            >
              {current.udp ? "停用 UDP" : "启用 UDP"}
            </Button>
            <Button
              className="gl-wide"
              variant="outline"
              disabled={disabled || !inventory.accounts.some((a) => a.account.id === current.accountId)}
              onClick={() => toggleHideNative(current)}
            >
              {current.hideNative ? "显示单跳 VLESS" : "隐藏单跳 VLESS"}
            </Button>
            <p className="gl-route-action-impact">
              {current.hideNative
                ? hiddenBySibling(current)
                  ? `仅取消当前线路对账户「${accountName(current.accountId)}」在入口「${nodeName(current.entryId)}」的隐藏标记；同账户在此入口仍有其他启用中的转发线路设置了隐藏，需全部关闭后单跳 VLESS 节点才会恢复显示。不影响其他账户或其他入口。`
                  : `仅恢复账户「${accountName(current.accountId)}」订阅中入口「${nodeName(current.entryId)}」的单跳 VLESS 节点，不影响转发线路、其他账户或其他入口；修改后需刷新客户端订阅。`
                : current.enabled
                  ? `仅影响账户「${accountName(current.accountId)}」订阅中入口「${nodeName(current.entryId)}」的单跳 VLESS 节点（改为隐藏），不影响转发线路、其他账户或其他入口；修改后需刷新客户端订阅。`
                  : `仅记录在账户「${accountName(current.accountId)}」的这条线路上；当前线路未启用，重新启用后才会在订阅中隐藏入口「${nodeName(current.entryId)}」的单跳 VLESS 节点。`}
            </p>
            <Button
              className="gl-wide"
              variant="outline"
              disabled={disabled || !inventory.accounts.some((a) => a.account.id === current.accountId)}
              onClick={() => toggle(current)}
            >
              {current.enabled ? (listState(current).enabled ? "停用线路" : "关闭线路开关") : "启用线路"}
            </Button>
            <p className="gl-route-action-impact">
              {current.enabled
                ? `仅停用账户「${accountName(current.accountId)}」的这条转发线路（${nodeName(current.entryId)} → ${groupedName(current, current.egressId)}${current.ipv4EgressId ? ` + IPv4 ${groupedName(current, current.ipv4EgressId)}` : ""}），并将其移出该账户的新订阅（客户端需刷新订阅），不影响其他账户、其他线路或节点本身。${current.hideNative && !hiddenBySibling(current) ? `同时因本线路停用，入口「${nodeName(current.entryId)}」的单跳 VLESS 节点将恢复出现在该账户订阅中。` : ""}`
                : `重新启用账户「${accountName(current.accountId)}」的这条转发线路。启用后请同步可发布清单，并在客户端刷新订阅后试连。${current.hideNative ? `此线路还配置了隐藏该账户在入口「${nodeName(current.entryId)}」的单跳 VLESS 节点。` : ""}`}
            </p>
            {deleteKey === selected ? (
              <div className="gl-route-delete-confirm" role="group" aria-label="确认删除线路">
                <p>
                  删除后线路将从列表和新订阅中移除，历史流量保留。{current.ipv4EgressId ? "这条线路的两个落地会一并删除。" : ""}
                </p>
                <div>
                  <Button variant="outline" disabled={disabled} onClick={() => setDeleteKey("")}>
                    取消
                  </Button>
                  <Button variant="destructive" disabled={disabled || current.enabled} onClick={() => void remove(current)}>
                    确认删除
                  </Button>
                </div>
              </div>
            ) : (
              <Button className="gl-wide gl-route-delete-button" variant="ghost" disabled={disabled || current.enabled} onClick={() => setDeleteKey(selected)}>
                删除线路
              </Button>
            )}
            {current.enabled ? <p className="gl-route-delete-hint">请先停用线路，待节点应用后再删除。</p> : null}
          </section>
        </aside>
      ) : null}
    </div>
  );
}
