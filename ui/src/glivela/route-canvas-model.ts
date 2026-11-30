import { describeNonOwnedState, isSuspensionActive } from "./control-format";
import { accountDisplayLabel } from "./route-delivery";
import type {
  Account,
  AccountChangeResult,
  EntryRelayConfig,
  Inventory,
  RelayPoolChangeResult,
  RelayPoolMember,
  RelayPoolMemberView,
  RelayPoolView,
  Route,
  Runtime,
} from "./control-types";
import {
  DEFAULT_POOL_STRATEGY,
  buildDefaultRelayPoolMember,
  buildRelayPoolChangePayload,
  isRelayPoolCandidateRuntime,
  isValidDisplayName,
  isValidIdentifier,
  normalizeRelayPoolMember,
  validatePoolDraft,
  type CorridorBlock,
  type RelayHostAddresses,
} from "./relay-pool-model";

export type CanvasStep = "entry-group" | "relay" | "landing" | "review";
export type RelayChoiceMode = "direct" | "existing-pool" | "new-pool";
export type IngressFamilyChoice = "auto" | "ipv4" | "ipv6";

export type PlannedRouteStatus = "pending" | "saving" | "saved" | "failed" | "reconciled-conflict";

export type PlannedRouteRow = {
  routeId: string;
  entryId: string;
  status: PlannedRouteStatus;
  error?: string;
  controlState?: string;
  pendingEntries?: string[];
  reconciledFromInventory?: boolean;
};

export type DraftNewPool = {
  id: string;
  name: string;
  expected: number;
  maxRttMs: number;
  tolerance: number;
  members: RelayPoolMember[];
  status: "draft" | "saving" | "created" | "failed" | "conflict";
  attemptedCreate?: boolean;
  createdPoolId?: string;
  createdRevision?: string;
  error?: string;
};

export type RouteCanvasAdvanced = {
  udp: boolean;
  hideNative: boolean;
  routeName: string;
  landingAddress: string;
  expectedExit: string;
  egressIp: string;
  ingressFamily: IngressFamilyChoice;
};

export type RouteCanvasDraft = {
  started: boolean;
  accountId: string;
  rows: PlannedRouteRow[];
  relayMode: RelayChoiceMode;
  existingPoolId: string;
  newPool: DraftNewPool;
  egressId: string;
  advanced: RouteCanvasAdvanced;
};

export type RouteCanvasPreset = {
  corridorId?: string;
  corridorKind?: CorridorBlock["kind"];
  corridorHubId?: string;
  corridorPendingPoolId?: string;
  corridorExitCount?: number;
  relayMode: RelayChoiceMode;
  existingPoolId?: string;
  egressId?: string;
  corridorExitIds?: string[];
  corridorAccountId?: string;
  addPoolExit?: boolean;
  initialStep?: CanvasStep;
  contextTitle: string;
  contextNote: string;
};

export type ExternalRevisionConflict = {
  expectedRevision: string;
  actualRevision: string;
};

export type SaveSessionState = {
  phase: "idle" | "saving" | "reconciling" | "partial" | "done";
  summaryMessage: string;
  reconcileError?: string;
  refreshError?: string;
  needsReconcile?: boolean;
  lastKnownAccountRevision?: string;
  externalRevisionConflict?: ExternalRevisionConflict;
  acknowledgedExternalRevision?: string;
};

export type CandidateCardItem = {
  id: string;
  name: string;
  eligible: boolean;
  alreadyAdded: boolean;
  reasons: string[];
  notes: string[];
  runtime?: Runtime;
  pool?: RelayPoolView;
};

export type MemberHopPreflight = {
  memberNodeId: string;
  compatible: boolean;
  reason?: string;
};

export type EntryPooledPreflight = {
  entryId: string;
  compatibleCount: number;
  totalMembers: number;
  excludedReasons: string[];
};

export type RouteCanvasValidation = {
  valid: boolean;
  blockingErrors: string[];
  runtimeNotices: string[];
  pooledPreflight: EntryPooledPreflight[];
  summary: {
    accountName: string;
    entryNames: string[];
    relayLabel: string;
    landingName: string;
    willCreateNewPool: boolean;
    totalRouteCount: number;
    savedRouteCount: number;
    pendingRouteCount: number;
  };
};

export function makeRouteId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `route-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function suggestDraftPoolId(existingPools: readonly RelayPoolView[] = []): string {
  const taken = new Set(existingPools.map((pool) => pool.id));
  for (let attempt = 0; attempt < 16; attempt++) {
    const suffix =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID().replace(/-/g, "").slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
    const candidate = `pool-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `pool-${Date.now().toString(36)}`;
}

export function createInitialDraftPool(existingPools: readonly RelayPoolView[] = []): DraftNewPool {
  return {
    id: suggestDraftPoolId(existingPools),
    name: "新建中转池",
    expected: DEFAULT_POOL_STRATEGY.expected,
    maxRttMs: DEFAULT_POOL_STRATEGY.maxRttMs,
    tolerance: DEFAULT_POOL_STRATEGY.tolerance ?? 0.05,
    members: [],
    status: "draft",
  };
}

export function resolveInitialCanvasStep(preset?: RouteCanvasPreset): CanvasStep {
  return preset?.initialStep ?? "entry-group";
}

