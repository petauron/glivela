import { amount, formatNodeWithFlag, isSuspensionActive, used } from "./control-format";
import type { Account, Inventory, RelayPoolView, Route } from "./control-types";

export type RouteAttention = {
  reason: string;
  landingId?: string;
  backupAvailable?: true;
};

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
  landingId?: string;
};

export type RouteSubscriptionPublishCheck = {
  routeRef: DeliveredRouteRef;
  matchedItem?: SubscriptionOrderItem;
  routeStage: RouteDeliveryStage;
  status: "published" | "not-listed" | "loading" | "error" | "unread" | "stale-draft";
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
  const baseName = account.account.displayName.trim();
  const sameNameCount = accounts.filter(
    (item) => item.account.displayName.trim() === baseName,
  ).length;
  if (!baseName) {
    return account.account.id;
  }
  if (sameNameCount > 1) {
    return `${account.account.displayName}（${account.account.id}）`;
  }
  return account.account.displayName;
}

export function accountOptionLabel(
  accounts: readonly Account[],
  account: Account,
): string {
  const label = accountDisplayLabel(accounts, account.account.id);
  return account.account.plan.enabled ? label : `${label} · 已停用`;
}

export function deliveredRouteDisplayLabel(
  ref: DeliveredRouteRef,
  names: Map<string, string>,
  regions?: Map<string, string>,
): string {
  if (ref.entryId && ref.egressId) {
    const entry = formatNodeWithFlag(names.get(ref.entryId) ?? ref.entryId, regions?.get(ref.entryId));
    const egress = formatNodeWithFlag(names.get(ref.egressId) ?? ref.egressId, regions?.get(ref.egressId));
    return `${entry} → ${egress}`;
  }
  if (ref.label) return ref.label;
  return ref.routeId;
}

export function evaluateRouteDeliveryStage(
  inventory: Inventory,
  routeRef: DeliveredRouteRef,
  now: number,
  refreshPending = false,
): RouteDeliveryStage {
  const route = inventory.routes.find((item) => item.id === routeRef.routeId && item.accountId === routeRef.accountId);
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

export function pooledRouteAwaitingAdmission(
  route: Route,
  pool?: RelayPoolView,
): boolean {
  // A missing runtime receipt can also mean the node is offline.
  return route.state === "reconciling" &&
    (pool?.members.some((member) => !member.drained && !member.nodeSuspended) ?? false);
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
      detail: "该线路开关当前关闭。",
    };
  }
  const account = inventory.accounts.find((item) => item.account.id === route.accountId);
  if (account && !account.account.plan.enabled) {
    return {
      kind: "blocked",
      label: "账户已停用",
      tone: "warning",
      detail: "所属账户已停用。请核对账户开关。",
    };
  }
  if (route.state === "policy-disabled") {
    return {
      kind: "blocked",
      label: "账户策略或额度受限",
      tone: "warning",
      detail: "账户策略限制了该线路。请核对额度与到期时间。",
    };
  }
  const activeGroup = route.landingGroup?.active ? route.landingGroup : undefined;
  const paused = (id?: string) => Boolean(id && isSuspensionActive(inventory.availability?.nodes[id], now));
  const entryOrRelayPaused = paused(route.entryId) || paused(route.relayId);
  const primaryPaused = !activeGroup?.primaryGroupId && paused(route.egressId);
  const ipv4Paused = !activeGroup?.ipv4GroupId && paused(route.ipv4EgressId);
  if (route.state === "temporarily-suspended" || entryOrRelayPaused || primaryPaused || ipv4Paused) {
    return {
      kind: "blocked",
      label: "相关节点临时暂停",
      tone: "warning",
      detail: "入口、中转或落地处于临时暂停状态。请核对节点的停用与恢复状态。",
      landingId: ipv4Paused && !primaryPaused && !entryOrRelayPaused ? route.ipv4EgressId : undefined,
    };
  }
  const entryReady = inventory.runtimes.some((node) => node.id === route.entryId && node.runtimeReady);
  if (activeGroup) {
    if (!activeGroup.applied) {
      return {
        kind: "waiting",
        label: "落地组待应用",
        tone: "warning",
        detail: "等待入口应用当前落地组配置。",
      };
    }
    if (!entryReady || route.state !== "verified" ||
        (activeGroup.primaryGroupId && !activeGroup.primaryReadyIds.length) ||
        (activeGroup.ipv4GroupId && !activeGroup.ipv4ReadyIds.length)) {
      return {
        kind: "waiting",
        label: "落地组待核验",
        tone: "warning",
        detail: "等待入口和所选落地组确认当前路径。",
      };
    }
    return {
      kind: "verified",
      label: "落地组路径已核验",
      tone: "good",
      detail: "控制端已核验当前落地组路径。",
    };
  }
  if (route.relayPoolId) {
    const admitted = route.activeRelayIds ? route.activeRelayIds.length : route.activeRelays ?? 0;
    const pool = (inventory.relayPools ?? []).find((p) => p.id === route.relayPoolId);
    if (admitted === 0) {
      if (pooledRouteAwaitingAdmission(route, pool)) {
        return {
          kind: "waiting",
          label: "暂未出现可用候选（等待节点同步 / 待核验）",
          tone: "warning",
          detail: "当前没有已准入的中转候选，等待节点同步期间不会回退直连。",
        };
      }
      return {
        kind: "blocked",
        label: "中转池暂无可用候选（已阻断）",
        tone: "bad",
        detail: "当前没有已准入的中转候选，线路转发已阻断，不会回退直连。请检查中转池成员及节点回执。",
      };
    }
    if (!entryReady || route.state !== "verified") {
      return {
        kind: "waiting",
        label: "还在等待节点同步 / 待核验",
        tone: "warning",
        detail: "正在等待入口节点上报应用回执并完成核验。",
      };
    }
    return {
      kind: "verified",
      label: "该线路已核验",
      tone: "good",
      detail: "控制端已核验该三跳代理的配置。",
    };
  }

  const egressReady = inventory.runtimes.some((node) => node.id === route.egressId && node.runtimeReady);
  const relayReady = !route.relayId || inventory.runtimes.some((node) => node.id === route.relayId && node.runtimeReady);
  if (!entryReady || !egressReady || !relayReady || route.state !== "verified") {
    return {
      kind: "waiting",
      label: "还在等待节点同步 / 待核验",
      tone: "warning",
      detail: "正在等待相关节点同步配置并完成核验。",
    };
  }
  return {
    kind: "verified",
    label: "该线路已核验",
    tone: "good",
    detail: "控制端已核验该线路配置。",
  };
}

