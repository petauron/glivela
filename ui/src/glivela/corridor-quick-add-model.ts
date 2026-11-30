import { describeNonOwnedState, isSuspensionActive } from "./control-format";
import { accountDisplayLabel } from "./route-delivery";
import type {
  Account,
  AccountChangeResult,
  Inventory,
  RelayPoolMemberView,
  RelayPoolView,
  Route,
  Runtime,
} from "./control-types";
import { buildDefaultRelayPoolMember, type RelayHostAddresses } from "./relay-pool-model";
import {
  activeEndpointSet,
  entryAuthorizedForAccount,
  evaluatePooledPreflightForEntries,
  isPlausibleIpLiteral,
  makeRouteId,
  type ExternalRevisionConflict,
  type IngressFamilyChoice,
  type PlannedRouteStatus,
  type RouteCanvasPreset,
  type SaveSessionState,
} from "./route-canvas-model";

export type QuickAddMode = "direct" | "existing-pool";

export type QuickAddRouteRow = {
  routeId: string;
  entryId: string;
  egressId: string;
  status: PlannedRouteStatus;
  error?: string;
  controlState?: string;
  pendingEntries?: string[];
  reconciledFromInventory?: boolean;
};

export type QuickAddAdvanced = {
  udp: boolean;
  hideNative: boolean;
  ingressFamily: IngressFamilyChoice;
};

export type CorridorQuickAddDraft = {
  corridorId: string;
  corridorKind: "direct" | "pool";
  relayMode: QuickAddMode;
  existingPoolId: string;
  accountId: string;
  availableExitIds: string[];
  selectedExitIds: string[];
  selectedEntryIds: string[];
  /** Present only when adding fixed exits to existing entries. */
  exitAddresses?: Record<string, string>;
  /** Frozen route rows once a save has begun; empty while still editing before any write. */
  lockedRows: QuickAddRouteRow[];
  advanced: QuickAddAdvanced;
};

export function buildPoolAddExitPreset(pool: RelayPoolView): RouteCanvasPreset {
  return {
    corridorKind: "pool",
    relayMode: "existing-pool",
    existingPoolId: pool.id,
    addPoolExit: true,
    contextTitle: `添加出口 · ${pool.name}`,
    contextNote: "选择固定出口，将它们接到该账户在池里的现有入口。",
  };
}

export function poolExitEntryIds(inventory: Inventory, poolId: string, account: Account): string[] {
  const { retiredIds } = activeEndpointSet(inventory);
  const ids = new Set<string>();
  for (const route of inventory.routes) {
    if (
      route.enabled &&
      route.accountId === account.account.id &&
      routeUsesPool(route, poolId) &&
      !retiredIds.has(route.entryId) &&
      entryAuthorizedForAccount(account, route.entryId)
    ) {
      ids.add(route.entryId);
    }
  }
  return [...ids];
}

export function poolExitAccounts(inventory: Inventory, poolId: string): Account[] {
  return inventory.accounts.filter((account) => poolExitEntryIds(inventory, poolId, account).length > 0);
}

function routeUsesPool(route: Route, poolId: string): boolean {
  return route.relayPoolId === poolId || route.pendingRelayPoolId === poolId;
}

export function defaultPoolExitAddress(
  inventory: Inventory,
  draft: CorridorQuickAddDraft,
  runtime: Runtime,
  hostAddresses?: RelayHostAddresses,
): string {
  const reported = buildDefaultRelayPoolMember(runtime, hostAddresses);
  const pool = inventory.relayPools?.find((item) => item.id === draft.existingPoolId);
  if (!reported || !pool) return "";
  const { retiredIds } = activeEndpointSet(inventory);
  const members = pool.members.filter((member) => !member.drained && !retiredIds.has(member.nodeId));
  const entryIds = draft.selectedEntryIds.filter((entryId) => !hasExistingCorridorRoute(
    inventory.routes, draft.accountId, entryId, draft.relayMode, pool.id, runtime.id, true,
  ));
  if (entryIds.length === 0) return "";
  return [reported.ingressIpv6, reported.ingressIpv4].find((address) =>
    address && evaluatePooledPreflightForEntries({
      inventory,
      entryIds,
      members,
      landing: runtime,
      landingAddress: address,
      ingressFamily: draft.advanced.ingressFamily,
    }).every((entry) => entry.compatibleCount > 0),
  ) ?? "";
}

export function isValidPoolExitAddress(raw: string): boolean {
  const address = raw.trim();
  if (!address || !isPlausibleIpLiteral(address)) return false;
  const host = address.includes(":") ? `[${address}]` : address;
  try {
    return new URL(`http://${host}/`).hostname === host;
  } catch {
    return false;
  }
}

export type QuickAddEntryCandidate = {
  id: string;
  name: string;
  eligible: boolean;
  selected: boolean;
  existingExitCount: number;
  selectedExitCount: number;
  newRouteCount: number;
  alreadyCoversAllSelectedExits: boolean;
  reasons: string[];
  notes: string[];
  runtime: Runtime;
};

export type CorridorQuickAddValidation = {
  valid: boolean;
  needsEntrySelection: boolean;
  blockingErrors: string[];
  runtimeNotices: string[];
  plannedCount: number;
  savedCount: number;
  pendingCount: number;
  skippedExistingCount: number;
};

function resolvePresetExitIds(
  preset: RouteCanvasPreset,
  inventory: Inventory,
  pool?: RelayPoolView,
): string[] {
  const { retiredIds } = activeEndpointSet(inventory);
  const raw =
    preset.corridorExitIds && preset.corridorExitIds.length > 0
      ? preset.corridorExitIds
      : preset.egressId
        ? [preset.egressId]
        : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of raw) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const rt = inventory.runtimes.find((item) => item.role === "landing" && item.id === id && !retiredIds.has(item.id));
    if (!rt) continue;
    if (pool && pool.members.some((m) => m.nodeId === id)) continue;
    out.push(id);
  }
  return out;
}