export function buildCorridorAddEntryPreset(
  corridor: CorridorBlock,
  inventory: Inventory,
  names: Map<string, string>,
): RouteCanvasPreset {
  const { retiredIds } = activeEndpointSet(inventory);
  const pools = inventory.relayPools ?? [];
  const poolsById = new Map(pools.map((p) => [p.id, p]));
  const liveAccountIds = new Set(inventory.accounts.map((a) => a.account.id));
  const corridorRouteIds = new Set<string>([
    ...(corridor.hub?.routeIds ?? []),
    ...corridor.paths.flatMap((path) => path.routeIds),
  ]);
  const corridorAccountIds = [
    ...new Set(
      inventory.routes
        .filter((route) => corridorRouteIds.has(route.id) && liveAccountIds.has(route.accountId))
        .map((route) => route.accountId),
    ),
  ];
  const corridorAccountId = corridorAccountIds.length === 1 ? corridorAccountIds[0] : undefined;
  const isLiveLanding = (id: string): boolean =>
    Boolean(inventory.runtimes.find((rt) => rt.role === "landing" && rt.id === id && !retiredIds.has(rt.id)));
  const hasUsablePoolMember = (pool: RelayPoolView): boolean =>
    pool.members.some((m) => !m.drained && !retiredIds.has(m.nodeId));
  const compatibleLandingIds = (exitIds: readonly string[], pool?: RelayPoolView): string[] =>
    exitIds.filter((candidate) => {
      if (!isLiveLanding(candidate)) return false;
      if (pool && pool.members.some((m) => m.nodeId === candidate)) return false;
      return true;
    });
  const singleCompatibleLandingId = (exitIds: readonly string[], pool?: RelayPoolView): string => {
    if (exitIds.length !== 1) return "";
    const compatible = compatibleLandingIds(exitIds, pool);
    return compatible.length === 1 ? compatible[0] : "";
  };

  if (corridor.kind === "direct") {
    const landingId = corridor.exits[0]?.landingId ?? "";
    const validLandingId = landingId && isLiveLanding(landingId) ? landingId : "";
    const landingName = names.get(landingId) ?? corridor.exits[0]?.name ?? landingId;
    return {
      corridorId: corridor.id,
      corridorKind: "direct",
      corridorHubId: landingId || undefined,
      relayMode: "direct",
      egressId: validLandingId || undefined,
      corridorExitIds: validLandingId ? [validLandingId] : [],
      corridorAccountId,
      initialStep: "entry-group",
      contextTitle: `添加双跳代理 · ${landingName}`,
      contextNote: validLandingId
        ? `已选用双跳代理与固定出口「${landingName}」。请选择已授权的入口。`
        : "已选用双跳代理。原出口当前不可用，请选择入口与有效的固定出口。",
    };
  }

  if (corridor.kind === "pool") {
    const poolId = corridor.hub?.kind === "pool" ? corridor.hub.id : "";
    const livePool = poolId ? poolsById.get(poolId) : undefined;
    const poolName = livePool?.name ?? corridor.hub?.name ?? poolId;
    const exitIds = [...new Set(corridor.exits.map((ex) => ex.landingId))];
    if (livePool) {
      const validExitIds = compatibleLandingIds(exitIds, livePool);
      const uniqueExitId = singleCompatibleLandingId(exitIds, livePool);
      const uniqueExitName = uniqueExitId ? (names.get(uniqueExitId) ?? uniqueExitId) : "";
      return {
        corridorId: corridor.id,
        corridorKind: "pool",
        corridorHubId: livePool.id,
        corridorExitCount: exitIds.length,
        relayMode: "existing-pool",
        existingPoolId: livePool.id,
        egressId: uniqueExitId || undefined,
        corridorExitIds: validExitIds,
        corridorAccountId,
        initialStep: "entry-group",
        contextTitle: `添加到中转池走廊 · ${poolName}`,
        contextNote: uniqueExitId
          ? `已预选中转池「${poolName}」与唯一固定出口「${uniqueExitName}」；复用现有池不会修改池成员。`
          : `已预选中转池「${poolName}」；该走廊包含 ${exitIds.length} 个出口，请继续选择入口与本次目标固定出口（不会修改池成员）。`,
      };
    }
    return {
      corridorId: corridor.id,
      corridorKind: "pool",
      corridorHubId: poolId || undefined,
      relayMode: pools.length > 0 ? "existing-pool" : "new-pool",
      corridorExitIds: compatibleLandingIds(exitIds),
      corridorAccountId,
      initialStep: "relay",
      contextTitle: `添加到中转池走廊 · ${poolName}`,
      contextNote: "原中转池已变动，请先重新选择或新建中转池，再选择入口与固定出口。",
    };
  }

  // Fixed-relay corridor: legacy fixed single-relay creation is not offered and never silently downgraded to direct.
  const hubId = corridor.hub?.id ?? "";
  const hubName = corridor.hub?.name ?? corridor.title;
  const corridorRouteIdSet = new Set(corridor.hub?.routeIds ?? []);
  const corridorRoutes = inventory.routes.filter((r) => corridorRouteIdSet.has(r.id));
  const pendingPoolIds = [
    ...new Set(corridorRoutes.map((r) => r.pendingRelayPoolId).filter((id): id is string => Boolean(id))),
  ];
  const livePendingPools = pendingPoolIds
    .map((id) => poolsById.get(id))
    .filter((p): p is RelayPoolView => Boolean(p));
  const exitIds = [...new Set(corridor.exits.map((ex) => ex.landingId))];

  if (pendingPoolIds.length === 1 && livePendingPools.length === 1) {
    const targetPool = livePendingPools[0];
    if (hasUsablePoolMember(targetPool)) {
      const uniqueExitId = singleCompatibleLandingId(exitIds, targetPool);
      const uniqueExitName = uniqueExitId ? (names.get(uniqueExitId) ?? uniqueExitId) : "";
      return {
        corridorId: corridor.id,
        corridorKind: "fixed-relay",
        corridorHubId: hubId || undefined,
        corridorPendingPoolId: targetPool.id,
        relayMode: "existing-pool",
        existingPoolId: targetPool.id,
        egressId: uniqueExitId || undefined,
        corridorExitIds: compatibleLandingIds(exitIds, targetPool),
        corridorAccountId,
        initialStep: "entry-group",
        contextTitle: `为「${hubName}」中转走廊新增池化入口`,
        contextNote: uniqueExitId
          ? `旧固定单中转不再新建；已预选其预置中转池「${targetPool.name}」与固定出口「${uniqueExitName}」，不会改动现有固定中转线路或池成员。`
          : `旧固定单中转不再新建；已预选其预置中转池「${targetPool.name}」，请继续选择入口与本次目标固定出口（不会改动现有固定中转线路或池成员）。`,
      };
    }
    const hasOtherUsablePool = pools.some((p) => p.id !== targetPool.id && hasUsablePoolMember(p));
    return {
      corridorId: corridor.id,
      corridorKind: "fixed-relay",
      corridorHubId: hubId || undefined,
      corridorPendingPoolId: targetPool.id,
      relayMode: hasOtherUsablePool ? "existing-pool" : "new-pool",
      corridorExitIds: compatibleLandingIds(exitIds),
      corridorAccountId,
      initialStep: "relay",
      contextTitle: `为「${hubName}」中转走廊新增池化入口`,
      contextNote: `旧固定单中转不再新建；预置中转池「${targetPool.name}」当前暂无可用未排空成员，请先显式选择可用中转池或新建中转池，再选择入口与固定出口（不会改动现有固定中转线路或池成员）。`,
    };
  }

  const hasAnyUsablePool = pools.some(hasUsablePoolMember);
  return {
    corridorId: corridor.id,
    corridorKind: "fixed-relay",
    corridorHubId: hubId || undefined,
    relayMode: hasAnyUsablePool ? "existing-pool" : "new-pool",
    corridorExitIds: compatibleLandingIds(exitIds),
    corridorAccountId,
    initialStep: "relay",
    contextTitle: `为「${hubName}」中转走廊新增池化入口`,
    contextNote:
      pendingPoolIds.length > 1
        ? `旧固定单中转不再新建，且当前走廊关联了 ${pendingPoolIds.length} 个预置中转池；请先显式选择目标中转池，再选择入口与固定出口（不会改动现有固定中转线路）。`
        : hasAnyUsablePool
          ? "旧固定单中转不再新建，当前走廊未绑定唯一预置中转池；请先显式选择现有中转池或新建中转池，再选择入口与固定出口（不会改动现有固定中转线路）。"
          : "旧固定单中转不再新建，当前暂无可用中转池；请先配置新建中转池，再选择入口与固定出口（不会改动现有固定中转线路）。",
  };
}

export function createInitialCanvasDraft(
  inventory: Inventory,
  options?: { reuseEntryIds?: string[]; accountId?: string; preset?: RouteCanvasPreset },
): RouteCanvasDraft {
  const defaultAccountId =
    options?.accountId ?? (inventory.accounts.length === 1 ? inventory.accounts[0].account.id : "");
  const reuseIds = options?.reuseEntryIds ? [...new Set(options.reuseEntryIds)] : [];
  const preset = options?.preset;
  const pools = inventory.relayPools ?? [];

  let relayMode: RelayChoiceMode = "direct";
  let existingPoolId = "";
  let egressId = "";
  if (preset) {
    const { retiredIds } = activeEndpointSet(inventory);
    const presetPoolValid = Boolean(preset.existingPoolId && pools.some((p) => p.id === preset.existingPoolId));
    if (preset.relayMode === "existing-pool") {
      relayMode = presetPoolValid || pools.length > 0 ? "existing-pool" : "new-pool";
      existingPoolId = presetPoolValid ? (preset.existingPoolId ?? "") : "";
    } else {
      relayMode = preset.relayMode;
    }
    if (
      preset.egressId &&
      inventory.runtimes.some((rt) => rt.role === "landing" && rt.id === preset.egressId && !retiredIds.has(rt.id))
    ) {
      egressId = preset.egressId;
    }
  }

  return {
    started: reuseIds.length > 0 || Boolean(preset),
    accountId: defaultAccountId,
    rows: reuseIds.map((entryId) => ({
      routeId: makeRouteId(),
      entryId,
      status: "pending",
    })),
    relayMode,
    existingPoolId,
    newPool: createInitialDraftPool(pools),
    egressId,
    advanced: {
      udp: false,
      hideNative: false,
      routeName: "",
      landingAddress: "",
      expectedExit: "",
      egressIp: "",
      ingressFamily: "auto",
    },
  };
}

export function createPlannedRouteRow(entryId: string, routeId?: string): PlannedRouteRow {
  return {
    routeId: routeId ?? makeRouteId(),
    entryId,
    status: "pending",
  };
}

export function createIdleSaveSession(): SaveSessionState {
  return {
    phase: "idle",
    summaryMessage: "",
  };
}

export function hasSavedProgress(draft: RouteCanvasDraft): boolean {
  return (
    draft.newPool.status === "created" ||
    Boolean(draft.newPool.createdPoolId) ||
    draft.rows.some((row) => row.status === "saved")
  );
}