export function summarizeDeliveryStages(stages: readonly RouteDeliveryStage[]): RouteDeliveryStage | null {
  if (!stages.length) return null;
  if (stages.length === 1) return stages[0];
  const labels = { missing: "待刷新", blocked: "阻断或受限", disabled: "已停用", waiting: "待核验", verified: "已核验" } as const;
  const counts = { missing: 0, blocked: 0, disabled: 0, waiting: 0, verified: 0 };
  for (const stage of stages) counts[stage.kind]++;
  const kinds = (Object.keys(labels) as RouteDeliveryStage["kind"][]).filter((kind) => counts[kind] > 0);
  const kind = kinds[0];
  const details = new Set(stages.filter((stage) => stage.kind === "blocked").map((stage) => stage.detail));
  if (counts.missing) details.add("刷新状态可读取最新线路配置。");
  details.add("各条线路是否已列入订阅，请查看账户订阅清单。");
  return {
    kind,
    label: kinds.map((key) => `${counts[key]} 条${labels[key]}`).join(" · "),
    tone: kind === "verified" ? "good" : "warning",
    detail: [...details].join(""),
  };
}

export function evaluateTrackedRoutesInSubscription(params: {
  inventory: Inventory;
  accountId: string;
  trackedRoutes: readonly DeliveredRouteRef[];
  orderStatus?: SubscriptionOrderStatus;
  now: number;
  refreshPending?: boolean;
  maskItemName?: (name: string) => string;
  sanitizeError?: (error?: string) => string;
}): RouteSubscriptionPublishCheck[] {
  const { inventory, accountId, trackedRoutes, orderStatus, now, refreshPending, maskItemName, sanitizeError } = params;
  const displayItemName = (name: string) => (maskItemName ? maskItemName(name) : name);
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
      const errorText = orderStatus.error
        ? (sanitizeError ? sanitizeError(orderStatus.error) : orderStatus.error)
        : "请稍后重试";
      return {
        routeRef,
        routeStage,
        status: "error",
        summary: `订阅清单读取失败（${errorText}），尚未确认该线路是否已进入订阅。`,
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
          ? `已保留排序草稿（上次读取曾包含：${displayItemName(matched.name)}）；清单尚未重新读取，不能确认当前仍可发布，请先保存顺序或重新读取清单。`
          : "已保留排序草稿；清单尚未重新读取，保存顺序或重新读取后可核对该线路是否已进入订阅。",
        tone: "warning",
      };
    }
    if (matched) {
      return {
        routeRef,
        matchedItem: matched,
        routeStage,
        status: "published",
        summary: `已列入订阅（本次清单名称：${displayItemName(matched.name)}）。`,
        tone: "good",
      };
    }
    return {
      routeRef,
      routeStage,
      status: "not-listed",
      summary: "本次读取的账户订阅清单未列出该线路。",
      tone: "warning",
    };
  });
}

export type EmptySubscriptionDiagnosis = {
  determined: boolean;
  items: Array<{ cause: string; nextStep: string; target?: "nodes" | "routes" | "account-plan" }>;
};

