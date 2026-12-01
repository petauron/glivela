import { useMemo, useState } from "react";
import { ArrowRight, ChevronDown, ChevronUp, List, Network, Plus, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RouteLatency } from "./RouteLatency";
import { NodeLabel } from "./NodeLabel";
import { formatNodeWithFlag, groupRuntimesByPhysicalHost, summarizePhysicalHost } from "./control-format";
import type { Inventory, Route } from "./control-types";
import { accountDisplayLabel } from "./route-delivery";
import { usePrivacy } from "./PrivacyContext";
import {
  buildRouteOverview,
  buildTopologyModel,
  formatSampleAge,
  routeReadinessState,
  usesLandingGroup,
  type RouteOverviewConfiguredPool,
  type RouteOverviewConfiguredPoolMember,
  type RouteOverviewDirectGroup,
  type RouteOverviewLegacyGroup,
  type RouteOverviewPooledRouteItem,
  type TopologyLegacyEdge,
  type TopologySelection,
  type TopologyTwoHopEdge,
} from "./relay-pool-model";

type Tone = "good" | "warning" | "bad" | "muted";

function formatLatencyRange(minMs?: number, maxMs?: number): string {
  if (minMs === undefined || maxMs === undefined) return "";
  return minMs === maxMs ? `${minMs}ms` : `${minMs}–${maxMs}ms`;
}

function formatLatencyValue(ms: number): string {
  if (ms > 0 && ms < 0.1) return "<0.1ms";
  if (ms > 0 && ms < 0.95) return `${ms.toFixed(1)}ms`;
  return `${Math.round(ms)}ms`;
}

function directEdgeStatus(edge: TopologyTwoHopEdge): { text: string; tone: Tone; showSampleAge: boolean } {
  const readiness = routeReadinessState(edge.route, edge.suspended);
  if (readiness === "disabled") return { text: "已停用", tone: "muted", showSampleAge: false };
  if (readiness === "temporarily-suspended") return { text: "临时暂停", tone: "warning", showSampleAge: false };
  if (readiness === "policy-disabled") return { text: "策略停用（额度/计划受限）", tone: "warning", showSampleAge: false };
  if (readiness === "unverified") {
    if (edge.latencyState === "unavailable" || !edge.entryReady || !edge.landingReady) {
      return { text: "节点离线 / 未就绪", tone: "warning", showSampleAge: false };
    }
    return { text: "待核验", tone: "warning", showSampleAge: false };
  }
  if (usesLandingGroup(edge.route, edge.landingId)) {
    return { text: "落地组路径已核验", tone: "good", showSampleAge: false };
  }
  switch (edge.latencyState) {
    case "ready":
      return { text: formatLatencyValue(edge.latencyMs ?? 0), tone: "good", showSampleAge: true };
    case "slow":
      return { text: `${formatLatencyValue(edge.latencyMs ?? 0)}（偏慢）`, tone: "warning", showSampleAge: true };
    case "unreachable":
      return { text: "连接异常", tone: "bad", showSampleAge: true };
    case "stale":
      return {
        text:
          edge.latencyMs != null && Number.isFinite(edge.latencyMs)
            ? `上次 ${formatLatencyValue(edge.latencyMs)}（已过期）`
            : "测速已过期",
        tone: "warning",
        showSampleAge: true,
      };
    case "unavailable":
      return { text: "节点离线", tone: "muted", showSampleAge: false };
    default:
      return { text: "待测（尚无采样）", tone: "muted", showSampleAge: false };
  }
}

function directGroupHeadline(group: RouteOverviewDirectGroup): { text: string; tone: Tone } {
  const { overviewStatus: s, edges, minLatencyMs, maxLatencyMs } = group;
  const total = edges.length;
  const range = formatLatencyRange(minLatencyMs, maxLatencyMs);
  if (s.healthyCount === total) {
    if (s.slowCount > 0) {
      return {
        text: `运行正常（${s.slowCount} 条偏慢）${range ? ` · ${range}` : ""}`,
        tone: "warning",
      };
    }
    return {
      text: `全部正常${range ? ` · ${range}` : ""}`,
      tone: "good",
    };
  }
  const parts: string[] = [];
  if (s.healthyCount > 0) {
    parts.push(s.slowCount > 0 ? `正常 ${s.healthyCount}（含 ${s.slowCount} 慢）` : `正常 ${s.healthyCount}`);
  }
  if (s.verifiedLandingGroupCount > 0) parts.push(`落地组已核验 ${s.verifiedLandingGroupCount}`);
  if (s.unhealthyCount > 0) parts.push(`异常 ${s.unhealthyCount}`);
  if (s.policyDisabledCount > 0) parts.push(`策略停用 ${s.policyDisabledCount}`);
  if (s.suspendedCount > 0) parts.push(`暂停 ${s.suspendedCount}`);
  if (s.unverifiedCount > 0) parts.push(`待核验 ${s.unverifiedCount}`);
  const pendingSampleCount = s.staleCount + s.noSampleCount;
  if (pendingSampleCount > 0) parts.push(`待测/过期 ${pendingSampleCount}`);
  if (s.disabledCount > 0) parts.push(`线路已关闭 ${s.disabledCount}`);
  if (s.offlineCount > 0) parts.push(`节点未就绪或探活不可用 ${s.offlineCount}`);
  const tone: Tone =
    s.unhealthyCount > 0
      ? "bad"
      : s.policyDisabledCount > 0 ||
          s.suspendedCount > 0 ||
          s.unverifiedCount > 0 ||
          s.offlineCount > 0 ||
          s.slowCount > 0 ||
          s.staleCount > 0
        ? "warning"
        : s.healthyCount + s.verifiedLandingGroupCount === total
          ? "good"
          : "muted";
  return {
    text: `${parts.join(" · ")}${range ? ` · ${range}` : ""}`,
    tone,
  };
}

function pooledRouteStatus(item: RouteOverviewPooledRouteItem): { text: string; tone: Tone } {
  switch (item.state) {
    case "healthy":
      return { text: item.bestDelayMs !== undefined ? `${item.bestDelayMs}ms` : "测速正常", tone: "good" };
    case "unhealthy":
      return { text: "测速异常", tone: "bad" };
    case "stale":
      return { text: "测速已过期", tone: "warning" };
    case "blocked":
      return { text: "没有可用中转（已阻断）", tone: "bad" };
    case "policy-disabled":
      return { text: "策略停用（额度/计划受限）", tone: "warning" };
    case "temporarily-suspended":
      return { text: "临时暂停", tone: "warning" };
    case "unverified":
      return { text: "待节点确认", tone: "warning" };
    case "disabled":
      return { text: "已停用", tone: "muted" };
    default:
      return { text: "已启用 · 尚未测速", tone: "muted" };
  }
}

function memberCountText(pool: RouteOverviewConfiguredPool): string {
  if (pool.totalMemberCount === 0) return "0 个中转节点";
  if (pool.availableMemberCount === pool.totalMemberCount) {
    return `${pool.availableMemberCount} 个中转节点可用`;
  }
  return `${pool.availableMemberCount}/${pool.totalMemberCount} 个中转节点可用`;
}