export function isPlausibleIpLiteral(raw: string): boolean {
  const value = raw.trim();
  if (!value) return true;
  if (/\s|[/?#@[\]]/.test(value)) return false;
  if (value.includes(":")) {
    // Basic IPv6 literal syntax check (hex groups / compressed :: / embedded IPv4)
    return /^[0-9a-fA-F:.]{2,45}$/.test(value) && value.split(":").length >= 3;
  }
  const octets = value.split(".");
  if (octets.length !== 4) return false;
  return octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
}

export function activeEndpointSet(inventory: Inventory): { retiredIds: Set<string>; activeIds: Set<string>; hasEndpoints: boolean } {
  const retiredIds = new Set<string>();
  const activeIds = new Set<string>();
  for (const ep of inventory.endpoints) {
    if (ep.retired) {
      retiredIds.add(ep.entryId);
    } else {
      activeIds.add(ep.entryId);
    }
  }
  return { retiredIds, activeIds, hasEndpoints: inventory.endpoints.length > 0 };
}

export function entryAuthorizedForAccount(account: Account | undefined, entryId: string): boolean {
  if (!account) return false;
  // Backward compatibility: older controllers/fixtures omit entryIds (undefined).
  // When present as an array (even empty []), enforce authoritatively.
  if (Array.isArray(account.entryIds)) {
    return account.entryIds.includes(entryId);
  }
  return true;
}

function activePoolMembersForDraft(
  inventory: Inventory,
  draft: RouteCanvasDraft,
): readonly (RelayPoolMember | RelayPoolMemberView)[] {
  if (draft.relayMode === "existing-pool") {
    const pool = (inventory.relayPools ?? []).find((item) => item.id === draft.existingPoolId);
    return pool?.members ?? [];
  }
  if (draft.relayMode === "new-pool") {
    if (draft.newPool.createdPoolId) {
      const livePool = (inventory.relayPools ?? []).find((item) => item.id === draft.newPool.createdPoolId);
      return livePool?.members ?? [];
    }
    return draft.newPool.members;
  }
  return [];
}

/**
 * Mirrors definite structural exclusions in control/relay_pool.go:resolveRelayMemberHops
 * without guessing runtime-only fields (such as entry NativeEgress or dual-stack backend default).
 */
export function evaluateMemberHopCompatibility(params: {
  entry: Runtime;
  entryConfig?: EntryRelayConfig;
  member: RelayPoolMember | RelayPoolMemberView;
  landing?: Runtime;
  landingAddress?: string;
  ingressFamily: IngressFamilyChoice;
}): MemberHopPreflight {
  const { entry, entryConfig, member, landing, landingAddress, ingressFamily } = params;
  if (member.drained) {
    return { memberNodeId: member.nodeId, compatible: false, reason: "该中转成员已排空（drained），不会承接流量" };
  }
  if (member.nodeId === entry.id) {
    return { memberNodeId: member.nodeId, compatible: false, reason: "与所选入口同身份，后端会自动排除" };
  }
  if (landing && member.nodeId === landing.id) {
    return { memberNodeId: member.nodeId, compatible: false, reason: "与所选固定出口同身份，后端会自动排除" };
  }

  // 1. Entry -> Relay ingress address-family definite check
  const entrySrc4 = entryConfig?.sourceIpv4?.trim() || entry.publicIpv4?.trim() || "";
  const entrySrc6 = entryConfig?.sourceIpv6?.trim() || entry.publicIpv6?.trim() || "";
  const memberIn4 = member.ingressIpv4?.trim() || "";
  const memberIn6 = member.ingressIpv6?.trim() || "";
  const entryKnownFamilies = Boolean(entrySrc4 || entrySrc6);

  if (ingressFamily === "ipv4") {
    if (!memberIn4) {
      return { memberNodeId: member.nodeId, compatible: false, reason: "中转成员缺少 IPv4 入站地址，与「仅 IPv4」不匹配" };
    }
    if (entryKnownFamilies && !entrySrc4) {
      return { memberNodeId: member.nodeId, compatible: false, reason: "入口未上报可用 IPv4 源地址，与「仅 IPv4」不匹配" };
    }
    if (entrySrc4 && memberIn4 && entrySrc4 === memberIn4) {
      return { memberNodeId: member.nodeId, compatible: false, reason: "入口与中转成员的 IPv4 地址相同" };
    }
  } else if (ingressFamily === "ipv6") {
    if (!memberIn6) {
      return { memberNodeId: member.nodeId, compatible: false, reason: "中转成员缺少 IPv6 入站地址，与「仅 IPv6」不匹配" };
    }
    if (entryKnownFamilies && !entrySrc6) {
      return { memberNodeId: member.nodeId, compatible: false, reason: "入口未上报可用 IPv6 源地址，与「仅 IPv6」不匹配" };
    }
    if (entrySrc6 && memberIn6 && entrySrc6 === memberIn6) {
      return { memberNodeId: member.nodeId, compatible: false, reason: "入口与中转成员的 IPv6 地址相同" };
    }
  } else if (entryKnownFamilies && (memberIn4 || memberIn6)) {
    const v6Match = Boolean(entrySrc6 && memberIn6 && entrySrc6 !== memberIn6);
    const v4Match = Boolean(entrySrc4 && memberIn4 && entrySrc4 !== memberIn4);
    if (!v6Match && !v4Match) {
      return { memberNodeId: member.nodeId, compatible: false, reason: "入口与中转成员没有共同可用的 IPv4/IPv6 入站地址族" };
    }
  }

  // 2. Relay -> Landing egress address-family definite check
  if (landing) {
    const explicitLandingAddr = landingAddress?.trim() || "";
    const memberOut4 = member.egressIpv4?.trim() || "";
    const memberOut6 = member.egressIpv6?.trim() || "";
    const targetFamily: "ipv4" | "ipv6" | "either" = explicitLandingAddr
      ? explicitLandingAddr.includes(":")
        ? "ipv6"
        : "ipv4"
      : landing.publicIpv6?.trim() && !landing.publicIpv4?.trim()
        ? "ipv6"
        : landing.publicIpv4?.trim() && !landing.publicIpv6?.trim()
          ? "ipv4"
          : "either";

    if (targetFamily === "ipv6") {
      if (!memberOut6) {
        return { memberNodeId: member.nodeId, compatible: false, reason: "中转成员缺少 IPv6 出站地址，无法连接 IPv6 固定出口" };
      }
      const compareAddr = explicitLandingAddr || landing.publicIpv6?.trim() || "";
      if (compareAddr && memberOut6 === compareAddr) {
        return { memberNodeId: member.nodeId, compatible: false, reason: "中转成员出站 IPv6 与固定出口地址相同" };
      }
    } else if (targetFamily === "ipv4") {
      if (!memberOut4) {
        return { memberNodeId: member.nodeId, compatible: false, reason: "中转成员缺少 IPv4 出站地址，无法连接 IPv4 固定出口" };
      }
      const compareAddr = explicitLandingAddr || landing.publicIpv4?.trim() || "";
      if (compareAddr && memberOut4 === compareAddr) {
        return { memberNodeId: member.nodeId, compatible: false, reason: "中转成员出站 IPv4 与固定出口地址相同" };
      }
    } else if (!memberOut4 && !memberOut6) {
      return { memberNodeId: member.nodeId, compatible: false, reason: "中转成员未配置出站源地址" };
    }
  }

  return { memberNodeId: member.nodeId, compatible: true };
}

export function evaluatePooledPreflightForEntries(params: {
  inventory: Inventory;
  entryIds: readonly string[];
  members: readonly (RelayPoolMember | RelayPoolMemberView)[];
  landing?: Runtime;
  landingAddress?: string;
  ingressFamily: IngressFamilyChoice;
}): EntryPooledPreflight[] {
  const { inventory, entryIds, members, landing, landingAddress, ingressFamily } = params;
  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  return entryIds.map((entryId) => {
    const entry = runtimesById.get(entryId);
    if (!entry || members.length === 0) {
      return { entryId, compatibleCount: 0, totalMembers: members.length, excludedReasons: [] };
    }
    const cfg = inventory.entryRelayConfigs?.[entryId];
    let compatibleCount = 0;
    const reasons = new Set<string>();
    for (const member of members) {
      const check = evaluateMemberHopCompatibility({
        entry,
        entryConfig: cfg,
        member,
        landing,
        landingAddress,
        ingressFamily,
      });
      if (check.compatible) {
        compatibleCount++;
      } else if (check.reason) {
        reasons.add(check.reason);
      }
    }
    return {
      entryId,
      compatibleCount,
      totalMembers: members.length,
      excludedReasons: [...reasons],
    };
  });
}

export function evaluateEntryCandidates(
  inventory: Inventory,
  names: Map<string, string>,
  draft: RouteCanvasDraft,
  now: number,
): CandidateCardItem[] {
  const account = inventory.accounts.find((item) => item.account.id === draft.accountId);
  const selectedIds = new Set(draft.rows.map((row) => row.entryId));
  const { retiredIds, activeIds, hasEndpoints } = activeEndpointSet(inventory);
  const entries = inventory.runtimes.filter((rt) => rt.role === "entry");

  return entries
    .map((rt): CandidateCardItem => {
      const name = names.get(rt.id) ?? rt.id;
      const alreadyAdded = selectedIds.has(rt.id);
      const reasons: string[] = [];
      const notes: string[] = [];

      if (!draft.accountId || !account) {
        reasons.push(inventory.accounts.length === 0 ? "当前暂无账户，请先前往「账户与订阅」新增账户" : "请先在顶部「所属账户」中选择账户");
      } else if (!entryAuthorizedForAccount(account, rt.id)) {
        reasons.push("所选账户未授权此入口的基础凭证，无法新建该入口线路（可切换已授权该入口的账户，或另建包含此入口的账户）");
      }
      if (retiredIds.has(rt.id)) {
        reasons.push("该入口已退役");
      } else if (hasEndpoints && !activeIds.has(rt.id)) {
        reasons.push("该入口缺少有效非退役端点登记");
      }
      if (draft.relayMode !== "direct" && !rt.relayPoolCapable) {
        reasons.push("该入口尚未上报中转池能力，暂不可用于三跳代理（可改为双跳代理，或升级该入口版本）");
      }
      if (draft.egressId && rt.id === draft.egressId) {
        reasons.push("与已选固定出口同节点，不能同时作为入口与出口");
      } else if (draft.egressId && draft.relayMode === "direct" && !rt.peers.includes(draft.egressId)) {
        reasons.push(`尚未授权使用落地「${names.get(draft.egressId) ?? draft.egressId}」（可在控制端登记对等授权，或添加中转池改建三跳代理）`);
      }
      if (alreadyAdded) {
        reasons.push("已在当前入口组中");
      }

      if (!rt.runtimeReady) {
        notes.push("配置可选 · 节点当前未就绪（保存后需等待应用回执）");
      }
      if (isSuspensionActive(inventory.availability?.nodes[rt.id], now)) {
        notes.push("节点当前处于临时暂停状态");
      }
      if (rt.relayPoolCapable) {
        notes.push("支持中转池");
      } else if (draft.relayMode === "direct") {
        notes.push("仅支持双跳代理（未上报中转池能力）");
      }

      return {
        id: rt.id,
        name,
        eligible: reasons.length === 0,
        alreadyAdded,
        reasons,
        notes,
        runtime: rt,
      };
    })
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.name.localeCompare(b.name));
}

export function evaluateExistingPoolCandidates(
  inventory: Inventory,
  names: Map<string, string>,
  draft: RouteCanvasDraft,
): CandidateCardItem[] {
  const pools = inventory.relayPools ?? [];
  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  const selectedLanding = draft.egressId ? runtimesById.get(draft.egressId) : undefined;
  const entryIds = draft.rows.map((row) => row.entryId);

  return pools
    .map((pool): CandidateCardItem => {
      const reasons: string[] = [];
      const notes: string[] = [];
      const alreadyAdded = draft.relayMode === "existing-pool" && draft.existingPoolId === pool.id;

      if (pool.members.length === 0) {
        reasons.push("该中转池暂无候选成员，无法形成有效中转");
      } else if (entryIds.length > 0) {
        const preflight = evaluatePooledPreflightForEntries({
          inventory,
          entryIds,
          members: pool.members,
          landing: selectedLanding,
          landingAddress: draft.advanced.landingAddress,
          ingressFamily: draft.advanced.ingressFamily,
        });
        const blockedEntries = preflight.filter((item) => item.compatibleCount === 0);
        if (blockedEntries.length > 0) {
          const sampleReason = blockedEntries[0].excludedReasons[0] ?? "没有结构兼容的中转成员";
          reasons.push(`对部分已选入口无兼容成员（${sampleReason}）`);
        }
      }

      const readyCount = pool.members.filter((m) => !m.drained && !m.nodeSuspended && m.runtimeReady).length;
      const memberNames = pool.members.map((m) => names.get(m.nodeId) ?? m.nodeId).join("、");
      notes.push(`成员：${memberNames || "无"}（${readyCount}/${pool.members.length} 当前在线就绪）`);
      notes.push("复用现有池不会修改该池成员");

      return {
        id: pool.id,
        name: pool.name,
        eligible: reasons.length === 0,
        alreadyAdded,
        reasons,
        notes,
        pool,
      };
    })
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.name.localeCompare(b.name));
}