export function canUseCorridorQuickAdd(
  preset: RouteCanvasPreset | null | undefined,
  inventory: Inventory,
): boolean {
  if (!preset) return false;
  const { retiredIds } = activeEndpointSet(inventory);

  if (preset.corridorKind === "direct") {
    if (preset.relayMode !== "direct") return false;
    return resolvePresetExitIds(preset, inventory).length === 1;
  }

  if (preset.corridorKind === "pool") {
    if (preset.relayMode !== "existing-pool" || !preset.existingPoolId) return false;
    const pool = (inventory.relayPools ?? []).find((item) => item.id === preset.existingPoolId);
    if (!pool) return false;
    if (preset.addPoolExit) return true;
    const hasUsableMember = pool.members.some((m) => !m.drained && !retiredIds.has(m.nodeId));
    if (!hasUsableMember) return false;
    return resolvePresetExitIds(preset, inventory, pool).length > 0;
  }

  return false;
}

export function hasExistingCorridorRoute(
  routes: readonly Route[],
  accountId: string,
  entryId: string,
  relayMode: QuickAddMode,
  poolId: string,
  egressId: string,
  includePendingPool = false,
): boolean {
  if (!accountId || !entryId || !egressId) return false;
  if (relayMode === "direct") {
    return routes.some(
      (route) =>
        route.accountId === accountId &&
        route.entryId === entryId &&
        route.egressId === egressId &&
        !route.relayPoolId &&
        !route.relayId &&
        !route.pendingLegacyCutover,
    );
  }
  if (!poolId) return false;
  return routes.some(
    (route) =>
      route.accountId === accountId &&
      route.entryId === entryId &&
      route.egressId === egressId &&
      (route.relayPoolId === poolId || (includePendingPool && route.pendingRelayPoolId === poolId)),
  );
}

export function createInitialQuickAddDraft(
  inventory: Inventory,
  preset: RouteCanvasPreset,
): CorridorQuickAddDraft {
  const isPool = preset.corridorKind === "pool" && preset.relayMode === "existing-pool";
  const pool = isPool && preset.existingPoolId
    ? (inventory.relayPools ?? []).find((item) => item.id === preset.existingPoolId)
    : undefined;
  const addExitPool = preset.addPoolExit ? pool : undefined;
  const addingExit = Boolean(addExitPool);
  const availableExitIds = resolvePresetExitIds(
    addingExit ? {
      ...preset,
      corridorExitIds: inventory.runtimes
        .filter((runtime) => runtime.role === "landing" && runtime.certificateId)
        .map((runtime) => runtime.id),
    } : preset,
    inventory,
    pool,
  );
  const accounts = addExitPool ? poolExitAccounts(inventory, addExitPool.id) : inventory.accounts;
  const liveAccountIds = new Set(accounts.map((a) => a.account.id));
  const accountId =
    accounts.length === 1
      ? accounts[0].account.id
      : preset.corridorAccountId && liveAccountIds.has(preset.corridorAccountId)
        ? preset.corridorAccountId
        : "";

  const selectedAccount = accounts.find((account) => account.account.id === accountId);
  return {
    corridorId: preset.corridorId ?? "",
    corridorKind: isPool ? "pool" : "direct",
    relayMode: isPool ? "existing-pool" : "direct",
    existingPoolId: isPool ? (preset.existingPoolId ?? "") : "",
    accountId,
    availableExitIds,
    selectedExitIds: addingExit ? [] : [...availableExitIds],
    selectedEntryIds: addExitPool && selectedAccount ? poolExitEntryIds(inventory, addExitPool.id, selectedAccount) : [],
    exitAddresses: addingExit ? {} : undefined,
    lockedRows: [],
    advanced: {
      udp: false,
      hideNative: false,
      ingressFamily: "auto",
    },
  };
}

export function hasQuickAddSavedProgress(draft: CorridorQuickAddDraft): boolean {
  return draft.lockedRows.some((row) => row.status === "saved");
}

export function computeQuickAddPlannedPairs(
  inventory: Inventory,
  draft: CorridorQuickAddDraft,
): { pairs: Array<{ entryId: string; egressId: string }>; skippedExistingCount: number } {
  const entryIds = [...new Set(draft.selectedEntryIds)];
  const exitIds = [...new Set(draft.selectedExitIds)];
  const pairs: Array<{ entryId: string; egressId: string }> = [];
  let skippedExistingCount = 0;

  for (const entryId of entryIds) {
    for (const egressId of exitIds) {
      if (
        draft.accountId &&
        hasExistingCorridorRoute(
          inventory.routes,
          draft.accountId,
          entryId,
          draft.relayMode,
          draft.existingPoolId,
          egressId,
          draft.exitAddresses !== undefined,
        )
      ) {
        skippedExistingCount++;
      } else {
        pairs.push({ entryId, egressId });
      }
    }
  }
  return { pairs, skippedExistingCount };
}