function configuredPoolMemberBadge(
  item: RouteOverviewConfiguredPoolMember,
  hasSwitchedRoutes: boolean,
  maskText: (value?: string) => string,
): { text: string; tone: Tone } {
  switch (item.status) {
    case "drained":
      return {
        text: item.slot.member.drainReason
          ? `已暂停接新连接（${maskText(item.slot.member.drainReason)}）`
          : "已暂停接新连接",
        tone: "warning",
      };
    case "suspended":
      return { text: "节点临时暂停", tone: "warning" };
    case "not-ready":
      return { text: "节点离线或未就绪", tone: "bad" };
    default:
      if (hasSwitchedRoutes && !item.admittedByRoutes) {
        return { text: "在线 · 当前线路未选为候选", tone: "muted" };
      }
      return { text: hasSwitchedRoutes ? "可用 · 可供已接入线路选择" : "可用", tone: "good" };
  }
}

const MAX_COLLAPSED_DESTINATIONS = 3;

function formatBoundedDestinationList(
  items: ReadonlyArray<{ landingId?: string; name: string; count: number }>,
  regions?: Map<string, string>,
): string {
  if (items.length === 0) return "";
  const shown = items
    .slice(0, MAX_COLLAPSED_DESTINATIONS)
    .map((d) => `${formatNodeWithFlag(d.name, d.landingId ? regions?.get(d.landingId) : undefined)} ${d.count} 条`);
  if (items.length > MAX_COLLAPSED_DESTINATIONS) {
    return `${shown.join("、")} 等 ${items.length} 个出口`;
  }
  return shown.join("、");
}

function configuredPoolPathLine(pool: RouteOverviewConfiguredPool, regions?: Map<string, string>): string | null {
  if (pool.switchedRouteCount > 0 && pool.activeGroup) {
    const destText = formatBoundedDestinationList(pool.destinations, regions);
    const hasCandidates = pool.admittedRelayNames.length > 0;
    const prefix = hasCandidates ? "已接入路径" : "已绑定路径";
    const relayText = hasCandidates ? "本池可选中转" : "本池（暂无可用中转）";
    return `${prefix}：${pool.activeGroup.entryCount} 个入口 → ${relayText} → 去往 ${destText}`;
  }
  if (pool.pendingCutoverCount > 0) {
    const pendingEntryCount = new Set(pool.pendingCutoverEdges.map((edge) => edge.entryId)).size;
    const destText = formatBoundedDestinationList(
      pool.pendingDestinations.map((dest) => ({ landingId: dest.landingId, name: dest.name, count: dest.edges.length })),
      regions,
    );
    return `待切换线路（尚未接入此池）：${pendingEntryCount} 个入口 → 原固定中转 → ${destText}`;
  }
  return null;
}

function configuredPoolNextStep(pool: RouteOverviewConfiguredPool): string | null {
  const group = pool.activeGroup;
  const hasBlockedBoundRoutes = (group?.blockedRouteCount ?? 0) > 0;
  const allMembersDrainedOnly =
    pool.availableMemberCount === 0 &&
    pool.drainedMemberCount > 0 &&
    pool.suspendedMemberCount === 0 &&
    pool.offlineMemberCount === 0;

  // Priority 1a: Bound routes are actually blocked (no admitted relay candidate)
  if (hasBlockedBoundRoutes) {
    if (pool.totalMemberCount === 0) {
      return "在「高级管理」中为该池添加可用中转成员。";
    }
    if (allMembersDrainedOnly) {
      return "确认是否计划维护。维护结束后在「高级管理」恢复节点接入。";
    }
    return "先打开受阻线路，核对哪些中转成员未获准转发，以及已有的回执和探活证据。";
  }

  // Priority 1b: Waiting-cutover pool has no available members (original legacy routes are NOT blocked by this pool)
  if (pool.switchedRouteCount === 0 && pool.pendingCutoverCount > 0 && pool.statusKind === "unavailable") {
    if (allMembersDrainedOnly) {
      return "确认是否计划维护。恢复池内成员后再检查切换前提。";
    }
    return "在「高级管理」核对或恢复池内成员后再检查切换前提。";
  }

  // Priority 2: Probe-only failures (no blocked routes)
  if (group && group.unhealthyRouteCount > 0) {
    return "先核对测速异常的线路。如果实际连接受影响，检查入口和中转节点。";
  }

  // Priority 3: Pending cutover (0 switched, waiting for cutover, pool has available members)
  if (pool.statusKind === "pending-cutover") {
    return "核对待切换的入口和固定出口。";
  }

  // Priority 4: Bound routes disabled / paused / policy-disabled / unverified (no blocked/unhealthy)
  if (group) {
    if (group.disabledRouteCount === group.routes.length) {
      return "如需恢复使用，在「线路列表」中启用对应线路。";
    }
    if (
      group.policyDisabledRouteCount > 0 ||
      group.suspendedRouteCount > 0 ||
      group.unverifiedRouteCount > 0
    ) {
      return "核查受影响线路的账户策略或节点同步状态。";
    }
    // Normal active pool (healthy / stale / no-sample only): no redundant action hint
    return null;
  }

  // Priority 5: Unbound pool
  if (pool.statusKind === "unbound") {
    if (pool.availableMemberCount > 0) {
      return "新建线路时可选择此中转池。";
    }
    if (allMembersDrainedOnly) {
      return "确认是否计划维护。恢复接入后，新建线路时可选择此池。";
    }
    return "在「高级管理」补充或恢复可用中转成员后，即可用于新增线路。";
  }

  return null;
}

function configuredPoolFactReasons(pool: RouteOverviewConfiguredPool): string[] {
  const lines: string[] = [];
  if (pool.totalMemberCount === 0) {
    lines.push("这个池还没有添加中转节点。");
  } else if (pool.availableMemberCount === 0) {
    const parts: string[] = [];
    if (pool.drainedMemberCount > 0) parts.push(`${pool.drainedMemberCount} 个已暂停接新连接`);
    if (pool.suspendedMemberCount > 0) parts.push(`${pool.suspendedMemberCount} 个临时暂停`);
    if (pool.offlineMemberCount > 0) parts.push(`${pool.offlineMemberCount} 个离线或未就绪`);
    lines.push(`池内 ${pool.totalMemberCount} 个中转节点当前均不可用（${parts.join("、")}）。`);
  }

  const group = pool.activeGroup;
  if (group) {
    if (group.blockedRouteCount > 0) {
      lines.push(
        `${group.blockedRouteCount} 条线路没有可用中转（已阻断，不会改走直连）。`,
      );
    }
    if (group.unhealthyRouteCount > 0) {
      lines.push(`${group.unhealthyRouteCount} 条线路测速异常（仅代表探测未通过，需结合下方节点与线路状态核查）。`);
    }
    if (group.policyDisabledRouteCount > 0) {
      lines.push(`${group.policyDisabledRouteCount} 条线路因账户额度或策略受限处于停用状态。`);
    }
    if (group.suspendedRouteCount > 0) {
      lines.push(`${group.suspendedRouteCount} 条线路处于临时暂停状态。`);
    }
    if (group.unverifiedRouteCount > 0) {
      lines.push(`${group.unverifiedRouteCount} 条线路正在等待节点确认配置。`);
    }
    if (group.disabledRouteCount > 0) {
      lines.push(`${group.disabledRouteCount} 条已绑定线路处于停用状态。`);
    }
    if (group.staleRouteCount > 0) {
      lines.push(`${group.staleRouteCount} 条线路测速已过期（不代表故障）。`);
    }
    if (group.noSampleRouteCount > 0) {
      lines.push(`${group.noSampleRouteCount} 条线路尚未测速（不代表故障）。`);
    }
  } else if (pool.pendingCutoverCount > 0 && pool.availableMemberCount === 0) {
    lines.push(`另有 ${pool.pendingCutoverCount} 条待切换线路目前无法迁入此池。`);
  }

  return lines;
}