export function evaluateRelayMemberCandidates(
  inventory: Inventory,
  names: Map<string, string>,
  draft: RouteCanvasDraft,
  now: number,
  relayHostAddresses?: ReadonlyMap<string, RelayHostAddresses>,
): CandidateCardItem[] {
  const { retiredIds } = activeEndpointSet(inventory);
  const selectedEntrySet = new Set(draft.rows.map((row) => row.entryId));
  const addedMemberIds = new Set(draft.newPool.members.map((m) => m.nodeId));
  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  const selectedLanding = draft.egressId ? runtimesById.get(draft.egressId) : undefined;
  const landings = inventory.runtimes.filter((rt) => rt.role === "landing");

  return landings
    .map((rt): CandidateCardItem => {
      const name = names.get(rt.id) ?? rt.id;
      const alreadyAdded = addedMemberIds.has(rt.id);
      const reasons: string[] = [];
      const notes: string[] = [];

      if (!isRelayPoolCandidateRuntime(rt)) {
        reasons.push("缺少已登记证书，不能作为中转池成员");
      }
      if (retiredIds.has(rt.id)) {
        reasons.push("该节点已退役");
      }
      if (selectedEntrySet.has(rt.id)) {
        reasons.push("与当前入口组中的入口同身份，无法作为自身中转");
      }
      if (draft.egressId && rt.id === draft.egressId) {
        reasons.push("与已选固定出口同身份，会被后端自动排除");
      }
      if (alreadyAdded) {
        reasons.push("已加入当前新建中转池草稿");
      }

      const addresses = relayHostAddresses?.get(rt.id);
      const defaultMember = buildDefaultRelayPoolMember(rt, addresses);
      const needsAddressChoice = defaultMember && addresses && (
        (addresses.ipv4.length > 1 && (!defaultMember.ingressIpv4 || !defaultMember.egressIpv4)) ||
        (addresses.ipv6.length > 1 && (!defaultMember.ingressIpv6 || !defaultMember.egressIpv6))
      );
      if (reasons.length === 0 && defaultMember && draft.rows.length > 0) {
        const preflight = evaluatePooledPreflightForEntries({
          inventory,
          entryIds: draft.rows.map((row) => row.entryId),
          members: [defaultMember],
          landing: selectedLanding,
          landingAddress: draft.advanced.landingAddress,
          ingressFamily: draft.advanced.ingressFamily,
        });
        const allBlocked = preflight.every((item) => item.compatibleCount === 0);
        if (allBlocked && !needsAddressChoice && preflight[0]?.excludedReasons[0]) {
          reasons.push(preflight[0].excludedReasons[0]);
        }
      }

      if (needsAddressChoice) {
        notes.push("加入后可在地址设置中选择节点公网地址");
      } else if (defaultMember && !defaultMember.ingressIpv4 && !defaultMember.ingressIpv6) {
        notes.push("缺少公网入站地址");
      }
      if (!rt.runtimeReady) {
        notes.push("配置可选 · 节点当前未就绪（保存后待回执生效）");
      }
      if (isSuspensionActive(inventory.availability?.nodes[rt.id], now)) {
        notes.push("节点当前处于临时暂停状态");
      }
      if (rt.occupiedPort24000?.length) {
        notes.push("端口 24000 存在待切窗占用");
      }

      return {
        id: rt.id,
        name,
        eligible: reasons.length === 0,
        alreadyAdded,
        reasons,
        notes,
        runtime: rt,
      };
    })
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.name.localeCompare(b.name));
}