export function evaluateQuickAddEntryCandidates(
  inventory: Inventory,
  names: Map<string, string>,
  draft: CorridorQuickAddDraft,
  now: number,
): QuickAddEntryCandidate[] {
  const nodeName = (id: string) => names.get(id) ?? id;
  const account = inventory.accounts.find((item) => item.account.id === draft.accountId);
  const selectedSet = new Set(draft.selectedEntryIds);
  const selectedExitIds = [...new Set(draft.selectedExitIds)];
  const { retiredIds, activeIds, hasEndpoints } = activeEndpointSet(inventory);
  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  const pool =
    draft.relayMode === "existing-pool"
      ? (inventory.relayPools ?? []).find((item) => item.id === draft.existingPoolId)
      : undefined;
  const nonRetiredMembers: RelayPoolMemberView[] = pool
    ? pool.members.filter((m) => !retiredIds.has(m.nodeId))
    : [];
  const hasUsableMembers = nonRetiredMembers.some((m) => !m.drained);

  const entries = inventory.runtimes.filter((rt) => rt.role === "entry");

  return entries
    .map((rt): QuickAddEntryCandidate => {
      const name = nodeName(rt.id);
      const selected = selectedSet.has(rt.id);
      const reasons: string[] = [];
      const notes: string[] = [];

      if (!draft.accountId || !account) {
        reasons.push("请先选择所属账户");
      } else if (!entryAuthorizedForAccount(account, rt.id)) {
        reasons.push("所选账户未授权此入口");
      }
      if (retiredIds.has(rt.id)) {
        reasons.push("该入口已退役");
      } else if (hasEndpoints && !activeIds.has(rt.id)) {
        reasons.push("该入口缺少有效端点登记");
      }
      if (draft.relayMode === "existing-pool") {
        if (!rt.relayPoolCapable) {
          reasons.push("不支持中转池");
        }
        if (!pool) {
          reasons.push("目标中转池已不存在");
        } else if (!hasUsableMembers) {
          reasons.push("当前中转池暂无可用成员");
        }
      }

      const missingExitIds = selectedExitIds.filter(
        (exitId) =>
          !draft.accountId ||
          !hasExistingCorridorRoute(
            inventory.routes,
            draft.accountId,
            rt.id,
            draft.relayMode,
            draft.existingPoolId,
            exitId,
          ),
      );
      const existingExitCount = selectedExitIds.length - missingExitIds.length;
      const newRouteCount = missingExitIds.length;
      const alreadyCoversAllSelectedExits = selectedExitIds.length > 0 && missingExitIds.length === 0;

      if (selectedExitIds.length === 0) {
        reasons.push("请先至少保留 1 个目标固定出口");
      } else if (alreadyCoversAllSelectedExits) {
        reasons.push(
          selectedExitIds.length > 1
            ? `已接入全部 ${selectedExitIds.length} 个所选出口`
            : "已在当前走廊中",
        );
      }

      if (reasons.length === 0 && missingExitIds.length > 0) {
        if (missingExitIds.includes(rt.id)) {
          reasons.push("与所选固定出口同节点");
        } else if (draft.relayMode === "direct") {
          const unauthorizedExits = missingExitIds.filter((exitId) => !rt.peers.includes(exitId));
          if (unauthorizedExits.length > 0) {
            reasons.push(`尚未授权使用落地「${unauthorizedExits.map(nodeName).join("、")}」`);
          }
        } else {
          const incompatibleExits: Array<{ exitId: string; reason: string }> = [];
          for (const exitId of missingExitIds) {
            const landing = runtimesById.get(exitId);
            const preflight = evaluatePooledPreflightForEntries({
              inventory,
              entryIds: [rt.id],
              members: nonRetiredMembers,
              landing,
              ingressFamily: draft.advanced.ingressFamily,
            })[0];
            if (preflight && preflight.compatibleCount === 0) {
              incompatibleExits.push({
                exitId,
                reason: preflight.excludedReasons[0] ?? "无兼容中转成员",
              });
            }
          }
          if (incompatibleExits.length > 0) {
            if (missingExitIds.length === 1) {
              reasons.push(incompatibleExits[0].reason);
            } else {
              const exitNames = incompatibleExits.map((item) => nodeName(item.exitId)).join("、");
              reasons.push(`到「${exitNames}」无兼容中转成员（${incompatibleExits[0].reason}）`);
            }
          }
        }
      }

      if (existingExitCount > 0 && newRouteCount > 0) {
        notes.push(`已接入 ${existingExitCount}/${selectedExitIds.length} 个出口 · 本次补齐 ${newRouteCount} 条`);
      }
      if (!rt.runtimeReady) {
        notes.push("节点当前未就绪（保存后待回执）");
      }
      if (isSuspensionActive(inventory.availability?.nodes[rt.id], now)) {
        notes.push("节点当前处于临时暂停状态");
      }

      return {
        id: rt.id,
        name,
        eligible: reasons.length === 0,
        selected,
        existingExitCount,
        selectedExitCount: selectedExitIds.length,
        newRouteCount,
        alreadyCoversAllSelectedExits,
        reasons,
        notes,
        runtime: rt,
      };
    })
    .sort(
      (a, b) =>
        Number(b.eligible) - Number(a.eligible) ||
        Number(b.alreadyCoversAllSelectedExits) - Number(a.alreadyCoversAllSelectedExits) ||
        a.name.localeCompare(b.name),
    );
}