// Derive only verified, reliable causes for an empty publishable subscription from
// current inventory facts. When no observable field explains why items is empty,
// return determined: false rather than guessing.
export function diagnoseEmptySubscription(params: {
  inventory: Inventory;
  account: Account;
  now: number;
  names?: ReadonlyMap<string, string>;
}): EmptySubscriptionDiagnosis {
  const { inventory, account, now, names } = params;
  const nodeName = (id: string) => names?.get(id) ?? id;
  const items: EmptySubscriptionDiagnosis["items"] = [];
  const plan = account.account.plan;

  if (!plan.enabled) {
    items.push({
      cause: "该账户当前处于停用状态。",
      nextStep: "在下方账户配置中开启「启用账户」并保存，然后点击同步重新核对。",
      target: "account-plan",
    });
  }

  if (plan.expiryTime && plan.expiryTime !== "0") {
    const expiryMs = Number(plan.expiryTime);
    if (Number.isFinite(expiryMs) && expiryMs <= now) {
      items.push({
        cause: `该账户已超过到期时间（${new Date(expiryMs).toLocaleString()}）。`,
        nextStep: "在下方账户配置中延后到期时间或勾选「不限到期时间」并保存。",
        target: "account-plan",
      });
    }
  }

  try {
    const limit = BigInt(plan.totalBytes || "0");
    if (limit > 0n) {
      const consumed = BigInt(used(account));
      if (consumed >= limit) {
        items.push({
          cause: `该账户本周期用量已达上限（${amount(consumed.toString())} / ${amount(plan.totalBytes)}）。`,
          nextStep: "在下方提高总额度，或执行「重置当前周期用量」。",
          target: "account-plan",
        });
      }
    }
  } catch {
    // Ignore malformed numeric strings rather than crashing diagnostics.
  }

  const accountRoutes = inventory.routes.filter((r) => r.accountId === account.account.id);
  const enabledRoutes = accountRoutes.filter((r) => r.enabled);
  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  const paused = (id: string) => isSuspensionActive(inventory.availability?.nodes[id], now);
  const partialHints: EmptySubscriptionDiagnosis["items"] = [];

  if (Array.isArray(account.entryIds)) {
    if (account.entryIds.length === 0) {
      items.push({
        cause: "该账户当前未关联任何活跃（非退役）入口节点。",
        nextStep: "前往「节点」页确认活跃入口状态，或改用关联了活跃入口的账户。",
        target: "nodes",
      });
    } else {
      const pausedEntries = account.entryIds.filter((id) => paused(id));
      const notReadyEntries = account.entryIds.filter((id) => {
        if (paused(id)) return false;
        const rt = runtimesById.get(id);
        return !rt || !rt.runtimeReady;
      });
      if (pausedEntries.length === account.entryIds.length) {
        items.push({
          cause: `该账户已授权的全部入口（${pausedEntries.map(nodeName).join("、")}）目前均处于临时停用状态。`,
          nextStep: "在「节点」或「诊断」页恢复节点验证后再同步订阅清单。",
          target: "nodes",
        });
      } else if (pausedEntries.length > 0 || notReadyEntries.length > 0) {
        const parts: string[] = [];
        if (pausedEntries.length > 0) parts.push(`临时停用：${pausedEntries.map(nodeName).join("、")}`);
        if (notReadyEntries.length > 0) parts.push(`未就绪：${notReadyEntries.map(nodeName).join("、")}`);
        partialHints.push({
          cause: `入口状态待查（${parts.join("；")}），但单凭此项不足以说明整个订阅为何为空。`,
          nextStep: "可前往「节点」页核对这些入口，并检查端点配置。",
          target: "nodes",
        });
      }
    }
  }

  if (enabledRoutes.some((r) => r.hideNative)) {
    partialHints.push({
      cause: "有启用的转发线路设置了「隐藏单跳 VLESS」。",
      nextStep: "前往「线路」页核对所影响的入口，并检查转发线路是否出现在可发布清单。",
      target: "routes",
    });
  }
  const blockedPooled = enabledRoutes.filter(
    (r) => r.relayPoolId && (r.activeRelayIds ? r.activeRelayIds.length : r.activeRelays ?? 0) === 0,
  );
  if (blockedPooled.length > 0) {
    partialHints.push({
      cause: `有 ${blockedPooled.length} 条池化转发线路暂无已准入的中转候选，不会回退直连。`,
      nextStep: "前往「线路」页检查中转池成员及入口状态。",
      target: "routes",
    });
  }
  const policyDisabledRoutes = enabledRoutes.filter((r) => r.state === "policy-disabled");
  if (policyDisabledRoutes.length > 0 && items.length === 0) {
    partialHints.push({
      cause: `部分线路状态待查（${policyDisabledRoutes.length} 条处于策略受限状态），但单凭此项不足以单独确认整个订阅为空。`,
      nextStep: "核对下方账户启用状态、额度与到期时间后重新同步。",
      target: "account-plan",
    });
  }

  if (items.length === 0) {
    return {
      determined: false,
      items: [
        {
          cause: "根据当前面板可读字段，无法直接判断整个订阅为何为空。",
          nextStep: "请核对控制端运行日志与入口端点配置，或稍后点击上方同步按钮重新读取。",
        },
        ...partialHints,
      ],
    };
  }
  return { determined: true, items: [...items, ...partialHints] };
}