export function evaluateLandingCandidates(
  inventory: Inventory,
  names: Map<string, string>,
  draft: RouteCanvasDraft,
  now: number,
): CandidateCardItem[] {
  const { retiredIds } = activeEndpointSet(inventory);
  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  const selectedEntryIds = draft.rows.map((row) => row.entryId);
  const selectedEntrySet = new Set(selectedEntryIds);
  const selectedEntries = selectedEntryIds
    .map((id) => runtimesById.get(id))
    .filter((rt): rt is Runtime => Boolean(rt));
  const poolMembers = activePoolMembersForDraft(inventory, draft);
  const landings = inventory.runtimes.filter((rt) => rt.role === "landing");

  return landings
    .map((rt): CandidateCardItem => {
      const name = names.get(rt.id) ?? rt.id;
      const alreadyAdded = draft.egressId === rt.id;
      const reasons: string[] = [];
      const notes: string[] = [];

      if (selectedEntryIds.length === 0) {
        reasons.push("请先回到第 1 步「入口组」添加至少 1 个入口");
      }
      if (selectedEntrySet.has(rt.id)) {
        reasons.push("固定出口不能与所选入口同节点");
      }
      if (retiredIds.has(rt.id)) {
        reasons.push("该落地节点已退役");
      }

      if (selectedEntryIds.length > 0 && reasons.length === 0) {
        if (draft.relayMode === "direct") {
          const missingEntries = selectedEntries
            .filter((entry) => !entry.peers.includes(rt.id))
            .map((entry) => names.get(entry.id) ?? entry.id);
          if (missingEntries.length > 0) {
            reasons.push(`以下入口尚未获得落地授权（${missingEntries.join("、")}；可移出未授权入口，或点击中间「添加中转」改建三跳代理）`);
          }
        } else if (poolMembers.length > 0) {
          const preflight = evaluatePooledPreflightForEntries({
            inventory,
            entryIds: selectedEntryIds,
            members: poolMembers,
            landing: rt,
            landingAddress: draft.advanced.landingAddress,
            ingressFamily: draft.advanced.ingressFamily,
          });
          const blocked = preflight.filter((item) => item.compatibleCount === 0);
          if (blocked.length > 0) {
            const firstReason = blocked[0].excludedReasons[0] ?? "中转池成员与此固定出口不兼容";
            reasons.push(`与当前中转池无法组成三跳代理（${firstReason}）`);
          }
        }
      }

      if (rt.egressIp) {
        notes.push(`默认出口 ${rt.egressIp}`);
      }
      if (!rt.runtimeReady) {
        notes.push("配置可选 · 节点当前未就绪（保存后待回执生效）");
      }
      if (isSuspensionActive(inventory.availability?.nodes[rt.id], now)) {
        notes.push("节点当前处于临时暂停状态");
      }
      if (draft.relayMode !== "direct" && rt.occupiedPort24000?.length) {
        notes.push("端口 24000 待切窗（可在中转池高级管理切窗）");
      }

      return {
        id: rt.id,
        name,
        eligible: reasons.length === 0,
        alreadyAdded,
        reasons,
        notes,
        runtime: rt,
      };
    })
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.name.localeCompare(b.name));
}

export function validateRouteCanvasDraft(
  inventory: Inventory,
  names: Map<string, string>,
  draft: RouteCanvasDraft,
  now: number,
  busy = false,
): RouteCanvasValidation {
  const blockingErrors: string[] = [];
  const runtimeNotices: string[] = [];
  const nodeName = (id: string) => names.get(id) ?? id;
  const runtimesById = new Map(inventory.runtimes.map((rt) => [rt.id, rt]));
  const { retiredIds, activeIds, hasEndpoints } = activeEndpointSet(inventory);

  if (inventory.state !== "owned") {
    blockingErrors.push(describeNonOwnedState(inventory.state).shortReason);
  }
  if (busy) {
    blockingErrors.push("控制端正在执行同步或保存操作，请等待当前操作完成。");
  }

  const account = inventory.accounts.find((item) => item.account.id === draft.accountId);
  const accountLabel = account ? accountDisplayLabel(inventory.accounts, account.account.id) : "";
  if (!draft.accountId || !account) {
    blockingErrors.push("请选择新线路所属的账户。");
  } else if (!account.account.plan.enabled) {
    runtimeNotices.push(`账户「${accountLabel}」当前处于停用状态：控制端可保存线路，但策略生效前不会放行流量。`);
  }

  const partialProgress = hasSavedProgress(draft);
  const savedRouteCount = draft.rows.filter((row) => row.status === "saved").length;
  const pendingRows = draft.rows.filter((row) => row.status !== "saved");
  const pendingRouteCount = pendingRows.length;
  const rowsToValidate = partialProgress ? pendingRows : draft.rows;

  const entryIds = draft.rows.map((row) => row.entryId);
  if (entryIds.length === 0) {
    blockingErrors.push("请先在入口组中添加至少 1 个入口节点。");
  }

  const duplicateEntryCheck = new Set<string>();
  for (const entryId of entryIds) {
    if (duplicateEntryCheck.has(entryId)) {
      blockingErrors.push(`入口「${nodeName(entryId)}」在入口组中重复，请移除重复项。`);
    } else {
      duplicateEntryCheck.add(entryId);
    }
  }

  const pendingEntryIds = new Set<string>();
  const selectedEntries: Runtime[] = [];
  for (const row of rowsToValidate) {
    const entryId = row.entryId;
    if (pendingEntryIds.has(entryId)) continue;
    pendingEntryIds.add(entryId);
    const rt = runtimesById.get(entryId);
    if (!rt || rt.role !== "entry") {
      blockingErrors.push(`入口「${nodeName(entryId)}」已不在当前已登记入口清单中。`);
      continue;
    }
    selectedEntries.push(rt);
    if (retiredIds.has(entryId) || (hasEndpoints && !activeIds.has(entryId))) {
      blockingErrors.push(`入口「${nodeName(entryId)}」已退役或缺少活跃端点登记。`);
    }
    if (account && !entryAuthorizedForAccount(account, entryId)) {
      blockingErrors.push(`账户「${accountLabel}」未开通入口「${nodeName(entryId)}」的基础凭证。`);
    }
    if (draft.relayMode !== "direct" && !rt.relayPoolCapable) {
      blockingErrors.push(`入口「${nodeName(entryId)}」尚未上报中转池能力。请移除此入口或改为双跳代理。`);
    }
    if (!rt.runtimeReady) {
      runtimeNotices.push(`入口「${nodeName(entryId)}」配置符合条件，但节点当前未上报就绪回执。`);
    }
    if (isSuspensionActive(inventory.availability?.nodes[entryId], now)) {
      runtimeNotices.push(`入口「${nodeName(entryId)}」当前处于临时暂停状态，恢复前不会实际生效。`);
    }
  }

  let relayLabel = "双跳代理";
  let willCreateNewPool = false;
  let activeMembers: readonly (RelayPoolMember | RelayPoolMemberView)[] = [];

  if (draft.relayMode === "existing-pool") {
    const pool = (inventory.relayPools ?? []).find((item) => item.id === draft.existingPoolId);
    if (!pool) {
      blockingErrors.push("请选择有效的中转池，或点击「改为双跳代理」后再保存。");
      relayLabel = "三跳代理 · 待选择中转池";
    } else {
      relayLabel = `三跳代理 · 复用「${pool.name}」`;
      activeMembers = pool.members;
      if (pool.members.length === 0) {
        blockingErrors.push(`中转池「${pool.name}」暂无候选成员，请先选择有成员的中转池或新建草稿池。`);
      } else {
        const usableMembers = pool.members.filter((m) => !m.drained && !retiredIds.has(m.nodeId));
        if (usableMembers.length === 0) {
          blockingErrors.push(`中转池「${pool.name}」的所有成员均已排空或退役，当前无法承接新线路。`);
        } else {
          const onlineMembers = usableMembers.filter((m) => !m.nodeSuspended && m.runtimeReady);
          if (onlineMembers.length === 0) {
            runtimeNotices.push(`中转池「${pool.name}」配置符合条件，但当前 0/${pool.members.length} 个成员在线就绪，节点恢复前线路暂无法承载流量。`);
          }
        }
      }
    }
  } else if (draft.relayMode === "new-pool") {
    willCreateNewPool = !draft.newPool.createdPoolId;
    const poolName = draft.newPool.name.trim() || draft.newPool.id.trim() || "未命名中转池";
    if (draft.newPool.createdPoolId) {
      const livePool = (inventory.relayPools ?? []).find((p) => p.id === draft.newPool.createdPoolId);
      if (!livePool) {
        relayLabel = `三跳代理 · 新建的中转池「${poolName}」已不存在`;
        blockingErrors.push(`已新建的中转池「${poolName}」（${draft.newPool.createdPoolId}）在最新控制端清单中已不存在，已阻止继续提交待保存线路。`);
      } else {
        relayLabel = `三跳代理 · 已创建「${livePool.name}」（${livePool.members.length} 个成员）`;
        activeMembers = livePool.members;
        if (livePool.members.length === 0) {
          blockingErrors.push(`已新建的中转池「${livePool.name}」在最新控制端清单中成员为空，已阻止继续提交待保存线路。`);
        } else {
          const usableMembers = livePool.members.filter((m) => !m.drained && !retiredIds.has(m.nodeId));
          if (usableMembers.length === 0) {
            blockingErrors.push(`已新建的中转池「${livePool.name}」的所有成员均已排空或退役，已阻止继续提交待保存线路。`);
          } else {
            const onlineMembers = usableMembers.filter((m) => !m.nodeSuspended && m.runtimeReady);
            if (onlineMembers.length === 0) {
              runtimeNotices.push(`中转池「${livePool.name}」配置符合条件，但当前 0/${livePool.members.length} 个成员在线就绪，节点恢复前线路暂无法承载流量。`);
            }
          }
        }
      }
    } else {
      relayLabel = `三跳代理 · 将新建「${poolName}」（${draft.newPool.members.length} 个成员）`;
      activeMembers = draft.newPool.members;
      if (draft.newPool.members.length === 0) {
        blockingErrors.push("请添加至少一个符合条件的中继节点，或点击「改为双跳代理」后再保存。");
      } else {
        const poolErr = validatePoolDraft({
          id: draft.newPool.id,
          name: draft.newPool.name,
          strategy: {
            expected: draft.newPool.expected,
            maxRttMs: draft.newPool.maxRttMs,
            tolerance: draft.newPool.tolerance,
          },
          members: draft.newPool.members,
        });
        if (poolErr) {
          blockingErrors.push(`新建中转池草稿未通过校验：${poolErr}`);
        }
        if ((inventory.relayPools ?? []).some((p) => p.id === draft.newPool.id.trim())) {
          blockingErrors.push(`中转池 ID「${draft.newPool.id.trim()}」已存在，请修改新池 ID 或改选「复用已有中转池」。`);
        }
        for (const member of draft.newPool.members) {
          const mRt = runtimesById.get(member.nodeId);
          if (!isRelayPoolCandidateRuntime(mRt) || retiredIds.has(member.nodeId)) {
            blockingErrors.push(`草稿中转成员「${nodeName(member.nodeId)}」不是有效的已登记落地/证书节点。`);
          } else if (!mRt.runtimeReady) {
            runtimeNotices.push(`草稿中转成员「${nodeName(member.nodeId)}」配置符合条件，但节点当前未上报就绪回执。`);
          }
        }
      }
    }
  }

  const landing = draft.egressId ? runtimesById.get(draft.egressId) : undefined;
  if (!draft.egressId || !landing || landing.role !== "landing") {
    blockingErrors.push("请选择 1 个固定出口落地节点。");
  } else {
    if (retiredIds.has(landing.id)) {
      blockingErrors.push(`固定出口「${nodeName(landing.id)}」已退役，请更换其他落地节点。`);
    }
    if (pendingEntryIds.has(landing.id) || (!partialProgress && duplicateEntryCheck.has(landing.id))) {
      blockingErrors.push(`固定出口「${nodeName(landing.id)}」与所选入口同节点，请重新选择。`);
    }
    if (draft.relayMode === "direct") {
      const unauthorizedEntries = selectedEntries
        .filter((entry) => !entry.peers.includes(landing.id))
        .map((entry) => nodeName(entry.id));
      if (unauthorizedEntries.length > 0) {
        blockingErrors.push(`固定落地「${nodeName(landing.id)}」的授权缺少入口 ${unauthorizedEntries.join("、")}。`);
      }
    }
    if (!landing.runtimeReady) {
      runtimeNotices.push(`固定出口「${nodeName(landing.id)}」配置符合条件，但节点当前未上报就绪回执。`);
    }
    if (isSuspensionActive(inventory.availability?.nodes[landing.id], now)) {
      runtimeNotices.push(`固定出口「${nodeName(landing.id)}」当前处于临时暂停状态，恢复前不会实际生效。`);
    }
    if (draft.relayMode !== "direct" && landing.occupiedPort24000?.length) {
      runtimeNotices.push(`固定出口「${nodeName(landing.id)}」的端口 24000 存在单用户占用，保存后仍需完成 24000 切窗才会放通三跳流量。`);
    }
  }

  // Advanced field syntax validation (pooled only)
  if (draft.relayMode !== "direct") {
    if (draft.advanced.routeName.trim() && !isValidDisplayName(draft.advanced.routeName.trim())) {
      blockingErrors.push("线路备注名格式无效（不能包含换行或控制字符，且不超过 512 字符）。");
    }
    if (draft.advanced.landingAddress.trim() && !isPlausibleIpLiteral(draft.advanced.landingAddress)) {
      blockingErrors.push("落地连接地址必须是合法的 IPv4 或 IPv6 字面地址（留空由控制端自动选择）。");
    }
    if (draft.advanced.expectedExit.trim() && !isPlausibleIpLiteral(draft.advanced.expectedExit)) {
      blockingErrors.push("期望出口 IP 必须是合法的 IPv4 或 IPv6 字面地址（或留空）。");
    }
    if (draft.advanced.egressIp.trim() && !isPlausibleIpLiteral(draft.advanced.egressIp)) {
      blockingErrors.push("指定出口源 IP 必须是合法的 IPv4 或 IPv6 字面地址（或留空）。");
    }
  }

  // Definite pooled compatibility preflight (identity exclusion + drained + definite address family mismatch)
  let pooledPreflight: EntryPooledPreflight[] = [];
  if (draft.relayMode !== "direct" && landing && activeMembers.length > 0 && selectedEntries.length > 0) {
    const nonRetiredMembers = activeMembers.filter((m) => !retiredIds.has(m.nodeId));
    pooledPreflight = evaluatePooledPreflightForEntries({
      inventory,
      entryIds: selectedEntries.map((e) => e.id),
      members: nonRetiredMembers,
      landing,
      landingAddress: draft.advanced.landingAddress,
      ingressFamily: draft.advanced.ingressFamily,
    });
    for (const check of pooledPreflight) {
      if (check.compatibleCount === 0) {
        const detail = check.excludedReasons.join("；") || "无可用结构兼容成员";
        blockingErrors.push(
          `入口「${nodeName(check.entryId)}」经当前中转池到「${nodeName(landing.id)}」预检无可用候选（${detail}）。`,
        );
      } else if (check.compatibleCount < check.totalMembers) {
        runtimeNotices.push(
          `入口「${nodeName(check.entryId)}」有 ${check.compatibleCount}/${check.totalMembers} 个中转成员符合身份与地址族预检（其余 ${check.totalMembers - check.compatibleCount} 个将被跳过：${check.excludedReasons.join("；")}）。`,
        );
      }
    }
  }

  return {
    valid: blockingErrors.length === 0,
    blockingErrors,
    runtimeNotices,
    pooledPreflight,
    summary: {
      accountName: account ? accountLabel : "未选择账户",
      entryNames: entryIds.map(nodeName),
      relayLabel,
      landingName: landing ? nodeName(landing.id) : "未选择固定出口",
      willCreateNewPool,
      totalRouteCount: draft.rows.length,
      savedRouteCount,
      pendingRouteCount,
    },
  };
}

