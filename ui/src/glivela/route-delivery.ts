import { formatNodeWithFlag, isSuspensionActive } from "./control-format";
import type { Account, Inventory, Route } from "./control-types";

export type DeliveredRouteRef = {
  routeId: string;
  accountId: string;
  entryId: string;
  egressId: string;
  relayPoolId?: string;
  label?: string;
};

export type RecentRouteDelivery = {
  seq: number;
  source: "canvas" | "classic" | "quick-add";
  accountId: string;
  routes: DeliveredRouteRef[];
  partial?: boolean;
  totalPlannedCount?: number;
  refreshPending?: boolean;
  refreshError?: string;
};

export type SubscriptionOrderItem = {
  id: string;
  name: string;
  kind: string;
  protocol: string;
};

export type SubscriptionOrderView = {
  revision: string;
  inventory: string;
  available: boolean;
  items: SubscriptionOrderItem[];
};

export type SubscriptionOrderStatus = {
  accountId: string;
  phase: "idle" | "loading" | "loaded" | "error";
  view?: SubscriptionOrderView;
  error?: string;
  staleDueToDraft?: boolean;
  reload?: () => void;
};

export type RouteDeliveryStage = {
  kind: "missing" | "verified" | "waiting" | "blocked" | "disabled";
  label: string;
  tone: "good" | "warning" | "bad" | "muted";
  detail: string;
};

export type RouteSubscriptionPublishCheck = {
  routeRef: DeliveredRouteRef;
  matchedItem?: SubscriptionOrderItem;
  routeStage: RouteDeliveryStage;
  status: "published" | "waiting" | "unavailable" | "loading" | "error" | "unread" | "stale-draft";
  summary: string;
  tone: "good" | "warning" | "bad" | "muted";
};

export function routeSubscriptionItemId(routeId: string): string {
  return `route/${routeId}`;
}

export function findPublishedRouteItem(
  items: readonly SubscriptionOrderItem[] | undefined,
  routeId: string,
): SubscriptionOrderItem | undefined {
  if (!items || !routeId) return undefined;
  const want = routeSubscriptionItemId(routeId);
  return items.find((item) => item.id === want);
}

export function accountDisplayLabel(
  accounts: readonly Account[],
  accountId: string,
): string {
  const account = accounts.find((item) => item.account.id === accountId);
  if (!account) return accountId;
  const sameNameCount = accounts.filter(
    (item) => item.account.displayName === account.account.displayName,
  ).length;
  if (sameNameCount > 1) {
    return `${account.account.displayName}（${account.account.id}）`;
  }
  return account.account.displayName;
}

export function deliveredRouteDisplayLabel(
  ref: DeliveredRouteRef,
  names: Map<string, string>,
  regions?: Map<string, string>,
): string {
  if (ref.label) return ref.label;
  const entry = formatNodeWithFlag(names.get(ref.entryId) ?? ref.entryId, regions?.get(ref.entryId));
  const egress = formatNodeWithFlag(names.get(ref.egressId) ?? ref.egressId, regions?.get(ref.egressId));
  return `${entry} → ${egress}`;
}

export function evaluateRouteDeliveryStage(
  inventory: Inventory,
  routeRef: DeliveredRouteRef,
  now: number,
  refreshPending = false,
): RouteDeliveryStage {
  const route = inventory.routes.find((item) => item.id === routeRef.routeId);
  if (!route) {
    return {
      kind: "missing",
      label: refreshPending ? "已保存，列表暂未更新" : "暂未出现在当前本地清单",
      tone: "warning",
      detail: refreshPending
        ? "控制端已确认保存，但最新业务清单尚未读回；请点击「刷新状态」同步（不会重复写入）。"
        : "当前本地清单尚未包含该线路，可点击「刷新状态」读取最新控制端状态。",
    };
  }
  return evaluateLiveRouteStage(inventory, route, now);
}