function configuredPoolSummary(pool: RouteOverviewConfiguredPool): {
  statusText: string;
  tone: Tone;
  countsText: string;
  actionLabel: string;
  showFactBox: boolean;
} {
  const memberPart = memberCountText(pool);

  if (pool.statusKind === "pending-cutover") {
    return {
      statusText: "等待线路切换",
      tone: "warning",
      countsText: `${memberPart} · 0 条线路已切换 · ${pool.pendingCutoverCount} 条待切换`,
      actionLabel: "查看待切换线路",
      showFactBox: false,
    };
  }

  if (pool.statusKind === "unbound") {
    return {
      statusText: "未绑定线路",
      tone: pool.availableMemberCount > 0 ? "muted" : "warning",
      countsText: `${memberPart} · 0 条线路已接入`,
      actionLabel: "查看成员",
      showFactBox: pool.availableMemberCount === 0,
    };
  }

  if (pool.statusKind === "unavailable") {
    const group = pool.activeGroup;
    const countParts: string[] = [memberPart];
    if (group && group.blockedRouteCount > 0) {
      countParts.push(`${group.blockedRouteCount} 条线路没有可用中转`);
      const inactiveCount =
        group.disabledRouteCount + group.policyDisabledRouteCount + group.suspendedRouteCount;
      if (inactiveCount > 0) countParts.push(`${inactiveCount} 条已停用/暂停`);
    } else if (pool.switchedRouteCount === 0 && pool.pendingCutoverCount > 0) {
      countParts.push(`0 条线路已切换 · ${pool.pendingCutoverCount} 条待切换`);
    } else {
      countParts.push(`${pool.switchedRouteCount} 条线路已绑定`);
    }
    if (pool.switchedRouteCount > 0 && pool.pendingCutoverCount > 0) {
      countParts.push(`${pool.pendingCutoverCount} 条待切换`);
    }
    return {
      statusText: "暂无可用中转",
      tone: "bad",
      countsText: countParts.join(" · "),
      actionLabel: "查看原因",
      showFactBox: true,
    };
  }

  // statusKind === "active": strictly ONE concise human-readable primary status badge
  const group = pool.activeGroup!;
  const total = group.routes.length;
  const range = formatLatencyRange(group.minLatencyMs, group.maxLatencyMs);
  const countParts: string[] = [memberPart];

  if (group.disabledRouteCount === total) {
    countParts.push(`${total} 条已绑定（已停用）`);
    if (pool.pendingCutoverCount > 0) countParts.push(`${pool.pendingCutoverCount} 条待切换`);
    return {
      statusText: "已绑定，线路已停用",
      tone: "muted",
      countsText: countParts.join(" · "),
      actionLabel: "查看线路",
      showFactBox: true,
    };
  }

  const inactiveCount =
    group.disabledRouteCount + group.policyDisabledRouteCount + group.suspendedRouteCount;
  if (inactiveCount === total) {
    countParts.push(`${total} 条已绑定（暂未启用）`);
    if (pool.pendingCutoverCount > 0) countParts.push(`${pool.pendingCutoverCount} 条待切换`);
    return {
      statusText: "已绑定，暂未启用",
      tone: "warning",
      countsText: countParts.join(" · "),
      actionLabel: "查看线路",
      showFactBox: true,
    };
  }

  countParts.push(`${total} 条线路已绑定`);
  if (pool.pendingCutoverCount > 0) countParts.push(`${pool.pendingCutoverCount} 条待切换`);

  const hasSevereIssue = group.blockedRouteCount > 0 || group.unhealthyRouteCount > 0;
  const hasAttention =
    hasSevereIssue ||
    group.policyDisabledRouteCount > 0 ||
    group.suspendedRouteCount > 0 ||
    group.unverifiedRouteCount > 0;

  if (hasAttention) {
    if (group.blockedRouteCount > 0) countParts.push(`${group.blockedRouteCount} 条阻断`);
    if (group.unverifiedRouteCount > 0) countParts.push(`${group.unverifiedRouteCount} 条待节点确认`);
    if (
      group.unhealthyRouteCount === total - inactiveCount &&
      group.blockedRouteCount === 0 &&
      inactiveCount === 0
    ) {
      return {
        statusText: "测速异常",
        tone: "bad",
        countsText: countParts.join(" · "),
        actionLabel: "查看原因",
        showFactBox: true,
      };
    }
    return {
      statusText: "有线路需要处理",
      tone: hasSevereIssue ? "bad" : "warning",
      countsText: countParts.join(" · "),
      actionLabel: hasSevereIssue ? "查看原因" : "查看线路",
      showFactBox: true,
    };
  }

  if (group.healthyRouteCount === total) {
    return {
      statusText: range ? `已接入 · 测速正常 ${range}` : "已接入 · 测速正常",
      tone: "good",
      countsText: countParts.join(" · "),
      actionLabel: "查看线路",
      showFactBox: false,
    };
  }

  if (group.staleRouteCount === total) {
    return {
      statusText: "已接入 · 测速已过期",
      tone: "warning",
      countsText: countParts.join(" · "),
      actionLabel: "查看线路",
      showFactBox: false,
    };
  }

  if (group.noSampleRouteCount === total) {
    return {
      statusText: "已接入 · 尚未测速",
      tone: "muted",
      countsText: countParts.join(" · "),
      actionLabel: "查看线路",
      showFactBox: false,
    };
  }

  return {
    statusText: group.staleRouteCount > 0 ? "已接入 · 部分测速已过期" : "已接入 · 部分尚未测速",
    tone: group.staleRouteCount > 0 ? "warning" : "muted",
    countsText: countParts.join(" · "),
    actionLabel: "查看线路",
    showFactBox: false,
  };
}