export function buildRouteCreatePayload(
  draft: RouteCanvasDraft,
  row: PlannedRouteRow,
  expectedRevision: string,
  resolvedPoolId: string,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: row.routeId,
    accountId: draft.accountId,
    entryId: row.entryId,
    egressId: draft.egressId,
    enabled: true,
    hideNative: draft.advanced.hideNative,
    expectedRevision,
  };
  if (draft.advanced.udp) payload.udp = true;
  if (draft.relayMode !== "direct") {
    payload.relayPoolId = resolvedPoolId;
    if (draft.advanced.landingAddress.trim()) payload.landingAddress = draft.advanced.landingAddress.trim();
    if (draft.advanced.expectedExit.trim()) payload.expectedExit = draft.advanced.expectedExit.trim();
    if (draft.advanced.egressIp.trim()) payload.egressIp = draft.advanced.egressIp.trim();
    if (draft.advanced.ingressFamily !== "auto") payload.ingressFamily = draft.advanced.ingressFamily;
    if (draft.advanced.routeName.trim()) payload.name = draft.advanced.routeName.trim();
  }
  return payload;
}

function poolMatchesDraft(existing: RelayPoolView, draftPool: DraftNewPool): boolean {
  if (existing.id !== draftPool.id.trim()) return false;
  if (existing.name.trim() !== draftPool.name.trim()) return false;
  if (existing.strategy.expected !== draftPool.expected || existing.strategy.maxRttMs !== draftPool.maxRttMs) {
    return false;
  }
  const wantTolerance = Number.isFinite(draftPool.tolerance) && draftPool.tolerance > 0 ? draftPool.tolerance : 0;
  const gotTolerance = existing.strategy.tolerance ?? 0;
  if (Math.abs(gotTolerance - wantTolerance) > 1e-9) return false;
  if (existing.members.length !== draftPool.members.length) return false;
  return existing.members.every((existingMember, idx) => {
    const a = normalizeRelayPoolMember(existingMember);
    const b = normalizeRelayPoolMember(draftPool.members[idx]);
    return (
      a.nodeId === b.nodeId &&
      a.certificateId === b.certificateId &&
      (a.ingressIpv4 ?? "") === (b.ingressIpv4 ?? "") &&
      (a.ingressIpv6 ?? "") === (b.ingressIpv6 ?? "") &&
      (a.egressIpv4 ?? "") === (b.egressIpv4 ?? "") &&
      (a.egressIpv6 ?? "") === (b.egressIpv6 ?? "") &&
      Boolean(a.drained) === Boolean(b.drained)
    );
  });
}