export function evaluateLiveRouteStage(
  inventory: Inventory,
  route: Route,
  now: number,
): RouteDeliveryStage {
  if (!route.enabled || route.state === "disabled") {
    return {
      kind: "disabled",
      label: "线路已停用",
      tone: "muted",
      detail: "该线路开关当前关闭，不会进入账户订阅。",
    };
  }
  const account = inventory.accounts.find((item) => item.account.id === route.accountId);
  if (account && !account.account.plan.enabled) {
    return {
      kind: "blocked",
      label: "账户已停用",
      tone: "warning",
      detail: "配置已保存，但所属账户当前处于停用状态，暂不会进入订阅。",
    };
  }
  if (route.state === "policy-disabled") {
    return {
      kind: "blocked",
      label: "账户策略或额度受限",
      tone: "warning",
      detail: "配置已保存，但账户额度或到期策略限制了该线路，暂不会进入订阅。",
    };
  }
  const paused = (id: string) => isSuspensionActive(inventory.availability?.nodes[id], now);
  if (
    route.state === "temporarily-suspended" ||
    paused(route.entryId) ||
    paused(route.egressId) ||
    (route.ipv4EgressId ? paused(route.ipv4EgressId) : false) ||
    (route.relayId ? paused(route.relayId) : false)
  ) {
    return {
      kind: "blocked",
      label: "相关节点临时暂停",
      tone: "warning",
      detail: "配置已保存，但入口、中转或落地处于临时暂停状态，恢复验证前不会进入订阅。",
    };
  }
  if (route.relayPoolId) {
    const admitted = route.activeRelayIds ? route.activeRelayIds.length : route.activeRelays ?? 0;
    const pool = (inventory.relayPools ?? []).find((p) => p.id === route.relayPoolId);
    const entryReady = inventory.runtimes.some((node) => node.id === route.entryId && node.runtimeReady);
    if (admitted === 0) {
      const hasSyncingMember = Boolean(
        pool && pool.members.some((member) => !member.drained && !member.nodeSuspended && !member.runtimeReady),
      );
      if (pool && pool.members.length > 0 && (!entryReady || hasSyncingMember || route.state === "reconciling")) {
        return {
          kind: "waiting",
          label: "暂未出现可用候选（等待节点同步 / 待核验）",
          tone: "warning",
          detail: "期望配置已保存，入口或中转池成员仍在同步回执与核验中，当前暂未出现已准入候选；请等待节点应用后再核对。",
        };
      }
      return {
        kind: "blocked",
        label: "中转池暂无可用候选（已阻断）",
        tone: "bad",
        detail: "期望配置已保存，但所选中转池当前没有可用候选成员（按安全策略不会回退直连），暂不会进入订阅。",
      };
    }
    if (!entryReady || route.state !== "verified") {
      return {
        kind: "waiting",
        label: "还在等待节点同步 / 待核验",
        tone: "warning",
        detail: "期望配置已保存，正在等待入口节点上报应用回执并完成核验；未核验前不会进入订阅。",
      };
    }
    return {
      kind: "verified",
      label: "该线路已核验",
      tone: "good",
      detail: "控制端已核验该三跳代理的配置；请前往该账户订阅确认已出现，再由客户端导入实测连接。",
    };
  }

  const entryReady = inventory.runtimes.some((node) => node.id === route.entryId && node.runtimeReady);
  const egressReady = inventory.runtimes.some((node) => node.id === route.egressId && node.runtimeReady);
  const relayReady = !route.relayId || inventory.runtimes.some((node) => node.id === route.relayId && node.runtimeReady);
  if (!entryReady || !egressReady || !relayReady || route.state !== "verified") {
    return {
      kind: "waiting",
      label: "还在等待节点同步 / 待核验",
      tone: "warning",
      detail: "配置已保存，正在等待相关节点同步配置并完成核验；核验通过前暂不会进入订阅。",
    };
  }
  return {
    kind: "verified",
    label: "该线路已核验",
    tone: "good",
    detail: "控制端已核验该线路配置；请前往该账户订阅确认可发布节点，并在客户端导入实测连接。",
  };
}

export function evaluateTrackedRoutesInSubscription(params: {
  inventory: Inventory;
  accountId: string;
  trackedRoutes: readonly DeliveredRouteRef[];
  orderStatus?: SubscriptionOrderStatus;
  now: number;
  refreshPending?: boolean;
}): RouteSubscriptionPublishCheck[] {
  const { inventory, accountId, trackedRoutes, orderStatus, now, refreshPending } = params;
  const scoped = trackedRoutes.filter((ref) => ref.accountId === accountId);
  return scoped.map((routeRef): RouteSubscriptionPublishCheck => {
    const routeStage = evaluateRouteDeliveryStage(inventory, routeRef, now, refreshPending);
    if (!orderStatus || orderStatus.accountId !== accountId || orderStatus.phase === "idle") {
      return {
        routeRef,
        routeStage,
        status: "unread",
        summary: "尚未读取本账户可发布订阅清单，暂不能确认该线路是否已进入订阅。",
        tone: "muted",
      };
    }
    if (orderStatus.phase === "loading") {
      return {
        routeRef,
        routeStage,
        status: "loading",
        summary: "正在读取本账户当前可发布订阅清单…",
        tone: "muted",
      };
    }
    if (orderStatus.phase === "error") {
      return {
        routeRef,
        routeStage,
        status: "error",
        summary: `订阅清单读取失败（${orderStatus.error ?? "请稍后重试"}），尚未确认该线路是否已进入订阅。`,
        tone: "warning",
      };
    }
    const matched = findPublishedRouteItem(orderStatus.view?.items, routeRef.routeId);
    if (orderStatus.staleDueToDraft) {
      return {
        routeRef,
        matchedItem: matched,
        routeStage,
        status: "stale-draft",
        summary: matched
          ? `当前保留你的排序草稿（上次读取曾包含：${matched.name}），但配置已变化，不能确认当前仍可发布；请先保存顺序或重新读取后再分发。`
          : "当前保留你的排序草稿，尚未重新读取最新订阅清单；保存顺序或重新读取后可核对该线路是否已进入订阅。",
        tone: "warning",
      };
    }
    if (matched) {
      return {
        routeRef,
        matchedItem: matched,
        routeStage,
        status: "published",
        summary: `已进入本账户可发布订阅（订阅内名称：${matched.name}）。`,
        tone: "good",
      };
    }
    if (routeStage.kind === "blocked" || routeStage.kind === "disabled") {
      return {
        routeRef,
        routeStage,
        status: "unavailable",
        summary: `尚未进入本账户订阅（${routeStage.label}：${routeStage.detail}）。`,
        tone: routeStage.tone,
      };
    }
    return {
      routeRef,
      routeStage,
      status: "waiting",
      summary:
        routeStage.kind === "missing"
          ? "尚未进入本账户订阅，且本地线路清单待刷新；请先刷新状态并等待节点核验。"
          : routeStage.kind === "verified"
            ? "该线路配置已核验，但暂未出现在本次读取的订阅清单中（可能受入口端点或订阅发布门禁限制）；请稍后重新读取确认。"
            : `尚未进入本账户订阅（${routeStage.label}）；暂不建议分发链接，待节点核验通过后重新读取确认。`,
      tone: "warning",
    };
  });
}