export function validateCorridorQuickAddDraft(
  inventory: Inventory,
  names: Map<string, string>,
  draft: CorridorQuickAddDraft,
  now: number,
  busy = false,
): CorridorQuickAddValidation {
  const blockingSet = new Set<string>();
  const noticeSet = new Set<string>();
  const nodeName = (id: string) => names.get(id) ?? id;
  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  const { retiredIds, activeIds, hasEndpoints } = activeEndpointSet(inventory);

  if (inventory.state !== "owned") {
    blockingSet.add(describeNonOwnedState(inventory.state).shortReason);
  }
  if (busy) {
    blockingSet.add("控制端正在执行同步或保存操作，请等待当前操作完成。");
  }

  const account = inventory.accounts.find((item) => item.account.id === draft.accountId);
  const accountLabel = account ? accountDisplayLabel(inventory.accounts, account.account.id) : "";
  if (!draft.accountId || !account) {
    blockingSet.add("请选择新线路所属的账户。");
  } else if (!account.account.plan.enabled) {
    noticeSet.add(`账户「${accountLabel}」当前处于停用状态：控制端可保存线路，但策略生效前不会放行流量。`);
  }
  if (draft.exitAddresses && account) {
    const entryIds = new Set(poolExitEntryIds(inventory, draft.existingPoolId, account));
    if (entryIds.size === 0) {
      blockingSet.add("此账户在中转池里没有可复用的现有入口。");
    } else if (draft.selectedEntryIds.length !== entryIds.size || draft.selectedEntryIds.some((id) => !entryIds.has(id))) {
      blockingSet.add("此账户在池里的入口已变化，请重新打开「添加出口」核对。");
    }
  }

  const hasLockedRows = draft.lockedRows.length > 0;
  const savedCount = draft.lockedRows.filter((row) => row.status === "saved").length;
  const pendingLockedRows = draft.lockedRows.filter((row) => row.status !== "saved");

  let pairsToValidate: Array<{ entryId: string; egressId: string }>;
  let plannedCount: number;
  let pendingCount: number;
  let skippedExistingCount = 0;
  let needsEntrySelection = false;

  if (hasLockedRows) {
    pairsToValidate = pendingLockedRows.map((row) => ({ entryId: row.entryId, egressId: row.egressId }));
    plannedCount = draft.lockedRows.length;
    pendingCount = pendingLockedRows.length;
  } else {
    const selectedExitIds = [...new Set(draft.selectedExitIds)];
    const selectedEntryIds = [...new Set(draft.selectedEntryIds)];
    if (selectedExitIds.length === 0) {
      if (!draft.exitAddresses) blockingSet.add("请至少保留 1 个目标固定出口。");
    }
    if (selectedEntryIds.length === 0) {
      needsEntrySelection = true;
    }
    const computed = computeQuickAddPlannedPairs(inventory, draft);
    pairsToValidate = computed.pairs;
    plannedCount = computed.pairs.length;
    pendingCount = computed.pairs.length;
    skippedExistingCount = computed.skippedExistingCount;

    if (selectedEntryIds.length > 0 && selectedExitIds.length > 0 && computed.pairs.length === 0) {
      blockingSet.add("所选入口与目标出口的线路均已存在，无需重复添加。");
    }
  }

  // Validate relay pool (when pooled corridor)
  let nonRetiredMembers: RelayPoolMemberView[] = [];
  const pool = draft.relayMode === "existing-pool"
    ? inventory.relayPools?.find((item) => item.id === draft.existingPoolId)
    : undefined;
  if (draft.relayMode === "existing-pool") {
    if (!pool) {
      blockingSet.add("目标中转池已不存在，请返回线路页重新选择。");
    } else if (pool.members.length === 0) {
      blockingSet.add(`中转池「${pool.name}」暂无候选成员，当前无法承接新线路。`);
    } else {
      nonRetiredMembers = pool.members.filter((m) => !retiredIds.has(m.nodeId));
      const usableMembers = nonRetiredMembers.filter((m) => !m.drained);
      if (usableMembers.length === 0) {
        blockingSet.add(`中转池「${pool.name}」的所有成员均已排空或退役，当前无法承接新线路。`);
      } else {
        const onlineMembers = usableMembers.filter((m) => !m.nodeSuspended && m.runtimeReady);
        if (onlineMembers.length === 0) {
          noticeSet.add(`中转池「${pool.name}」配置符合条件，但当前 0/${pool.members.length} 个成员在线就绪，节点恢复前线路暂无法承载流量。`);
        }
      }
    }
  }

  // Validate unique entries and exits involved in pending pairs (plus selected exits even before entry pick)
  const entryIdsToCheck = new Set(pairsToValidate.map((pair) => pair.entryId));
  const exitIdsForBlocking = new Set(
    hasLockedRows || draft.exitAddresses
      ? pairsToValidate.map((pair) => pair.egressId)
      : [...new Set(draft.selectedExitIds)],
  );
  const exitIdsForNotices = new Set(pairsToValidate.map((pair) => pair.egressId));

  for (const entryId of entryIdsToCheck) {
    const rt = runtimesById.get(entryId);
    if (!rt || rt.role !== "entry") {
      blockingSet.add(`入口「${nodeName(entryId)}」已不在当前已登记入口清单中。`);
      continue;
    }
    if (retiredIds.has(entryId) || (hasEndpoints && !activeIds.has(entryId))) {
      blockingSet.add(`入口「${nodeName(entryId)}」已退役或缺少活跃端点登记。`);
    }
    if (account && !entryAuthorizedForAccount(account, entryId)) {
      blockingSet.add(`账户「${accountLabel}」未开通入口「${nodeName(entryId)}」的基础凭证。`);
    }
    if (draft.relayMode === "existing-pool" && !rt.relayPoolCapable) {
      blockingSet.add(`入口「${nodeName(entryId)}」尚未上报中转池能力，不可用于中转线路。`);
    }
    if (!rt.runtimeReady) {
      noticeSet.add(`入口「${nodeName(entryId)}」配置符合条件，但节点当前未上报就绪回执。`);
    }
    if (isSuspensionActive(inventory.availability?.nodes[entryId], now)) {
      noticeSet.add(`入口「${nodeName(entryId)}」当前处于临时暂停状态，恢复前不会实际生效。`);
    }
  }

  for (const exitId of exitIdsForBlocking) {
    const landing = runtimesById.get(exitId);
    if (!landing || landing.role !== "landing") {
      blockingSet.add(`固定出口「${nodeName(exitId)}」已不在当前落地清单中。`);
      continue;
    }
    if (retiredIds.has(exitId)) {
      blockingSet.add(`固定出口「${nodeName(exitId)}」已退役，请取消勾选。`);
    }
    if (draft.exitAddresses) {
      if (!isValidPoolExitAddress(draft.exitAddresses[exitId] ?? "")) {
        blockingSet.add(`请为固定出口「${nodeName(exitId)}」填写公网 IP 地址。`);
      }
      if (pool?.members.some((member) => member.nodeId === exitId)) {
        blockingSet.add(`固定出口「${nodeName(exitId)}」已成为此池的中转成员。`);
      }
      if (!landing.certificateId) {
        blockingSet.add(`固定出口「${nodeName(exitId)}」缺少有效的落地身份。`);
      }
    }
  }

  for (const exitId of exitIdsForNotices) {
    const landing = runtimesById.get(exitId);
    if (!landing || landing.role !== "landing" || retiredIds.has(exitId)) {
      continue;
    }
    if (!landing.runtimeReady) {
      noticeSet.add(`固定出口「${nodeName(exitId)}」配置符合条件，但节点当前未上报就绪回执。`);
    }
    if (isSuspensionActive(inventory.availability?.nodes[exitId], now)) {
      noticeSet.add(`固定出口「${nodeName(exitId)}」当前处于临时暂停状态，恢复前不会实际生效。`);
    }
    if (draft.relayMode === "existing-pool" && landing.occupiedPort24000?.length) {
      noticeSet.add(`固定出口「${nodeName(exitId)}」的端口 24000 存在单用户占用，保存后仍需完成 24000 切窗才会放通三跳流量。`);
    }
  }

  // Pair-level validation (same-node check, direct peer authorization, pooled preflight)
  const preflightMembers = draft.exitAddresses
    ? nonRetiredMembers.filter((member) => !member.drained)
    : nonRetiredMembers;
  for (const pair of pairsToValidate) {
    if (draft.exitAddresses && hasLockedRows && hasExistingCorridorRoute(
      inventory.routes, draft.accountId, pair.entryId, draft.relayMode, draft.existingPoolId, pair.egressId, true,
    )) {
      blockingSet.add(`「${nodeName(pair.entryId)} → ${nodeName(pair.egressId)}」已存在，请重新打开「添加出口」核对。`);
      continue;
    }
    const entry = runtimesById.get(pair.entryId);
    const landing = runtimesById.get(pair.egressId);
    if (pair.entryId === pair.egressId) {
      blockingSet.add(`入口「${nodeName(pair.entryId)}」与固定出口同节点，无法建立线路。`);
      continue;
    }
    if (!entry || entry.role !== "entry" || !landing || landing.role !== "landing") {
      continue;
    }
    if (draft.relayMode === "direct") {
      if (!entry.peers.includes(landing.id)) {
        blockingSet.add(`入口「${nodeName(entry.id)}」尚未获得固定落地「${nodeName(landing.id)}」的授权。`);
      }
    } else if (preflightMembers.length > 0) {
      const preflight = evaluatePooledPreflightForEntries({
        inventory,
        entryIds: [entry.id],
        members: preflightMembers,
        landing,
        landingAddress: draft.exitAddresses?.[landing.id],
        ingressFamily: draft.advanced.ingressFamily,
      })[0];
      if (preflight) {
        if (preflight.compatibleCount === 0) {
          const detail = preflight.excludedReasons.join("；") || "无可用结构兼容成员";
          blockingSet.add(
            `入口「${nodeName(entry.id)}」经当前中转池到「${nodeName(landing.id)}」预检无可用候选（${detail}）。`,
          );
        } else if (preflight.compatibleCount < preflight.totalMembers) {
          noticeSet.add(
            `入口「${nodeName(entry.id)}」到「${nodeName(landing.id)}」有 ${preflight.compatibleCount}/${preflight.totalMembers} 个中转成员符合预检（其余 ${preflight.totalMembers - preflight.compatibleCount} 个将被跳过：${preflight.excludedReasons.join("；")}）。`,
          );
        }
      }
    }
  }

  const blockingErrors = [...blockingSet];
  const runtimeNotices = [...noticeSet];

  return {
    valid: !needsEntrySelection && blockingErrors.length === 0 && pendingCount > 0,
    needsEntrySelection,
    blockingErrors,
    runtimeNotices,
    plannedCount,
    savedCount,
    pendingCount,
    skippedExistingCount,
  };
}