function routeMatchesPlannedRow(
  existing: Route,
  draft: RouteCanvasDraft,
  row: PlannedRouteRow,
  resolvedPoolId: string,
): boolean {
  if (
    existing.id !== row.routeId ||
    existing.accountId !== draft.accountId ||
    existing.entryId !== row.entryId ||
    existing.egressId !== draft.egressId ||
    (existing.relayPoolId ?? "") !== (draft.relayMode === "direct" ? "" : resolvedPoolId) ||
    !existing.enabled ||
    Boolean(existing.udp) !== Boolean(draft.advanced.udp) ||
    Boolean(existing.hideNative) !== Boolean(draft.advanced.hideNative)
  ) {
    return false;
  }
  if (draft.relayMode !== "direct") {
    const wantLandingAddr = draft.advanced.landingAddress.trim();
    if (wantLandingAddr && (existing.landingAddress ?? "") !== wantLandingAddr) return false;
    const wantExpectedExit = draft.advanced.expectedExit.trim();
    if (wantExpectedExit && (existing.expectedExit ?? "") !== wantExpectedExit) return false;
    const wantEgressIp = draft.advanced.egressIp.trim();
    if (wantEgressIp && (existing.egressIp ?? "") !== wantEgressIp) return false;
    if (draft.advanced.ingressFamily !== "auto" && (existing.ingressFamily ?? "") !== draft.advanced.ingressFamily) {
      return false;
    }
    const wantRouteName = draft.advanced.routeName.trim();
    if (wantRouteName && (existing.name ?? "") !== wantRouteName) return false;
  }
  return true;
}

