import { useMemo, useState } from "react";
import { ArrowRight, ChevronDown, ChevronUp, List, Network, Plus, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RouteLatency } from "./RouteLatency";
import { NodeLabel } from "./NodeLabel";
import { formatNodeWithFlag } from "./control-format";
import type { Inventory } from "./control-types";
import { accountDisplayLabel } from "./route-delivery";
import {
  buildRouteOverview,
  buildTopologyModel,
  formatSampleAge,
  routeReadinessState,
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
      return { text: "节点离线 / 未就绪", tone: "muted", showSampleAge: false };
    }
    return { text: "待核验", tone: "warning", showSampleAge: false };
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
  if (s.unhealthyCount > 0) parts.push(`异常 ${s.unhealthyCount}`);
  if (s.policyDisabledCount > 0) parts.push(`策略停用 ${s.policyDisabledCount}`);
  if (s.suspendedCount > 0) parts.push(`暂停 ${s.suspendedCount}`);
  if (s.unverifiedCount > 0) parts.push(`待核验 ${s.unverifiedCount}`);
  const pendingSampleCount = s.staleCount + s.noSampleCount;
  if (pendingSampleCount > 0) parts.push(`待测/过期 ${pendingSampleCount}`);
  const inactiveCount = s.disabledCount + s.offlineCount;
  if (inactiveCount > 0) parts.push(`停用/离线 ${inactiveCount}`);
  const tone: Tone =
    s.unhealthyCount > 0
      ? "bad"
      : s.policyDisabledCount > 0 ||
          s.suspendedCount > 0 ||
          s.unverifiedCount > 0 ||
          s.slowCount > 0 ||
          s.staleCount > 0
        ? "warning"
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
): { text: string; tone: Tone } {
  switch (item.status) {
    case "drained":
      return {
        text: item.slot.member.drainReason
          ? `已暂停接新连接（${item.slot.member.drainReason}）`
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
      return "下一步：当前池尚未添加中转节点，请管理员在「高级管理」中为该池添加可用成员。";
    }
    if (allMembersDrainedOnly) {
      return "下一步：成员已暂停接新连接，请先确认是否处于计划维护；维护结束后由管理员在「高级管理」中恢复节点接入。";
    }
    return "下一步：先核对下方受阻断的线路与节点状态，再请管理员在「高级管理」中检查中转成员与对应线路配置。";
  }

  // Priority 1b: Waiting-cutover pool has no available members (original legacy routes are NOT blocked by this pool)
  if (pool.switchedRouteCount === 0 && pool.pendingCutoverCount > 0 && pool.statusKind === "unavailable") {
    if (allMembersDrainedOnly) {
      return "下一步：成员已暂停接新连接，先确认是否计划维护；请管理员核对或恢复池内成员后，再点击「查看切换准备」检查切换前提。";
    }
    return "下一步：请管理员先在「高级管理」中核对或恢复池内成员，再点击「查看切换准备」检查切换前提。";
  }

  // Priority 2: Probe-only failures (no blocked routes)
  if (group && group.unhealthyRouteCount > 0) {
    return "下一步：先查看下方哪些线路测速异常；如实际使用确受影响，再交由管理员检查对应入口与中转节点。";
  }

  // Priority 3: Pending cutover (0 switched, waiting for cutover, pool has available members)
  if (pool.statusKind === "pending-cutover") {
    return "下一步：先核对下方待切换的入口与固定出口是否正确；确认后再由管理员点击下方「查看切换准备」进入现有切换页检查前提（不会自动执行切换）。";
  }

  // Priority 4: Bound routes disabled / paused / policy-disabled / unverified (no blocked/unhealthy)
  if (group) {
    if (group.disabledRouteCount === group.routes.length) {
      return "下一步：当前绑定到该池的线路均已停用；如需启用，请管理员在「线路列表」中开启对应线路。";
    }
    if (
      group.policyDisabledRouteCount > 0 ||
      group.suspendedRouteCount > 0 ||
      group.unverifiedRouteCount > 0
    ) {
      return "下一步：先查看下方受影响线路的具体状态，按需请管理员核查对应账户策略或节点同步状态。";
    }
    // Normal active pool (healthy / stale / no-sample only): no redundant action hint
    return null;
  }

  // Priority 5: Unbound pool
  if (pool.statusKind === "unbound") {
    if (pool.availableMemberCount > 0) {
      return "下一步：点击上方「新增线路」时选择这个中转池。";
    }
    if (allMembersDrainedOnly) {
      return "下一步：成员已暂停接新连接，先确认是否计划维护；维护恢复后即可在「新增线路」时选择这个池。";
    }
    return "下一步：请管理员先在「高级管理」中确认或补充可用中转成员，之后即可在「新增线路」时选择这个池。";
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

  countParts.push(`${total} 条线路已接入`);
  if (pool.pendingCutoverCount > 0) countParts.push(`${pool.pendingCutoverCount} 条待切换`);

  const hasSevereIssue = group.blockedRouteCount > 0 || group.unhealthyRouteCount > 0;
  const hasAttention =
    hasSevereIssue ||
    group.policyDisabledRouteCount > 0 ||
    group.suspendedRouteCount > 0 ||
    group.unverifiedRouteCount > 0;

  if (hasAttention) {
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
  inventory,
  names,
  regions,
  latencies,
  now,
  latencyFailed,
  canCreateRoute = true,
  onOpenList,
  onOpenTopology,
  onOpenManage,
  onCreateRoute,
  onCreateAccount,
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
  onCreateRoute?: () => void;
  onCreateAccount?: () => void;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [onlyAttention, setOnlyAttention] = useState(false);

  const nodeName = (id: string) => names.get(id) ?? id;
  const nodeLabelText = (id: string, fallbackName?: string) => formatNodeWithFlag(fallbackName ?? nodeName(id), regions?.get(id));
  const accountName = (id: string) => accountDisplayLabel(inventory.accounts, id);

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
    if (duplicate) parts.push(`#${edge.route.id}`);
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

  const summaryParts: string[] = [
    overview.splitPathCount > 0
      ? `当前 ${overview.totalRouteCount} 条线路（含 ${overview.splitPathCount} 条跨出口 IPv4 分流路径）`
      : `当前 ${overview.totalRouteCount} 条线路`,
  ];
  if (overview.directGroupCount > 0) summaryParts.push(`${overview.directGroupCount} 组直连出口`);
  if (overview.pooledGroupCount > 0) summaryParts.push(`${overview.pooledGroupCount} 个已绑定中转池`);
  if (overview.legacyGroupCount > 0) summaryParts.push(`${overview.legacyGroupCount} 组固定中转`);

  return (
    <section className="gl-route-overview" aria-label="线路概览">
      {/* First-fold dedicated & compact Configured Relay Pools section (always visible, never hidden by route filter) */}
      <section className="gl-overview-pools-section" aria-label="已配置中转池">
        <header className="gl-overview-section-head">
          <h2>已配置中转池（{overview.configuredPools.length}）</h2>
        </header>

        {overview.configuredPools.length === 0 ? (
          <p className="gl-overview-pools-empty">
            暂未配置中转池，可在「高级管理」中新建。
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
                          <h4>已绑定线路（{pool.activeGroup.routes.length} 条）</h4>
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
                              const badge = configuredPoolMemberBadge(item, pool.switchedRouteCount > 0);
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
                            池 ID：{pool.poolId} · 版本 rev {rawPool.revision} · 策略期望候选数{" "}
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
                                const ingress = [m.ingressIpv4, m.ingressIpv6].filter(Boolean).join(" / ") || "未填写";
                                const egress = [m.egressIpv4, m.egressIpv6].filter(Boolean).join(" / ") || "未填写";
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
                          高级管理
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

      {/* Route overview header & direct/legacy route groups (route filter never hides configured pools above) */}
      <header className="gl-route-overview-head">
        <div>
          <h2>当前线路概览</h2>
          <p className="gl-context-copy">
            {summaryParts.join(" · ")}；点击任意分组查看来源入口与实测状态。
          </p>
        </div>
        {attentionRouteGroupCount > 0 ? (
          <div className="gl-segment" role="group" aria-label="线路概览筛选">
            <button
              type="button"
              aria-pressed={!onlyAttention}
              onClick={() => setOnlyAttention(false)}
            >
              全部（{routeGroups.length}）
            </button>
            <button
              type="button"
              aria-pressed={onlyAttention}
              onClick={() => setOnlyAttention(true)}
            >
              需留意（{attentionRouteGroupCount}）
            </button>
          </div>
        ) : null}
      </header>

      {visibleRouteGroups.length === 0 ? (
        <div className="gl-empty">
          <h3>
            {onlyAttention
              ? "当前没有需要特别留意的直连或固定中转分组"
              : inventory.accounts.length === 0 && overview.pooledGroupCount === 0
                ? "还没有账户，暂无法配置线路"
                : overview.pooledGroupCount > 0
                  ? "当前线路均已接入上方中转池"
                  : "还没有配置线路"}
          </h3>
          <p>
            {onlyAttention
              ? "直连与固定中转分组均正常，可切回「全部」查看完整清单。"
              : inventory.accounts.length === 0 && overview.pooledGroupCount === 0
                ? "线路需要归属到账户后才能生成客户端订阅。请先前往「账户与订阅」创建账户，再回来点击「新增线路」。"
                : overview.pooledGroupCount > 0
                  ? "可在上方「已配置中转池」中展开对应中转池查看线路明细，或切到「线路列表」逐条管理。"
                  : "点击「新增线路」即可创建第一条线路；也可切到「线路列表」「拓扑图」查看，或在「高级管理」中配置中转池。"}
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
                          {allSplit ? "IPv4 分流出口" : "直连出口"}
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
                      <ul className="gl-overview-route-list" aria-label={`${group.landingName} 直连来源明细`}>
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
    </section>
  );
}