export function buildQuickAddRoutePayload(
  draft: CorridorQuickAddDraft,
  row: QuickAddRouteRow,
  expectedRevision: string,
  resolvedPoolId: string,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: row.routeId,
    accountId: draft.accountId,
    entryId: row.entryId,
    egressId: row.egressId,
    enabled: true,
    hideNative: draft.advanced.hideNative,
    expectedRevision,
  };
  if (draft.advanced.udp) payload.udp = true;
  if (draft.relayMode === "existing-pool") {
    payload.relayPoolId = resolvedPoolId;
    const landingAddress = draft.exitAddresses?.[row.egressId]?.trim();
    if (landingAddress) payload.landingAddress = landingAddress;
    if (draft.advanced.ingressFamily !== "auto") {
      payload.ingressFamily = draft.advanced.ingressFamily;
    }
  }
  return payload;
}

function quickAddRowMatchesInventoryRoute(
  existing: Route,
  draft: CorridorQuickAddDraft,
  row: QuickAddRouteRow,
  resolvedPoolId: string,
): boolean {
  if (
    existing.id !== row.routeId ||
    existing.accountId !== draft.accountId ||
    existing.entryId !== row.entryId ||
    existing.egressId !== row.egressId ||
    (existing.relayPoolId ?? "") !== (draft.relayMode === "direct" ? "" : resolvedPoolId) ||
    !existing.enabled ||
    Boolean(existing.udp) !== Boolean(draft.advanced.udp) ||
    Boolean(existing.hideNative) !== Boolean(draft.advanced.hideNative)
  ) {
    return false;
  }
  if (draft.exitAddresses && existing.landingAddress !== draft.exitAddresses[row.egressId]?.trim()) {
    return false;
  }
  if (
    draft.relayMode === "existing-pool" &&
    draft.advanced.ingressFamily !== "auto" &&
    (existing.ingressFamily ?? "") !== draft.advanced.ingressFamily
  ) {
    return false;
  }
  return true;
}