function reconcileRoutesFromInventory(
  workingDraft: RouteCanvasDraft,
  freshInventory: Inventory,
  resolvedPoolId: string,
): { newlyReconciled: number; hasConflict: boolean } {
  let newlyReconciled = 0;
  let hasConflict = false;
  for (const candidate of workingDraft.rows) {
    if (candidate.status === "saved") continue;
    const matched = freshInventory.routes.find((item) => item.id === candidate.routeId);
    if (!matched) continue;
    if (routeMatchesPlannedRow(matched, workingDraft, candidate, resolvedPoolId)) {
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

export async function executeRouteCanvasSave(params: {
  draft: RouteCanvasDraft;
  session: SaveSessionState;
  inventory: Inventory;
  names?: Map<string, string>;
  now?: number;
  executeOp: <T>(operation: string, body: unknown) => Promise<T>;
  reloadInventory: () => Promise<Inventory>;
  onUpdate: (nextDraft: RouteCanvasDraft, nextSession: SaveSessionState) => void;
}): Promise<{ draft: RouteCanvasDraft; session: SaveSessionState }> {
  const names = params.names ?? new Map<string, string>();
  const now = params.now ?? Date.now();
  let workingDraft: RouteCanvasDraft = {
    ...params.draft,
    newPool: { ...params.draft.newPool, members: [...params.draft.newPool.members] },
    rows: params.draft.rows.map((row) => ({ ...row })),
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
        newPool: { ...workingDraft.newPool, members: [...workingDraft.newPool.members] },
        rows: workingDraft.rows.map((row) => ({ ...row })),
      },
      { ...workingSession },
    );
  };

  const baselineAccountRevision =
    workingSession.lastKnownAccountRevision ??
    latestInventory.accounts.find((a) => a.account.id === workingDraft.accountId)?.account.desiredRevision;
  const priorWriteAttempted = Boolean(
    workingSession.needsReconcile ||
      hasSavedProgress(workingDraft) ||
      workingDraft.newPool.attemptedCreate ||
      workingDraft.rows.some((r) => r.status === "failed" || r.status === "reconciled-conflict"),
  );

  // Step 0: ALWAYS read fresh business inventory before issuing the first write on every
  // confirm or retry, so external pool/authorization/landing changes (even without an account
  // revision change) are caught before writing, while preserving CAS revision checks.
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

  if (workingDraft.relayMode === "new-pool" && !workingDraft.newPool.createdPoolId) {
    const trimmedId = workingDraft.newPool.id.trim();
    const found = (latestInventory.relayPools ?? []).find((pool) => pool.id === trimmedId);
    if (found) {
      if (workingDraft.newPool.attemptedCreate && poolMatchesDraft(found, workingDraft.newPool)) {
        workingDraft.newPool.status = "created";
        workingDraft.newPool.createdPoolId = found.id;
        workingDraft.newPool.createdRevision = found.revision;
        workingDraft.newPool.error = undefined;
      } else {
        workingDraft.newPool.status = "conflict";
        workingDraft.newPool.error = `最新清单发现同名中转池「${trimmedId}」已存在或与本次草稿不一致，已停止覆盖，请更换新池 ID 或改选复用。`;
        workingSession = {
          ...workingSession,
          phase: "partial",
          summaryMessage: workingDraft.newPool.error,
        };
        commitProgress();
        return { draft: workingDraft, session: workingSession };
      }
    }
  }

  let newlyReconciled = 0;
  if (priorWriteAttempted) {
    const preResolvedPoolId =
      workingDraft.relayMode === "direct"
        ? ""
        : workingDraft.relayMode === "existing-pool"
          ? workingDraft.existingPoolId
          : workingDraft.newPool.createdPoolId || "";
    if (workingDraft.relayMode === "direct" || preResolvedPoolId) {
      const rec = reconcileRoutesFromInventory(workingDraft, latestInventory, preResolvedPoolId);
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
  }

  const freshAccount = latestInventory.accounts.find((a) => a.account.id === workingDraft.accountId);
  if (freshAccount && baselineAccountRevision) {
    const expectedAfterReconcile = (BigInt(baselineAccountRevision) + BigInt(newlyReconciled)).toString();
    if (
      freshAccount.account.desiredRevision !== expectedAfterReconcile &&
      workingSession.acknowledgedExternalRevision !== freshAccount.account.desiredRevision
    ) {
      workingSession = {
        ...workingSession,
        phase: "partial",
        externalRevisionConflict: {
          expectedRevision: expectedAfterReconcile,
          actualRevision: freshAccount.account.desiredRevision,
        },
        summaryMessage: `读取最新清单检测到账户修订已由其他操作变更为 R${freshAccount.account.desiredRevision}（预期 R${expectedAfterReconcile}）；请核对并勾选确认后再继续，不会覆盖他人更改。`,
      };
      commitProgress();
      return { draft: workingDraft, session: workingSession };
    }
    workingSession.externalRevisionConflict = undefined;
    workingSession.lastKnownAccountRevision = freshAccount.account.desiredRevision;
  }

  if (workingDraft.rows.length > 0 && workingDraft.rows.every((r) => r.status === "saved")) {
    workingSession = {
      phase: "done",
      needsReconcile: false,
      lastKnownAccountRevision: freshAccount?.account.desiredRevision ?? baselineAccountRevision,
      summaryMessage: `回读确认全部 ${workingDraft.rows.length} 条线路均已由控制端接受保存；节点应用回执与真实线路生效仍须分别核验。`,
    };
    commitProgress();
    return { draft: workingDraft, session: workingSession };
  }

  // If a previous failure flagged an external revision conflict and the account vanished or moved again, require ack.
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

  // Re-validate all remaining pending items against the freshly loaded inventory (including live pool,
  // account entry authorization, and landing validity) before issuing ANY pool or route write.
  const liveValidation = validateRouteCanvasDraft(latestInventory, names, workingDraft, now, false);
  if (!liveValidation.valid) {
    workingSession = {
      ...workingSession,
      phase: "partial",
      summaryMessage: `最新清单校验未通过，已阻止继续保存：${liveValidation.blockingErrors[0]}`,
    };
    commitProgress();
    return { draft: workingDraft, session: workingSession };
  }

  workingSession.phase = "saving";
  workingSession.summaryMessage = "正在按顺序提交配置至控制端…";
  commitProgress();

  // Step 1: Create new draft pool FIRST (only if relayMode === "new-pool" and not already created)
  if (workingDraft.relayMode === "new-pool" && !workingDraft.newPool.createdPoolId) {
    const trimmedId = workingDraft.newPool.id.trim();
    const preExisting = (latestInventory.relayPools ?? []).find((pool) => pool.id === trimmedId);
    if (preExisting) {
      workingDraft.newPool.status = "conflict";
      workingDraft.newPool.error = `中转池 ID「${trimmedId}」已存在，可能由其他操作创建；请修改 ID 或改选复用该池，不会覆盖已有配置。`;
      workingSession = {
        ...workingSession,
        phase: "partial",
        summaryMessage: workingDraft.newPool.error,
      };
      commitProgress();
      return { draft: workingDraft, session: workingSession };
    }

    workingDraft.newPool.status = "saving";
    workingDraft.newPool.attemptedCreate = true;
    workingDraft.newPool.error = undefined;
    commitProgress();

    try {
      const poolPayload = buildRelayPoolChangePayload({
        id: trimmedId,
        name: workingDraft.newPool.name.trim(),
        revision: "0",
        expectedRevision: "0",
        strategy: {
          expected: workingDraft.newPool.expected,
          maxRttMs: workingDraft.newPool.maxRttMs,
          tolerance: workingDraft.newPool.tolerance,
        },
        members: workingDraft.newPool.members,
      });
      const res = await params.executeOp<RelayPoolChangeResult>("relay-pools", poolPayload);
      workingDraft.newPool.status = "created";
      workingDraft.newPool.createdPoolId = res.poolId || trimmedId;
      workingDraft.newPool.createdRevision = res.revision || "1";
      workingDraft.newPool.error = undefined;
      commitProgress();
    } catch (failure) {
      const errMsg = failure instanceof Error ? failure.message : "新建中转池未确认";
      workingSession = {
        ...workingSession,
        phase: "reconciling",
        summaryMessage: "新建中转池响应不确定，正在回读控制端清单核对状态…",
      };
      commitProgress();
      try {
        latestInventory = await params.reloadInventory();
        const found = (latestInventory.relayPools ?? []).find((pool) => pool.id === trimmedId);
        if (found && poolMatchesDraft(found, workingDraft.newPool)) {
          workingDraft.newPool.status = "created";
          workingDraft.newPool.createdPoolId = found.id;
          workingDraft.newPool.createdRevision = found.revision;
          workingDraft.newPool.error = undefined;
          workingSession = {
            ...workingSession,
            phase: "partial",
            needsReconcile: false,
            summaryMessage: `响应虽不确定，但回读确认新中转池「${found.name}」配置完全一致且已创建；线路尚未提交，点击「仅重试待保存项」即可直接创建线路（不会重复建池）。`,
          };
        } else if (found) {
          workingDraft.newPool.status = "conflict";
          workingDraft.newPool.error = `回读发现同名中转池「${trimmedId}」与本次草稿配置不同，已停止保存以防覆盖其他操作者。`;
          workingSession = {
            ...workingSession,
            phase: "partial",
            needsReconcile: false,
            summaryMessage: workingDraft.newPool.error,
          };
        } else {
          workingDraft.newPool.status = "failed";
          workingDraft.newPool.error = errMsg;
          workingSession = {
            ...workingSession,
            phase: "partial",
            needsReconcile: false,
            summaryMessage: `新建中转池失败（${errMsg}）；已停止后续线路写入，请检查后重试。`,
          };
        }
      } catch (reloadErr) {
        workingDraft.newPool.status = "failed";
        workingDraft.newPool.error = errMsg;
        workingSession = {
          ...workingSession,
          phase: "partial",
          needsReconcile: true,
          reconcileError: reloadErr instanceof Error ? reloadErr.message : "回读业务清单失败",
          summaryMessage: `新建中转池未确认（${errMsg}），且状态回读失败；下次重试将先重新回读确认是否已建池，避免重复创建或误覆盖。`,
        };
      }
      commitProgress();
      return { draft: workingDraft, session: workingSession };
    }
  }

  // Resolve target pool ID (never downgrade relayed draft to direct)
  const resolvedPoolId =
    workingDraft.relayMode === "direct"
      ? ""
      : workingDraft.relayMode === "existing-pool"
        ? workingDraft.existingPoolId
        : workingDraft.newPool.createdPoolId || "";
  if (workingDraft.relayMode !== "direct" && !resolvedPoolId) {
    workingSession = {
      ...workingSession,
      phase: "partial",
      summaryMessage: "请完成三跳代理的中转池配置后再保存。",
    };
    commitProgress();
    return { draft: workingDraft, session: workingSession };
  }

  // Step 2: Sequentially save pending routes, chaining AccountChangeResult.desiredRevision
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

  let currentExpectedRevision = initialAccount.account.desiredRevision;
  workingSession.lastKnownAccountRevision = currentExpectedRevision;

  for (let idx = 0; idx < workingDraft.rows.length; idx++) {
    const row = workingDraft.rows[idx];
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
      const payload = buildRouteCreatePayload(workingDraft, row, currentExpectedRevision, resolvedPoolId);
      const result = await params.executeOp<AccountChangeResult>("routes", payload);
      // Never fabricate desiredRevision + 1 when the response omits desiredRevision;
      // treat missing desiredRevision as uncertain, reconcile from business inventory, and stop continuing.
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
      // Immediately stop subsequent writes and reconcile against fresh business inventory
      workingSession = {
        ...workingSession,
        phase: "reconciling",
        lastKnownAccountRevision: currentExpectedRevision,
        summaryMessage: "写入中断或响应不完整，已停止后续线路提交，正在回读业务清单核对已完成项…",
      };
      commitProgress();

      try {
        latestInventory = await params.reloadInventory();
        const { newlyReconciled, hasConflict } = reconcileRoutesFromInventory(
          workingDraft,
          latestInventory,
          resolvedPoolId,
        );
        const expectedAfterReconcile = (BigInt(currentExpectedRevision) + BigInt(newlyReconciled)).toString();
        const freshAccount = latestInventory.accounts.find((a) => a.account.id === workingDraft.accountId);
        let externalConflict: ExternalRevisionConflict | undefined;
        if (freshAccount && freshAccount.account.desiredRevision !== expectedAfterReconcile) {
          externalConflict = {
            expectedRevision: expectedAfterReconcile,
            actualRevision: freshAccount.account.desiredRevision,
          };
        }

        const savedCount = workingDraft.rows.filter((r) => r.status === "saved").length;
        const pendingCount = workingDraft.rows.length - savedCount;
        if (pendingCount === 0 && !hasConflict) {
          workingSession = {
            phase: "done",
            needsReconcile: false,
            lastKnownAccountRevision: freshAccount?.account.desiredRevision ?? expectedAfterReconcile,
            summaryMessage: `回读业务清单确认全部 ${savedCount} 条线路已由控制端接受保存；节点应用回执与真实线路生效仍须分别核验。`,
          };
        } else {
          workingSession = {
            phase: "partial",
            needsReconcile: false,
            lastKnownAccountRevision: freshAccount?.account.desiredRevision ?? expectedAfterReconcile,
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
        const savedCount = workingDraft.rows.filter((r) => r.status === "saved").length;
        const pendingCount = workingDraft.rows.length - savedCount;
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

  // All planned rows succeeded; best-effort refresh inventory so RouteWorkspace shows all new routes immediately.
  let postSaveRefreshError: string | undefined;
  try {
    await params.reloadInventory();
  } catch (err) {
    // Saved routes are already confirmed by AccountChangeResult; refresh failure does not undo them.
    postSaveRefreshError = err instanceof Error ? err.message : "读取最新列表状态失败";
  }

  const savedCount = workingDraft.rows.length;
  const anyReconciling = workingDraft.rows.some(
    (r) => r.controlState === "reconciling" || (r.pendingEntries?.length ?? 0) > 0,
  );
  workingSession = {
    phase: "done",
    needsReconcile: false,
    refreshError: postSaveRefreshError,
    lastKnownAccountRevision: currentExpectedRevision,
    summaryMessage: postSaveRefreshError
      ? `控制端已接受保存 ${savedCount} 条线路${workingDraft.relayMode === "new-pool" ? `并新建中转池「${workingDraft.newPool.name.trim()}」` : ""}，但界面列表状态暂未更新（${postSaveRefreshError}）；请点击「刷新状态」同步（不会重复写入）。`
      : `控制端已接受保存 ${savedCount} 条线路${workingDraft.relayMode === "new-pool" ? `并新建中转池「${workingDraft.newPool.name.trim()}」` : ""}。${anyReconciling ? "相关节点正在同步配置，" : ""}控制端已接受不代表线路已进入订阅或客户端可用，请先查看线路状态与账户订阅发布结果。`,
  };
  commitProgress();
  return { draft: workingDraft, session: workingSession };
}

export function isValidPoolIdInput(value: string): boolean {
  return isValidIdentifier(value.trim());
}