function legacyEdgeStatus(edge: TopologyLegacyEdge): { text: string; tone: Tone } {
  const readiness = routeReadinessState(edge.route, edge.suspended);
  if (readiness === "disabled") return { text: "已停用", tone: "muted" };
  if (readiness === "temporarily-suspended") return { text: "临时暂停", tone: "warning" };
  if (readiness === "policy-disabled") return { text: "策略停用（额度/计划受限）", tone: "warning" };
  if (!edge.entryReady || !edge.relayReady || !edge.landingReady) {
    return { text: "节点离线 / 未就绪", tone: "warning" };
  }
  if (readiness === "unverified") return { text: "待核验", tone: "warning" };
  return { text: "原中转已启用 · 无独立 RTT", tone: "muted" };
}

function legacyGroupHeadline(group: RouteOverviewLegacyGroup): { text: string; tone: Tone } {
  const parts: string[] = [];
  if (group.activeRunningCount > 0) {
    parts.push(
      group.activeRunningCount === group.edges.length
        ? "按原固定中转运行中（无独立 RTT 探测）"
        : `${group.activeRunningCount} 条原固定中转运行中`,
    );
  }
  if (group.policyDisabledCount > 0) parts.push(`策略停用 ${group.policyDisabledCount}`);
  if (group.suspendedCount > 0) parts.push(`暂停 ${group.suspendedCount}`);
  if (group.notReadyCount > 0) parts.push(`节点未就绪 ${group.notReadyCount}`);
  if (group.unverifiedCount > 0) parts.push(`待核验 ${group.unverifiedCount}`);
  if (group.disabledCount > 0) parts.push(`已停用 ${group.disabledCount}`);
  const tone: Tone =
    group.policyDisabledCount > 0 ||
    group.suspendedCount > 0 ||
    group.unverifiedCount > 0 ||
    group.notReadyCount > 0 ||
    group.pendingCount > 0
      ? "warning"
      : "muted";
  return { text: parts.join(" · ") || "暂无启用线路", tone };
}