function reconcileQuickAddRowsFromInventory(
  workingDraft: CorridorQuickAddDraft,
  freshInventory: Inventory,
  resolvedPoolId: string,
): { newlyReconciled: number; hasConflict: boolean } {
  let newlyReconciled = 0;
  let hasConflict = false;
  for (const candidate of workingDraft.lockedRows) {
    if (candidate.status === "saved") continue;
    const matched = freshInventory.routes.find((item) => item.id === candidate.routeId);
    if (!matched) continue;
    if (quickAddRowMatchesInventoryRoute(matched, workingDraft, candidate, resolvedPoolId)) {
      candidate.status = "saved";
      candidate.error = undefined;
      candidate.reconciledFromInventory = true;
      candidate.controlState = matched.state;
      newlyReconciled++;
    } else {
      candidate.status = "reconciled-conflict";
      candidate.error = "回读发现该线路 ID 已被不同配置或状态占用，已停止覆盖。";
      hasConflict = true;
    }
  }
  return { newlyReconciled, hasConflict };
}

export async function executeCorridorQuickAddSave(params: {
  draft: CorridorQuickAddDraft;
  session: SaveSessionState;
  inventory: Inventory;
  names?: Map<string, string>;
  now?: number;
  executeOp: <T>(operation: string, body: unknown) => Promise<T>;
  reloadInventory: () => Promise<Inventory>;
  onUpdate: (nextDraft: CorridorQuickAddDraft, nextSession: SaveSessionState) => void;
}): Promise<{ draft: CorridorQuickAddDraft; session: SaveSessionState }> {
  const names = params.names ?? new Map<string, string>();
  const now = params.now ?? Date.now();
  const workingDraft: CorridorQuickAddDraft = {
    ...params.draft,
    availableExitIds: [...params.draft.availableExitIds],
    selectedExitIds: [...params.draft.selectedExitIds],
    selectedEntryIds: [...params.draft.selectedEntryIds],
    lockedRows: params.draft.lockedRows.map((row) => ({ ...row })),
    advanced: { ...params.draft.advanced },
  };
  let workingSession: SaveSessionState = {
    ...params.session,
    phase: "saving",
    reconcileError: undefined,
    summaryMessage: "正在按顺序提交配置至控制端…",
  };
  let latestInventory = params.inventory;

  const commitProgress = () => {
    params.onUpdate(
      {
        ...workingDraft,
        availableExitIds: [...workingDraft.availableExitIds],
        selectedExitIds: [...workingDraft.selectedExitIds],
        selectedEntryIds: [...workingDraft.selectedEntryIds],
        lockedRows: workingDraft.lockedRows.map((row) => ({ ...row })),
        advanced: { ...workingDraft.advanced },
      },
      { ...workingSession },
    );
  };

  const baselineAccountRevision =
    workingSession.lastKnownAccountRevision ??
    latestInventory.accounts.find((a) => a.account.id === workingDraft.accountId)?.account.desiredRevision;
  const priorWriteAttempted = Boolean(
    workingSession.needsReconcile ||
      hasQuickAddSavedProgress(workingDraft) ||
      workingDraft.lockedRows.some((r) => r.status === "failed" || r.status === "reconciled-conflict"),
  );

  // Step 0: Always reload fresh business inventory before issuing any write.
  workingSession = {
    ...workingSession,
    phase: "reconciling",
    summaryMessage: priorWriteAttempted
      ? "正在读取最新业务清单，核对状态与前置条件后再继续…"
      : "保存前正在读取最新业务清单，核对前置条件与账户修订…",
  };
  commitProgress();
  try {
    latestInventory = await params.reloadInventory();
    workingSession.needsReconcile = false;
    workingSession.reconcileError = undefined;
  } catch (reloadErr) {
    workingSession = {
      ...workingSession,
      phase: "partial",
      needsReconcile: priorWriteAttempted,
      reconcileError: reloadErr instanceof Error ? reloadErr.message : "读取业务清单失败",
      summaryMessage: priorWriteAttempted
        ? "重连回读业务清单失败，已阻止重复写入；请确认网络恢复后再重试。"
        : "保存前读取最新业务清单失败，未发起任何写入；请确认网络恢复后再试。",
    };
    commitProgress();
    return { draft: workingDraft, session: workingSession };
  }

  if (latestInventory.state !== "owned") {
    workingSession = {
      ...workingSession,
      phase: "partial",
      summaryMessage: "控制端尚未完成数据接管，已阻止保存。",
    };
    commitProgress();
    return { draft: workingDraft, session: workingSession };
  }

  const resolvedPoolId = workingDraft.relayMode === "direct" ? "" : workingDraft.existingPoolId;
  if (workingDraft.relayMode === "existing-pool" && !resolvedPoolId) {
    workingSession = {
      ...workingSession,
      phase: "partial",
      summaryMessage: "请返回线路页选择三跳代理使用的中转池。",
    };
    commitProgress();
    return { draft: workingDraft, session: workingSession };
  }

  let newlyReconciled = 0;
  if (priorWriteAttempted && workingDraft.lockedRows.length > 0) {
    const rec = reconcileQuickAddRowsFromInventory(workingDraft, latestInventory, resolvedPoolId);
    newlyReconciled = rec.newlyReconciled;
    if (rec.hasConflict) {
      workingSession = {
        ...workingSession,
        phase: "partial",
        summaryMessage: "回读发现线路 ID 与不同配置冲突，已中止后续保存。",
      };
      commitProgress();
      return { draft: workingDraft, session: workingSession };
    }
  }

  const freshAccount = latestInventory.accounts.find((a) => a.account.id === workingDraft.accountId);

  if (workingDraft.lockedRows.length > 0 && workingDraft.lockedRows.every((r) => r.status === "saved")) {
    workingSession = {
      phase: "done",
      needsReconcile: false,
      lastKnownAccountRevision: freshAccount?.account.desiredRevision ?? baselineAccountRevision,
      summaryMessage: `回读确认全部 ${workingDraft.lockedRows.length} 条线路均已由控制端接受保存；节点应用回执与真实线路生效仍须分别核验。`,
    };
    commitProgress();
    return { draft: workingDraft, session: workingSession };
  }

  if (freshAccount && baselineAccountRevision) {
    const expectedAfterReconcile = (BigInt(baselineAccountRevision) + BigInt(newlyReconciled)).toString();
    const revisionMismatch = freshAccount.account.desiredRevision !== expectedAfterReconcile;
    const unackedExistingConflict = Boolean(
      workingSession.externalRevisionConflict &&
        workingSession.acknowledgedExternalRevision !== freshAccount.account.desiredRevision,
    );
    if (
      (revisionMismatch && workingSession.acknowledgedExternalRevision !== freshAccount.account.desiredRevision) ||
      unackedExistingConflict
    ) {
      const displayExpected = workingSession.externalRevisionConflict?.expectedRevision ?? expectedAfterReconcile;
      workingSession = {
        ...workingSession,
        phase: "partial",
        lastKnownAccountRevision: expectedAfterReconcile,
        externalRevisionConflict: {
          expectedRevision: displayExpected,
          actualRevision: freshAccount.account.desiredRevision,
        },
        summaryMessage: `读取最新清单检测到账户修订已由其他操作变更为 R${freshAccount.account.desiredRevision}（预期 R${displayExpected}）；请核对并勾选确认后再继续，不会覆盖他人更改。`,
      };
      commitProgress();
      return { draft: workingDraft, session: workingSession };
    }
    workingSession.externalRevisionConflict = undefined;
    workingSession.lastKnownAccountRevision = freshAccount.account.desiredRevision;
  }

  if (workingSession.externalRevisionConflict) {
    if (!freshAccount || workingSession.acknowledgedExternalRevision !== freshAccount.account.desiredRevision) {
      workingSession = {
        ...workingSession,
        phase: "partial",
        summaryMessage: "账户修订已由其他操作变更，请先核对并确认继续使用最新修订后再重试待保存项。",
      };
      commitProgress();
      return { draft: workingDraft, session: workingSession };
    }
    workingSession.externalRevisionConflict = undefined;
  }

  // Re-validate live against freshly loaded inventory before freezing rows or issuing writes.
  const liveValidation = validateCorridorQuickAddDraft(latestInventory, names, workingDraft, now, false);
  if (!liveValidation.valid) {
    workingSession = {
      ...workingSession,
      phase: "partial",
      summaryMessage: `最新清单校验未通过，已阻止继续保存：${liveValidation.blockingErrors[0] ?? "请先选择入口节点。"}`,
    };
    commitProgress();
    return { draft: workingDraft, session: workingSession };
  }

  // Freeze deterministic row IDs right before first write (skipping any existing combinations in latestInventory).
  if (workingDraft.lockedRows.length === 0) {
    const { pairs } = computeQuickAddPlannedPairs(latestInventory, workingDraft);
    if (pairs.length === 0) {
      workingSession = {
        ...workingSession,
        phase: "partial",
        summaryMessage: "最新清单中对应线路均已存在，未发起重复写入。",
      };
      commitProgress();
      return { draft: workingDraft, session: workingSession };
    }
    workingDraft.lockedRows = pairs.map((pair) => ({
      routeId: makeRouteId(),
      entryId: pair.entryId,
      egressId: pair.egressId,
      status: "pending",
    }));
  }

  const initialAccount = latestInventory.accounts.find((a) => a.account.id === workingDraft.accountId);
  if (!initialAccount) {
    workingSession = {
      ...workingSession,
      phase: "partial",
      summaryMessage: "目标账户已不存在，无法继续保存线路。",
    };
    commitProgress();
    return { draft: workingDraft, session: workingSession };
  }

  workingSession.phase = "saving";
  workingSession.summaryMessage = "正在按顺序提交配置至控制端…";
  let currentExpectedRevision = initialAccount.account.desiredRevision;
  workingSession.lastKnownAccountRevision = currentExpectedRevision;
  commitProgress();

  for (let idx = 0; idx < workingDraft.lockedRows.length; idx++) {
    const row = workingDraft.lockedRows[idx];
    if (row.status === "saved") continue;
    if (row.status === "reconciled-conflict") {
      workingSession = {
        ...workingSession,
        phase: "partial",
        summaryMessage: "存在线路 ID 冲突项，请先处理冲突后再继续保存。",
      };
      commitProgress();
      return { draft: workingDraft, session: workingSession };
    }

    row.status = "saving";
    row.error = undefined;
    commitProgress();

    try {
      const payload = buildQuickAddRoutePayload(workingDraft, row, currentExpectedRevision, resolvedPoolId);
      const result = await params.executeOp<AccountChangeResult>("routes", payload);
      const nextRev = typeof result?.desiredRevision === "string" ? result.desiredRevision.trim() : "";
      if (!nextRev || !/^\d+$/.test(nextRev)) {
        throw new Error("响应缺少有效的账户新修订号（desiredRevision），需回读确认后再继续");
      }
      row.status = "saved";
      row.error = undefined;
      row.controlState = result.state;
      row.pendingEntries = result.pendingEntries;
      row.reconciledFromInventory = false;
      currentExpectedRevision = nextRev;
      workingSession.lastKnownAccountRevision = nextRev;
      commitProgress();
    } catch (failure) {
      const errMsg = failure instanceof Error ? failure.message : "线路保存未确认";
      row.status = "failed";
      row.error = errMsg;
      workingSession = {
        ...workingSession,
        phase: "reconciling",
        lastKnownAccountRevision: currentExpectedRevision,
        summaryMessage: "写入中断或响应不完整，已停止后续线路提交，正在回读业务清单核对已完成项…",
      };
      commitProgress();

      try {
        latestInventory = await params.reloadInventory();
        const { newlyReconciled: recCount, hasConflict } = reconcileQuickAddRowsFromInventory(
          workingDraft,
          latestInventory,
          resolvedPoolId,
        );
        const expectedAfterReconcile = (BigInt(currentExpectedRevision) + BigInt(recCount)).toString();
        const postFailAccount = latestInventory.accounts.find((a) => a.account.id === workingDraft.accountId);
        let externalConflict: ExternalRevisionConflict | undefined;
        if (postFailAccount && postFailAccount.account.desiredRevision !== expectedAfterReconcile) {
          externalConflict = {
            expectedRevision: expectedAfterReconcile,
            actualRevision: postFailAccount.account.desiredRevision,
          };
        }

        const savedCount = workingDraft.lockedRows.filter((r) => r.status === "saved").length;
        const pendingCount = workingDraft.lockedRows.length - savedCount;
        if (pendingCount === 0 && !hasConflict) {
          workingSession = {
            phase: "done",
            needsReconcile: false,
            lastKnownAccountRevision: postFailAccount?.account.desiredRevision ?? expectedAfterReconcile,
            summaryMessage: `回读业务清单确认全部 ${savedCount} 条线路已由控制端接受保存；节点应用回执与真实线路生效仍须分别核验。`,
          };
        } else {
          workingSession = {
            phase: "partial",
            needsReconcile: false,
            lastKnownAccountRevision: externalConflict
              ? expectedAfterReconcile
              : (postFailAccount?.account.desiredRevision ?? expectedAfterReconcile),
            externalRevisionConflict: externalConflict,
            acknowledgedExternalRevision: undefined,
            summaryMessage: hasConflict
              ? "回读发现已有同 ID 线路配置不一致，已停止后续写入以防覆盖其他操作者。"
              : externalConflict
                ? `已保存 ${savedCount} 条，剩余 ${pendingCount} 条待保存。回读检测到该账户修订已由其他操作变更为 R${externalConflict.actualRevision}（预期 R${externalConflict.expectedRevision}）；请核对并确认后再重试，不会覆盖其他操作者变更。`
                : `已保存 ${savedCount} 条，剩余 ${pendingCount} 条待保存（${errMsg}）。已停止后续写入，可点击「仅重试待保存项」继续。`,
          };
        }
      } catch (reloadErr) {
        const savedCount = workingDraft.lockedRows.filter((r) => r.status === "saved").length;
        const pendingCount = workingDraft.lockedRows.length - savedCount;
        workingSession = {
          phase: "partial",
          needsReconcile: true,
          lastKnownAccountRevision: currentExpectedRevision,
          reconcileError: reloadErr instanceof Error ? reloadErr.message : "回读业务清单失败",
          summaryMessage: `已确认保存 ${savedCount} 条，剩余 ${pendingCount} 条状态待确认（${errMsg}），且业务清单回读失败；下次重试会先重新回读确认，避免重复创建或覆盖。`,
        };
      }
      commitProgress();
      return { draft: workingDraft, session: workingSession };
    }
  }

  let postSaveRefreshError: string | undefined;
  try {
    await params.reloadInventory();
  } catch (err) {
    postSaveRefreshError = err instanceof Error ? err.message : "读取最新列表状态失败";
  }

  const savedCount = workingDraft.lockedRows.length;
  const anyReconciling = workingDraft.lockedRows.some(
    (r) => r.controlState === "reconciling" || (r.pendingEntries?.length ?? 0) > 0,
  );
  workingSession = {
    phase: "done",
    needsReconcile: false,
    refreshError: postSaveRefreshError,
    lastKnownAccountRevision: currentExpectedRevision,
    summaryMessage: postSaveRefreshError
      ? `控制端已接受保存 ${savedCount} 条线路，但界面列表状态暂未更新（${postSaveRefreshError}）；请点击「刷新状态」同步（不会重复写入）。`
      : `控制端已接受保存 ${savedCount} 条线路。${anyReconciling ? "相关节点正在同步配置，" : ""}控制端已接受不代表线路已进入订阅或客户端可用，请先查看线路状态与账户订阅发布结果。`,
  };
  commitProgress();
  return { draft: workingDraft, session: workingSession };
}