export function RouteOverview({
  inventory: rawInventory,
  names: rawNames,
  regions,
  latencies,
  now,
  latencyFailed,
  canCreateRoute = true,
  onOpenList,
  onOpenTopology,
  onOpenManage,
  onOpenNodes,
  onOpenAccountSubscription,
  onCreateRoute,
  onCreateTwoHop,
  onCreateAccount,
  onOpenRouteDetail,
  singleHopEntryCount = 0,
}: {
  inventory: Inventory;
  names: Map<string, string>;
  regions?: Map<string, string>;
  latencies: Map<string, RouteLatency>;
  now: number;
  latencyFailed: boolean;
  canCreateRoute?: boolean;
  onOpenList?: () => void;
  onOpenTopology: (selection?: TopologySelection) => void;
  onOpenManage: (tab?: "pools" | "observatory" | "cutover") => void;
  onOpenNodes?: () => void;
  onOpenAccountSubscription?: (accountId: string) => void;
  onCreateRoute?: () => void;
  onCreateTwoHop?: () => void;
  onCreateAccount?: () => void;
  onOpenRouteDetail?: (route: Route, landingId?: string) => void;
  singleHopEntryCount?: number;
}) {
  const privacy = usePrivacy();
  const inventory = useMemo(() => privacy.displayInventory(rawInventory), [privacy, rawInventory]);
  const names = useMemo(() => privacy.displayNames(rawNames), [privacy, rawNames]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [onlyAttention, setOnlyAttention] = useState(false);

  const nodeName = (id: string) => names.get(id) ?? id;
  const nodeLabelText = (id: string, fallbackName?: string) => formatNodeWithFlag(fallbackName ?? nodeName(id), regions?.get(id));
  const accountName = (id: string) => privacy.accountName(id, accountDisplayLabel(inventory.accounts, id));

  const model = useMemo(
    () =>
      buildTopologyModel({
        inventory,
        names,
        latencies,
        now,
        latencyFailed,
        filter: "all",
      }),
    [inventory, names, latencies, now, latencyFailed],
  );

  const overview = useMemo(
    () => buildRouteOverview(model, names, inventory),
    [model, names, inventory],
  );

  const duplicateTwoHopPairs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const edge of model.twoHopEdges) {
      const key = `${edge.entryId}::${edge.landingId}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([k]) => k));
  }, [model.twoHopEdges]);

  const twoHopQualifier = (edge: TopologyTwoHopEdge) => {
    const duplicate = duplicateTwoHopPairs.has(`${edge.entryId}::${edge.landingId}`);
    const parts: string[] = [];
    if (duplicate || inventory.accounts.length > 1) parts.push(accountName(edge.route.accountId));
    if (edge.route.name) parts.push(edge.route.name);
    if (edge.isIpv4Split) parts.push("IPv4 分流");
    if (duplicate) parts.push(`#${privacy.identifier(edge.route.id)}`);
    return parts.join(" · ");
  };

  const routeQualifier = (route: { accountId: string; name?: string }) => {
    const parts: string[] = [];
    if (inventory.accounts.length > 1) parts.push(accountName(route.accountId));
    if (route.name) parts.push(route.name);
    return parts.join(" · ");
  };

  // Every configured relay pool is rendered ONCE in the dedicated "已配置中转池" section above;
  // the lower route-groups grid shows direct and legacy route groups (never duplicating active pools
  // and never allowing the route filter to hide configured pools).
  const routeGroups = useMemo(
    () => overview.groups.filter((g): g is RouteOverviewDirectGroup | RouteOverviewLegacyGroup => g.kind !== "pooled"),
    [overview.groups],
  );
  const attentionRouteGroupCount = useMemo(
    () => routeGroups.filter((g) => g.needsAttention).length,
    [routeGroups],
  );
  const visibleRouteGroups = onlyAttention
    ? routeGroups.filter((g) => g.needsAttention)
    : routeGroups;

  const toggleCard = (id: string) => {
    setExpandedId((prev) => (prev === id ? null : id));
  };

  const countsByKind = useMemo(() => {
    const ids = { direct: new Set<string>(), pooled: new Set<string>(), legacy: new Set<string>() };
    for (const group of overview.groups) {
      if (group.kind === "pooled") {
        for (const item of group.routes) ids.pooled.add(item.route.id);
      } else {
        for (const edge of group.edges) ids[group.kind].add(edge.route.id);
      }
    }
    return { direct: ids.direct.size, pooled: ids.pooled.size, legacy: ids.legacy.size };
  }, [overview.groups]);
  const summaryParts: string[] = [
    overview.splitPathCount > 0
      ? `当前 ${overview.totalRouteCount} 条转发线路（含 ${overview.splitPathCount} 条跨出口 IPv4 分流路径）`
      : `当前 ${overview.totalRouteCount} 条转发线路`,
  ];
  summaryParts.push(`双跳 ${countsByKind.direct} 条`, `三跳（经池）${countsByKind.pooled} 条`);
  if (countsByKind.legacy > 0) summaryParts.push(`固定中转 ${countsByKind.legacy} 条`);

  const hostGroups = useMemo(() => groupRuntimesByPhysicalHost(inventory), [inventory]);
  const readyHostCount = useMemo(
    () =>
      hostGroups.filter((host) => summarizePhysicalHost(host.runtimes, inventory.availability, now).kind === "ready")
        .length,
    [hostGroups, inventory.availability, now],
  );
  const entryRuntimeCount = useMemo(
    () => inventory.runtimes.filter((rt) => rt.role === "entry").length,
    [inventory.runtimes],
  );
  const landingRuntimeCount = useMemo(
    () => inventory.runtimes.filter((rt) => rt.role === "landing").length,
    [inventory.runtimes],
  );
  const isFirstSetup = overview.totalRouteCount === 0 && overview.configuredPools.length === 0;
  const needsEntry = entryRuntimeCount === 0 ||
    (inventory.accounts.length === 0 && !inventory.endpoints.some((endpoint) => !endpoint.retired));
  const poolsBeforeRoutes = overview.configuredPools.length > 0;
  const firstAccountId = inventory.accounts.length === 1 ? inventory.accounts[0].account.id : undefined;
  const hasTwoHopPair = isFirstSetup && inventory.runtimes.some(
    (runtime) =>
      runtime.role === "entry" &&
      runtime.peers.length > 0 &&
      inventory.accounts.some((item) => !item.entryIds || item.entryIds.includes(runtime.id)),
  );

  const configuredPoolsSection = (
    <section className="gl-overview-pools-section" aria-label="已配置中转池">
      <header className="gl-overview-section-head">
        <h2>已配置中转池（{overview.configuredPools.length}）</h2>
      </header>

      {overview.configuredPools.length === 0 ? (
        <p className="gl-overview-pools-empty">
          暂未配置中转池；双跳代理（入口 → 出口）无需中转池，需要三跳代理分流时可在「高级管理」或新建线路画布中创建。
        </p>
      ) : (
        <div className="gl-overview-pools-grid">
          {overview.configuredPools.map((pool) => {
            const expanded = expandedId === pool.id;
            const summary = configuredPoolSummary(pool);
            const pathLine = configuredPoolPathLine(pool, regions);
            const nextStep = configuredPoolNextStep(pool);
            const factReasons = summary.showFactBox ? configuredPoolFactReasons(pool) : [];
            const rawPool = pool.poolNode.pool;
            const pendingRevEntries = rawPool.revocation?.pendingEntries ?? [];
            const pendingRevLandings = rawPool.revocation?.pendingLandings ?? [];
            const revocationPendingCount = pool.poolNode.revocationPending;

            return (
              <article
                key={pool.id}
                className="gl-overview-card gl-overview-pool-card"
                data-group-kind="pooled"
                data-pool-id={pool.poolId}
                data-pool-status={pool.statusKind}
                data-expanded={expanded || undefined}
              >
                <button
                  type="button"
                  className="gl-overview-card-trigger gl-overview-pool-trigger"
                  aria-expanded={expanded}
                  onClick={() => toggleCard(pool.id)}
                >
                  <div className="gl-overview-pool-head">
                    <h3>{pool.poolName}</h3>
                    <span className="gl-status" data-tone={summary.tone}>
                      {summary.statusText}
                    </span>
                  </div>

                  <p className="gl-overview-pool-counts">{summary.countsText}</p>

                  {pathLine ? <p className="gl-overview-pool-route-flow">{pathLine}</p> : null}

                  <div className="gl-overview-pool-footer">
                    <span className="gl-overview-pool-cta">
                      {expanded ? "收起详情" : summary.actionLabel}
                      {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
                    </span>
                  </div>
                </button>

                {expanded ? (
                  <div className="gl-overview-card-body">
                    {/* 1. Factual state summary + single highest-priority actionable next step */}
                    {factReasons.length > 0 ? (
                      <div
                        className="gl-overview-reason-box"
                        data-tone={summary.tone === "bad" ? "bad" : "warning"}
                        role="note"
                      >
                        <strong>当前状态说明：</strong>
                        <ul>
                          {factReasons.map((line) => (
                            <li key={line}>{line}</li>
                          ))}
                        </ul>
                        {nextStep ? <p className="gl-overview-next-step">{nextStep}</p> : null}
                      </div>
                    ) : nextStep ? (
                      <p className="gl-overview-next-step-box" role="note">
                        {nextStep}
                      </p>
                    ) : null}

                    {pool.activeGroup && pool.activeGroup.routes.length > 0 ? (
                      <div className="gl-overview-detail-block">
                        <h4>三跳代理（{pool.activeGroup.routes.length} 条）</h4>
                        <ul className="gl-overview-route-list" aria-label={`${pool.poolName} 已绑定线路明细`}>
                          {pool.activeGroup.routes.map((item) => {
                            const st = pooledRouteStatus(item);
                            const qualifier = routeQualifier(item.route);
                            const admittedRelayLabels = (() => {
                              const seen = new Set<string>();
                              const out: string[] = [];
                              for (const path of item.admittedPaths) {
                                if (seen.has(path.relayNodeId)) continue;
                                seen.add(path.relayNodeId);
                                out.push(nodeLabelText(path.relayNodeId));
                              }
                              return out.length > 0 ? out : item.admittedRelayNames;
                            })();
                            return (
                              <li key={item.route.id} className="gl-overview-route-row">
                                <div className="gl-overview-route-name">
                                  <strong><NodeLabel name={item.entryName} regionCode={regions?.get(item.entryId)} /></strong>
                                  <ArrowRight className="gl-overview-arrow" aria-hidden="true" />
                                  <span>
                                    {admittedRelayLabels.length > 0
                                      ? `候选：${admittedRelayLabels.join(" / ")}`
                                      : "无可用中转候选"}
                                  </span>
                                  <ArrowRight className="gl-overview-arrow" aria-hidden="true" />
                                  <span><NodeLabel name={item.landingName} regionCode={regions?.get(item.landingId)} /></span>
                                  {qualifier ? <small>{qualifier}</small> : null}
                                </div>
                                <div className="gl-overview-route-metric">
                                  <span className="gl-status" data-tone={st.tone}>
                                    {st.text}
                                  </span>
                                  {onOpenRouteDetail && (item.state === "blocked" || item.state === "unverified" || item.state === "unhealthy") ? (
                                    <Button
                                      type="button"
                                      variant="link"
                                      size="sm"
                                      aria-label={`查看 ${item.entryName} → ${item.landingName} 线路详情`}
                                      onClick={() => onOpenRouteDetail(item.route, item.landingId)}
                                    >
                                      查看线路详情
                                    </Button>
                                  ) : null}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ) : null}

                    {pool.pendingCutoverCount > 0 ? (
                      <div className="gl-overview-detail-block">
                        <h4>待切换线路（{pool.pendingCutoverCount} 条 · 尚未接入此池）</h4>
                        <p className="gl-context-copy">
                          这些线路还没接入这个池，每条线路的实际状态见下方。
                        </p>
                        <div className="gl-overview-legacy-buckets">
                          {pool.pendingDestinations.map((dest) => (
                            <div key={dest.landingId} className="gl-overview-legacy-bucket">
                              <h5>
                                去往 <NodeLabel name={dest.name} regionCode={regions?.get(dest.landingId)} />（{dest.edges.length} 条）
                              </h5>
                              <ul className="gl-overview-route-list">
                                {dest.edges.map((edge) => {
                                  const st = legacyEdgeStatus(edge);
                                  const qualifier = routeQualifier(edge.route);
                                  return (
                                    <li key={edge.id} className="gl-overview-route-row">
                                      <div className="gl-overview-route-name">
                                        <strong><NodeLabel name={nodeName(edge.entryId)} regionCode={regions?.get(edge.entryId)} /></strong>
                                        <ArrowRight className="gl-overview-arrow" aria-hidden="true" />
                                        <span>原中转 <NodeLabel name={nodeName(edge.relayNodeId)} regionCode={regions?.get(edge.relayNodeId)} /></span>
                                        <ArrowRight className="gl-overview-arrow" aria-hidden="true" />
                                        <span><NodeLabel name={dest.name} regionCode={regions?.get(dest.landingId)} /></span>
                                        <small>未接入此池</small>
                                        {qualifier ? <small>{qualifier}</small> : null}
                                      </div>
                                      <div className="gl-overview-route-metric">
                                        <span className="gl-status" data-tone={st.tone}>
                                          {st.text}
                                        </span>
                                      </div>
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {/* 2. Pool relay members summary (plain-language statuses) */}
                    <div className="gl-overview-detail-block">
                      <h4>
                        池内中转节点（{pool.availableMemberCount}/{pool.totalMemberCount} 个可用）
                      </h4>
                      {pool.members.length === 0 ? (
                        <p className="gl-context-copy">
                          尚未添加中转节点，可在「高级管理」中添加。
                        </p>
                      ) : (
                        <ul className="gl-overview-member-list" aria-label={`${pool.poolName} 中转节点成员`}>
                          {pool.members.map((item) => {
                            const badge = configuredPoolMemberBadge(item, pool.switchedRouteCount > 0, privacy.text);
                            return (
                              <li key={item.slot.nodeId} className="gl-overview-member-row">
                                <div className="gl-overview-route-name">
                                  <strong>
                                    #{item.slot.order} <NodeLabel name={item.slot.name} regionCode={regions?.get(item.slot.nodeId)} />
                                  </strong>
                                </div>
                                <span className="gl-status" data-tone={badge.tone}>
                                  {badge.text}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>

                    {/* 3. Folded technical details (strategy, revision, member IPs, revocation receipts, diagnostic hints) */}
                    <details className="gl-overview-tech-details">
                      <summary>配置与技术详情（策略、版本、地址与回执）</summary>
                      <div className="gl-overview-tech-body">
                        <p className="gl-context-copy">
                          池 ID：{privacy.identifier(pool.poolId)} · 版本 rev {rawPool.revision} · 策略期望候选数{" "}
                          {rawPool.strategy.expected} · 最大 RTT {rawPool.strategy.maxRttMs}ms · 容差{" "}
                          {rawPool.strategy.tolerance ?? 0}
                        </p>
                        {pool.activeGroup &&
                        pool.activeGroup.blockedRouteCount > 0 &&
                        pool.availableMemberCount > 0 ? (
                          <p className="gl-context-copy">
                            排查参考：在线中转节点未被当前线路准入时，常见原因包括节点与入口/出口同身份，或入口/出口地址族（IPv4/IPv6）不兼容。
                          </p>
                        ) : null}
                        {revocationPendingCount > 0 ? (
                          <p className="gl-context-copy">
                            旧配置待同步回执：仍有 {revocationPendingCount} 处未完成（入口{" "}
                            {pendingRevEntries.length} / 落地 {pendingRevLandings.length}）。
                          </p>
                        ) : (
                          <p className="gl-context-copy">节点配置回执：无待清理旧配置。</p>
                        )}
                        {pool.members.length > 0 ? (
                          <ul className="gl-overview-tech-ips">
                            {pool.members.map((item) => {
                              const m = item.slot.member;
                              const ingress = [m.ingressIpv4, m.ingressIpv6].filter(Boolean).map((v) => privacy.ip(v)).join(" / ") || "未填写";
                              const egress = [m.egressIpv4, m.egressIpv6].filter(Boolean).map((v) => privacy.ip(v)).join(" / ") || "未填写";
                              const rawFlags = [
                                m.drained ? "drained" : "",
                                m.nodeSuspended ? "suspended" : "",
                                !m.runtimeReady ? "not-ready" : "",
                              ]
                                .filter(Boolean)
                                .join(", ");
                              return (
                                <li key={item.slot.nodeId}>
                                  #{item.slot.order} {nodeLabelText(item.slot.nodeId, item.slot.name)}：入站 {ingress} · 出站 {egress}
                                  {rawFlags ? `（${rawFlags}）` : ""}
                                </li>
                              );
                            })}
                          </ul>
                        ) : null}
                      </div>
                    </details>

                    {/* 4. Secondary navigation actions (honest target labels, no new navigation) */}
                    <div className="gl-overview-card-actions">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => onOpenTopology(pool.topologySelection)}
                      >
                        <Network />
                        在拓扑图中查看
                      </Button>
                      {pool.activeGroup && pool.activeGroup.disabledRouteCount === pool.activeGroup.routes.length && onOpenList ? (
                        <Button type="button" variant="outline" onClick={onOpenList}>
                          <List />
                          查看线路列表
                        </Button>
                      ) : null}
                      {pool.pendingCutoverCount > 0 ? (
                        <Button type="button" variant="outline" onClick={() => onOpenManage("cutover")}>
                          <SlidersHorizontal />
                          查看切换准备
                        </Button>
                      ) : null}
                      <Button type="button" variant="outline" onClick={() => onOpenManage("pools")}>
                        <SlidersHorizontal />
                        管理中转池成员
                      </Button>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );

  return (
    <section className="gl-route-overview" aria-label="线路概览">
      {!isFirstSetup ? (
        <div className="gl-context-copy" role="note" aria-label="各类型代理数量">
          单跳（账户已授权）{singleHopEntryCount} 个入口 · {summaryParts.join(" · ")}
        </div>
      ) : null}
      {poolsBeforeRoutes ? configuredPoolsSection : null}

      {isFirstSetup ? (
        <section className="gl-overview-first-setup" aria-label="首次配置引导">
          <div className="gl-overview-first-head">
            <h2>首次线路配置状态</h2>
          </div>
          <dl className="gl-overview-first-stats">
            <div>
              <dt>已登记节点</dt>
              <dd>{hostGroups.length} 台（{readyHostCount} 台已应用 · 入口 {entryRuntimeCount} / 落地 {landingRuntimeCount}）</dd>
            </div>
            <div>
              <dt>已创建账户</dt>
              <dd>{inventory.accounts.length} 个</dd>
            </div>
            <div>
              <dt>转发线路</dt>
              <dd>0 条</dd>
            </div>
          </dl>
          <ol className="gl-overview-first-steps">
            <li>
              <strong>入口节点</strong>：
              {entryRuntimeCount > 0
                ? `入口 ${entryRuntimeCount} 台${landingRuntimeCount > 0 ? ` · 落地 ${landingRuntimeCount} 台` : "（如需固定出口，还需至少 1 台落地）"}。`
                : "尚未看到入口角色，请先在「节点」页核对。"}
            </li>
            <li>
              <strong>账户</strong>：
              {inventory.accounts.length > 0
                ? `已有 ${inventory.accounts.length} 个账户（勾选入口已授权单跳代理）。`
                : needsEntry
                  ? "当前没有可授权的入口。请先检查入口是否已登记且未退役。"
                  : "还没有账户，请先新增账户并选择单跳入口。"}
            </li>
            <li>
              <strong>单跳订阅</strong>：勾选入口创建账户后，即可在「账户与订阅」查看节点并导入客户端试连。需要固定出口时，再新增双跳代理。
            </li>
          </ol>
          <div className="gl-overview-card-actions">
            {needsEntry && onOpenNodes ? (
              <Button type="button" onClick={onOpenNodes}>
                前往节点页检查
              </Button>
            ) : inventory.accounts.length === 0 && onCreateAccount ? (
              <Button type="button" onClick={onCreateAccount}>
                前往账户与订阅
              </Button>
            ) : firstAccountId && onOpenAccountSubscription ? (
              <Button type="button" onClick={() => onOpenAccountSubscription(firstAccountId)}>
                查看订阅
              </Button>
            ) : null}
            {!needsEntry && inventory.accounts.length > 0 && onCreateRoute && !(hasTwoHopPair && onCreateTwoHop) ? (
              <Button type="button" variant={firstAccountId && onOpenAccountSubscription ? "outline" : "default"} disabled={!canCreateRoute} onClick={onCreateRoute}>
                <Plus />
                新增线路
              </Button>
            ) : null}
            {hasTwoHopPair && onCreateTwoHop ? (
              <Button type="button" variant={firstAccountId && onOpenAccountSubscription ? "outline" : "default"} disabled={!canCreateRoute} onClick={onCreateTwoHop}>
                <Plus />
                新增双跳线路
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Route overview header & direct/legacy route groups (route filter never hides configured pools above) */}
      {!isFirstSetup ? (
        <>
      <header className="gl-route-overview-head">
        <div>
          <h2>转发线路概览</h2>
          <p className="gl-context-copy">
            按出口或固定中转统计分组。组内有停用线路、待核验路径或缺失、过期的探活样本时，也会标为需留意。
          </p>
        </div>
        {attentionRouteGroupCount > 0 ? (
          <div className="gl-segment" role="group" aria-label="转发分组筛选（中转池单独显示）">
            <button
              type="button"
              aria-pressed={!onlyAttention}
              onClick={() => setOnlyAttention(false)}
            >
              全部分组（{routeGroups.length}）
            </button>
            <button
              type="button"
              aria-pressed={onlyAttention}
              onClick={() => setOnlyAttention(true)}
            >
              需留意的分组（{attentionRouteGroupCount}）
            </button>
          </div>
        ) : null}
      </header>

      {visibleRouteGroups.length === 0 ? (
        <div className="gl-empty">
          <h3>
            {onlyAttention
              ? "当前没有需要特别留意的双跳代理或固定中转"
              : inventory.accounts.length === 0 && overview.pooledGroupCount === 0
                ? "还没有账户，暂无法配置线路"
                : overview.pooledGroupCount > 0
                  ? "当前转发线路均已接入上方中转池"
                  : "还没有配置转发线路"}
          </h3>
          <p>
            {onlyAttention
              ? "双跳代理与固定中转分组均正常，可切回「全部分组」查看完整清单。"
              : inventory.accounts.length === 0 && overview.pooledGroupCount === 0
                ? "线路需要归属到账户后才能生成客户端订阅。请先前往「账户与订阅」创建账户，再回来点击「新增线路」。"
                : overview.pooledGroupCount > 0
                  ? "可在上方「已配置中转池」中展开对应中转池查看线路明细，或切到「线路列表」逐条管理。"
                  : "可通过「新增线路」创建转发线路，也可在「高级管理」中配置中转池。"}
          </p>
          <div className="gl-overview-empty-actions">
            {onlyAttention ? (
              <Button type="button" variant="outline" onClick={() => setOnlyAttention(false)}>
                查看全部分组
              </Button>
            ) : onOpenList || onCreateRoute || onCreateAccount ? (
              inventory.accounts.length === 0 && overview.pooledGroupCount === 0 ? (
                onCreateAccount ? (
                  <Button type="button" onClick={onCreateAccount}>
                    前往账户与订阅
                  </Button>
                ) : null
              ) : overview.pooledGroupCount === 0 ? (
                onCreateRoute ? (
                  <Button type="button" disabled={!canCreateRoute} onClick={onCreateRoute}>
                    <Plus />
                    新增线路
                  </Button>
                ) : null
              ) : onOpenList ? (
                <Button type="button" variant="outline" onClick={onOpenList}>
                  <List />
                  查看线路列表
                </Button>
              ) : null
            ) : (
              <>
                <Button type="button" variant="outline" onClick={() => onOpenTopology(null)}>
                  <Network />
                  打开拓扑图
                </Button>
                <Button type="button" variant="outline" onClick={() => onOpenManage("pools")}>
                  <SlidersHorizontal />
                  打开高级管理
                </Button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="gl-route-overview-grid">
          {visibleRouteGroups.map((group) => {
            const expanded = expandedId === group.id;

            if (group.kind === "direct") {
              const headline = directGroupHeadline(group);
              const allSplit = group.splitEdgeCount === group.edges.length;
              const hasSplit = group.splitEdgeCount > 0;
              const countText = allSplit
                ? `${group.edges.length} 条分流`
                : hasSplit
                  ? `${group.edges.length} 条路径`
                  : `${group.edges.length} 条`;
              const landingDisplay = nodeLabelText(group.landingId, group.landingName);
              const pathCopy = allSplit
                ? group.entryCount === 1
                  ? `${nodeLabelText(group.edges[0].entryId)} IPv4 分流至 ${landingDisplay}`
                  : `${group.entryCount} 个入口 IPv4 分流至 ${landingDisplay}`
                : group.entryCount === 1
                  ? `${nodeLabelText(group.edges[0].entryId)} 直达 ${landingDisplay}${hasSplit ? `（含 ${group.splitEdgeCount} 条 IPv4 分流）` : ""}`
                  : `${group.entryCount} 个入口直达 ${landingDisplay}${hasSplit ? `（含 ${group.splitEdgeCount} 条 IPv4 分流）` : ""}`;
              return (
                <article
                  key={group.id}
                  className="gl-overview-card"
                  data-group-kind="direct"
                  data-expanded={expanded || undefined}
                >
                  <button
                    type="button"
                    className="gl-overview-card-trigger"
                    aria-expanded={expanded}
                    onClick={() => toggleCard(group.id)}
                  >
                    <div className="gl-overview-card-top">
                      <div className="gl-overview-card-title-row">
                        <h3><NodeLabel name={group.landingName} regionCode={regions?.get(group.landingId)} /></h3>
                        <span className="gl-overview-kind-badge" data-kind="direct">
                          {allSplit ? "双跳代理 · IPv4 分流" : "双跳代理"}
                        </span>
                      </div>
                      <div className="gl-overview-card-count">
                        <strong>{countText}</strong>
                        {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
                      </div>
                    </div>

                    <p className="gl-overview-card-path">{pathCopy}</p>

                    <div className="gl-overview-card-footer">
                      <span className="gl-status" data-tone={headline.tone}>
                        {headline.text}
                      </span>
                      <span className="gl-overview-toggle-hint">
                        {expanded ? "收起明细" : "查看来源与延迟"}
                      </span>
                    </div>
                  </button>

                  {expanded ? (
                    <div className="gl-overview-card-body">
                      <ul className="gl-overview-route-list" aria-label={`${group.landingName} 双跳代理来源明细`}>
                        {group.edges.map((edge) => {
                          const st = directEdgeStatus(edge);
                          const qualifier = twoHopQualifier(edge);
                          return (
                            <li key={edge.id} className="gl-overview-route-row">
                              <div className="gl-overview-route-name">
                                <strong><NodeLabel name={nodeName(edge.entryId)} regionCode={regions?.get(edge.entryId)} /></strong>
                                <ArrowRight className="gl-overview-arrow" aria-hidden="true" />
                                <span><NodeLabel name={group.landingName} regionCode={regions?.get(group.landingId)} /></span>
                                {qualifier ? <small>{qualifier}</small> : null}
                              </div>
                              <div className="gl-overview-route-metric">
                                <span className="gl-status" data-tone={st.tone}>
                                  {st.text}
                                </span>
                                {st.showSampleAge && edge.checkedAt ? (
                                  <small title={`样本时间：${new Date(edge.checkedAt).toLocaleString()}`}>
                                    {formatSampleAge(edge.checkedAt, now)}
                                  </small>
                                ) : null}
                                {onOpenRouteDetail && st.tone !== "good" ? (
                                  <Button type="button" variant="link" size="sm" onClick={() => onOpenRouteDetail(edge.route, edge.landingId)}>
                                    查看线路详情
                                  </Button>
                                ) : null}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                      <div className="gl-overview-card-actions">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => onOpenTopology(group.topologySelection)}
                        >
                          <Network />
                          在拓扑图中查看
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            }

            // Legacy fixed single-relay 3-hop group
            const headline = legacyGroupHeadline(group);
            return (
              <article
                key={group.id}
                className="gl-overview-card"
                data-group-kind="legacy"
                data-expanded={expanded || undefined}
              >
                <button
                  type="button"
                  className="gl-overview-card-trigger"
                  aria-expanded={expanded}
                  onClick={() => toggleCard(group.id)}
                >
                  <div className="gl-overview-card-top">
                    <div className="gl-overview-card-title-row">
                      <h3>经 <NodeLabel name={group.relayName} regionCode={regions?.get(group.relayNodeId)} /> 中转</h3>
                      <span className="gl-overview-kind-badge" data-kind="legacy">
                        固定中转
                      </span>
                    </div>
                    <div className="gl-overview-card-count">
                      <strong>{group.edges.length} 条</strong>
                      {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
                    </div>
                  </div>

                  <p className="gl-overview-card-path">
                    {group.entryCount} 个入口经 <NodeLabel name={group.relayName} regionCode={regions?.get(group.relayNodeId)} /> 转发至以下固定出口：
                  </p>

                  <div className="gl-overview-dest-chips" aria-label="去往固定出口分布">
                    {group.destinations.map((dest) => (
                      <span key={dest.landingId} className="gl-overview-dest-chip">
                        <NodeLabel name={dest.name} regionCode={regions?.get(dest.landingId)} /> <strong>{dest.edges.length} 条</strong>
                      </span>
                    ))}
                  </div>

                  {group.pendingCount > 0 ? (
                    <p className="gl-overview-migration-note">
                      待迁移：
                      {group.pendingCount === group.edges.length
                        ? `全部 ${group.pendingCount} 条`
                        : `其中 ${group.pendingCount} 条`}
                      计划切换至
                      {group.pendingPoolNames.length > 0
                        ? `「${group.pendingPoolNames.join("、")}」`
                        : "新中转池"}
                      （尚未切换）
                    </p>
                  ) : null}

                  <div className="gl-overview-card-footer">
                    <span className="gl-status" data-tone={headline.tone}>
                      {headline.text}
                    </span>
                    <span className="gl-overview-toggle-hint">
                      {expanded ? "收起明细" : "查看各出口来源"}
                    </span>
                  </div>
                </button>

                {expanded ? (
                  <div className="gl-overview-card-body">
                    <p className="gl-context-copy">
                      说明：固定中转线路目前沿用单节点转发，不采集两跳直连或中转池探测 RTT，因此仅展示授权核验、运行方式与节点同步状态。
                    </p>
                    <div className="gl-overview-legacy-buckets">
                      {group.destinations.map((dest) => (
                        <div key={dest.landingId} className="gl-overview-legacy-bucket">
                          <h4>
                            去往 <NodeLabel name={dest.name} regionCode={regions?.get(dest.landingId)} />（{dest.edges.length} 条）
                          </h4>
                          <ul className="gl-overview-route-list">
                            {dest.edges.map((edge) => {
                              const st = legacyEdgeStatus(edge);
                              const qualifier = routeQualifier(edge.route);
                              return (
                                <li key={edge.id} className="gl-overview-route-row">
                                  <div className="gl-overview-route-name">
                                    <strong><NodeLabel name={nodeName(edge.entryId)} regionCode={regions?.get(edge.entryId)} /></strong>
                                    <ArrowRight className="gl-overview-arrow" aria-hidden="true" />
                                    <span>原中转 <NodeLabel name={group.relayName} regionCode={regions?.get(group.relayNodeId)} /></span>
                                    <ArrowRight className="gl-overview-arrow" aria-hidden="true" />
                                    <span><NodeLabel name={dest.name} regionCode={regions?.get(dest.landingId)} /></span>
                                    {qualifier ? <small>{qualifier}</small> : null}
                                  </div>
                                  <div className="gl-overview-route-metric">
                                    <span className="gl-status" data-tone={st.tone}>
                                      {st.text}
                                    </span>
                                    {onOpenRouteDetail && st.tone !== "good" ? (
                                      <Button type="button" variant="link" size="sm" onClick={() => onOpenRouteDetail(edge.route, edge.landingId)}>
                                        查看线路详情
                                      </Button>
                                    ) : null}
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ))}
                    </div>
                    <div className="gl-overview-card-actions">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => onOpenTopology(group.topologySelection)}
                      >
                        <Network />
                        在拓扑图中查看
                      </Button>
                      {group.pendingCount > 0 ? (
                        <Button type="button" variant="outline" onClick={() => onOpenManage("cutover")}>
                          <SlidersHorizontal />
                          前往高级管理切换
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
        </>
      ) : null}
      {!poolsBeforeRoutes ? configuredPoolsSection : null}
    </section>
  );
}
