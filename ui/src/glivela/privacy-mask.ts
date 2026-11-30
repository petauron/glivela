import { buildEndpointNodeMap, runtimePhysicalHostId } from "./control-format";
import type { Inventory } from "./control-types";

export const PRIVACY_STORAGE_KEY = "glivela:privacy-mask";
export const PRIVACY_MASK_DOTS = "••••••";
export const PRIVACY_MASK_ID = "••••••••";
export const PRIVACY_MASK_SECRET = "••••••••••••••••";
export const PRIVACY_MASK_IPV4 = "•••.•••.•••.•••";
export const PRIVACY_MASK_IPV6 = "••••:••••:••••";
export const PRIVACY_MASK_DOMAIN = "••••••••";
export const PRIVACY_MASK_URL = "https://••••••••";

export type PrivacyMask = {
  masked: boolean;
  toggle: () => void;
  setMasked: (masked: boolean) => void;
  nodeName: (id: string, fallback?: string) => string;
  poolName: (id: string, fallback?: string) => string;
  landingGroupName: (id: string, fallback?: string) => string;
  accountName: (id: string, fallback?: string) => string;
  agentName: (id: string, fallback?: string) => string;
  routeCustomName: (name?: string) => string;
  subscriptionItemName: (name: string, index?: number) => string;
  ip: (value?: string) => string;
  addressPort: (address?: string, port?: number) => string;
  hostOrDomain: (value?: string) => string;
  url: (value?: string) => string;
  secret: (value?: string) => string;
  identifier: (value?: string) => string;
  text: (value?: string) => string;
  sanitizeMessage: (value?: string) => string;
  displayNames: (realNames: Map<string, string>) => Map<string, string>;
  displayInventory: (inventory: Inventory) => Inventory;
};

export function readPrivacyMaskPreference(): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    return window.localStorage.getItem(PRIVACY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writePrivacyMaskPreference(masked: boolean): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(PRIVACY_STORAGE_KEY, masked ? "1" : "0");
  } catch {
    // Ignore storage write failures in restricted browsing contexts.
  }
}

export function maskIpValue(value?: string): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  return trimmed.includes(":") ? PRIVACY_MASK_IPV6 : PRIVACY_MASK_IPV4;
}

export function maskAddressPortValue(address?: string, port?: number): string {
  const maskedIp = maskIpValue(address);
  if (!maskedIp) return "";
  return port != null ? `${maskedIp}:${port}` : maskedIp;
}

export function maskUrlValue(value?: string): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.protocol}//${PRIVACY_MASK_DOMAIN}`;
    }
  } catch {
    // Fall through to default masked URL representation.
  }
  return PRIVACY_MASK_URL;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const SAFE_DIAGNOSTIC_WORDS = new Set([
  "tcp", "udp", "tls", "ssl", "http", "https", "dns", "eof", "rtt", "mtu",
  "err", "error", "timeout", "reset", "refused", "closed", "dial", "read",
  "write", "ipv4", "ipv6", "xray", "node", "pool", "route", "entry", "exit",
  "relay", "proxy", "host", "port", "fail", "failed", "ok",
  "节点", "入口", "出口", "落地", "线路", "中转", "账户", "主机", "代理", "连接", "状态", "配置", "订阅",
]);

function isAsciiWordChar(ch: string): boolean {
  return /[a-zA-Z0-9_-]/.test(ch);
}

function hasNonAscii(value: string): boolean {
  return /[^\x00-\x7f]/.test(value);
}

function sanitizeDiagnosticString(value: string, sensitiveTokens: readonly string[]): string {
  let out = value;
  if (!out) return "";
  // Mask full URLs before host/IP patterns.
  out = out.replace(/https?:\/\/[^\s"'<>)]+/gi, (match) => maskUrlValue(match));
  // Mask bracketed IPv6 literals with optional port.
  out = out.replace(/\[[0-9a-fA-F:]{2,}\](?::\d+)?/g, (match) => {
    const portMatch = match.match(/\]:(\d+)$/);
    return portMatch ? `[${PRIVACY_MASK_IPV6}]:${portMatch[1]}` : `[${PRIVACY_MASK_IPV6}]`;
  });
  // Mask IPv4 literals with optional port.
  out = out.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, (match) => {
    const colon = match.lastIndexOf(":");
    return colon >= 0 ? `${PRIVACY_MASK_IPV4}${match.slice(colon)}` : PRIVACY_MASK_IPV4;
  });
  // Mask bare IPv6 literals (compressed :: forms including trailing/leading ::, or 4+ full hex groups; skips HH:MM:SS timestamps).
  out = out.replace(
    /(?<![0-9a-fA-F:])(?:(?:[0-9a-fA-F]{1,4}:){1,7}:(?:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4})*)?|::(?:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4})*)|(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4})(?![0-9a-fA-F:])/g,
    PRIVACY_MASK_IPV6,
  );
  // Mask domain-like hostnames (2+ labels with a letter TLD).
  out = out.replace(/\b(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,24}\b/g, PRIVACY_MASK_DOMAIN);
  for (const token of sensitiveTokens) {
    if (token.length < 2 || SAFE_DIAGNOSTIC_WORDS.has(token.toLocaleLowerCase())) continue;
    const asciiOnly = !hasNonAscii(token);
    if (asciiOnly && token.length === 2 && !/^[A-Z0-9_-]{2}$/.test(token)) continue;
    const prefix = isAsciiWordChar(token[0]) ? "(?<![a-zA-Z0-9_-])" : "";
    const suffix = isAsciiWordChar(token[token.length - 1]) ? "(?![a-zA-Z0-9_-])" : "";
    const flags = asciiOnly && token.length === 2 ? "g" : "gi";
    out = out.replace(new RegExp(`${prefix}${escapeRegExp(token)}${suffix}`, flags), PRIVACY_MASK_DOTS);
  }
  return out;
}

export type PrivacyIndex = {
  nodeLabels: Map<string, string>;
  poolLabels: Map<string, string>;
  landingGroupLabels: Map<string, string>;
  accountLabels: Map<string, string>;
  agentLabels: Map<string, string>;
  sensitiveTokens: string[];
};

export function buildPrivacyIndex(params: {
  inventory?: Inventory;
  realNames?: ReadonlyMap<string, string>;
  agents?: ReadonlyArray<{ id: string; name: string }>;
  qualityNodeIds?: ReadonlyArray<string>;
}): PrivacyIndex {
  const { inventory, realNames, agents = [], qualityNodeIds = [] } = params;

  const landingGroupIdSet = new Set<string>();
  for (const group of inventory?.landingGroups ?? []) {
    if (group.id) landingGroupIdSet.add(group.id);
  }
  for (const route of inventory?.routes ?? []) {
    if (route.landingGroup?.primaryGroupId) landingGroupIdSet.add(route.landingGroup.primaryGroupId);
    if (route.landingGroup?.ipv4GroupId) landingGroupIdSet.add(route.landingGroup.ipv4GroupId);
  }
  const landingGroupIds = [...landingGroupIdSet].sort((a, b) => a.localeCompare(b));
  const landingGroupLabels = new Map<string, string>();
  landingGroupIds.forEach((id, idx) => {
    landingGroupLabels.set(id, `落地组 ${idx + 1}`);
  });

  const poolIdSet = new Set<string>();
  for (const pool of inventory?.relayPools ?? []) {
    if (pool.id) poolIdSet.add(pool.id);
  }
  for (const route of inventory?.routes ?? []) {
    if (route.relayPoolId) poolIdSet.add(route.relayPoolId);
    if (route.pendingRelayPoolId) poolIdSet.add(route.pendingRelayPoolId);
  }
  const poolIds = [...poolIdSet].sort((a, b) => a.localeCompare(b));
  const poolLabels = new Map<string, string>();
  poolIds.forEach((id, idx) => {
    poolLabels.set(id, `中转池 ${idx + 1}`);
  });

  const accountIdSet = new Set<string>();
  for (const item of inventory?.accounts ?? []) {
    if (item.account.id) accountIdSet.add(item.account.id);
  }
  for (const route of inventory?.routes ?? []) {
    if (route.accountId) accountIdSet.add(route.accountId);
  }
  const accountIds = [...accountIdSet].sort((a, b) => a.localeCompare(b));
  const accountLabels = new Map<string, string>();
  accountIds.forEach((id, idx) => {
    accountLabels.set(id, `账户 ${idx + 1}`);
  });

  const agentIdSet = new Set<string>();
  for (const agent of agents) {
    if (agent.id) agentIdSet.add(agent.id);
  }
  const agentIds = [...agentIdSet].sort((a, b) => a.localeCompare(b));
  const agentLabels = new Map<string, string>();
  agentIds.forEach((id, idx) => {
    agentLabels.set(id, `主机 ${String(idx + 1).padStart(2, "0")}`);
  });

  // Group all node / runtime / endpoint identifiers by verified physical host ID.
  const endpointNodes = buildEndpointNodeMap(inventory?.endpoints);
  const runtimesById = new Map((inventory?.runtimes ?? []).map((rt) => [rt.id, rt]));
  const resolveHostId = (id: string): string => {
    const rt = runtimesById.get(id);
    if (rt) return runtimePhysicalHostId(rt, endpointNodes);
    return endpointNodes.get(id) ?? id;
  };

  const allNodeIds = new Set<string>();
  const recordNodeId = (id?: string) => {
    if (!id || landingGroupIdSet.has(id)) return;
    allNodeIds.add(id);
  };

  for (const node of inventory?.nodes ?? []) recordNodeId(node.id);
  for (const rt of inventory?.runtimes ?? []) {
    recordNodeId(rt.id);
    recordNodeId(rt.hostId);
  }
  for (const ep of inventory?.endpoints ?? []) {
    recordNodeId(ep.nodeId);
    recordNodeId(ep.entryId);
  }
  for (const item of inventory?.accounts ?? []) {
    for (const entryId of item.entryIds ?? []) recordNodeId(entryId);
  }
  for (const route of inventory?.routes ?? []) {
    recordNodeId(route.entryId);
    recordNodeId(route.egressId);
    recordNodeId(route.ipv4EgressId);
    recordNodeId(route.relayId);
  }
  for (const pool of inventory?.relayPools ?? []) {
    for (const member of pool.members) recordNodeId(member.nodeId);
    for (const entryId of pool.revocation?.pendingEntries ?? []) recordNodeId(entryId);
    for (const landingId of pool.revocation?.pendingLandings ?? []) recordNodeId(landingId);
  }
  for (const group of inventory?.landingGroups ?? []) {
    for (const member of group.members) recordNodeId(member.nodeId);
  }
  for (const cutover of inventory?.socketCutovers ?? []) {
    recordNodeId(cutover.targetNodeId);
    for (const entryId of cutover.consumerEntryIds) recordNodeId(entryId);
    for (const entryId of cutover.pendingEntries) recordNodeId(entryId);
  }
  for (const id of realNames?.keys() ?? []) recordNodeId(id);
  for (const id of qualityNodeIds) recordNodeId(id);

  const aliasesByHost = new Map<string, Set<string>>();
  for (const id of allNodeIds) {
    const hostId = resolveHostId(id);
    if (landingGroupIdSet.has(hostId)) continue;
    let aliases = aliasesByHost.get(hostId);
    if (!aliases) {
      aliases = new Set<string>([hostId]);
      aliasesByHost.set(hostId, aliases);
    }
    aliases.add(id);
  }

  const hostIds = [...aliasesByHost.keys()].sort((a, b) => a.localeCompare(b));
  const nodeLabels = new Map<string, string>();
  hostIds.forEach((hostId, idx) => {
    const label = `节点 ${String(idx + 1).padStart(2, "0")}`;
    nodeLabels.set(hostId, label);
    for (const alias of aliasesByHost.get(hostId) ?? []) {
      nodeLabels.set(alias, label);
    }
  });

  const tokenSet = new Set<string>();
  const addToken = (value?: string) => {
    const trimmed = value?.trim() ?? "";
    if (trimmed.length >= 2) tokenSet.add(trimmed);
  };
  for (const value of realNames?.values() ?? []) addToken(value);
  for (const node of inventory?.nodes ?? []) {
    addToken(node.id);
    addToken(node.name);
  }
  for (const ep of inventory?.endpoints ?? []) {
    addToken(ep.entryId);
    addToken(ep.name);
  }
  for (const route of inventory?.routes ?? []) {
    addToken(route.id);
    addToken(route.name);
  }
  for (const pool of inventory?.relayPools ?? []) {
    addToken(pool.id);
    addToken(pool.name);
  }
  for (const group of inventory?.landingGroups ?? []) {
    addToken(group.id);
    addToken(group.name);
  }
  for (const item of inventory?.accounts ?? []) {
    addToken(item.account.id);
    addToken(item.account.displayName);
  }
  for (const agent of agents) addToken(agent.name);

  const sensitiveTokens = [...tokenSet].sort((a, b) => b.length - a.length);

  return {
    nodeLabels,
    poolLabels,
    landingGroupLabels,
    accountLabels,
    agentLabels,
    sensitiveTokens,
  };
}

export function createPrivacyMask(params: {
  masked: boolean;
  toggle: () => void;
  setMasked: (masked: boolean) => void;
  index: PrivacyIndex;
}): PrivacyMask {
  const { masked, toggle, setMasked, index } = params;

  const nodeName = (id: string, fallback?: string): string => {
    if (!masked) return fallback ?? id;
    if (!id) return "";
    return index.nodeLabels.get(id) ?? index.landingGroupLabels.get(id) ?? "节点 •••";
  };

  const poolName = (id: string, fallback?: string): string => {
    if (!masked) return fallback ?? id;
    if (!id) return "";
    return index.poolLabels.get(id) ?? "中转池 •••";
  };

  const landingGroupName = (id: string, fallback?: string): string => {
    if (!masked) return fallback ?? id;
    if (!id) return "";
    return index.landingGroupLabels.get(id) ?? "落地组 •••";
  };

  const accountName = (id: string, fallback?: string): string => {
    if (!masked) return fallback ?? id;
    if (!id) return "";
    return index.accountLabels.get(id) ?? "账户 •••";
  };

  const agentName = (id: string, fallback?: string): string => {
    if (!masked) return fallback ?? id;
    if (!id) return "";
    return index.agentLabels.get(id) ?? "主机 •••";
  };

  const routeCustomName = (name?: string): string => {
    if (!name) return "";
    return masked ? PRIVACY_MASK_DOTS : name;
  };

  const subscriptionItemName = (name: string, indexNum?: number): string => {
    if (!masked) return name;
    return indexNum != null ? `代理 ${String(indexNum + 1).padStart(2, "0")} · ${PRIVACY_MASK_DOTS}` : PRIVACY_MASK_DOTS;
  };

  const ip = (value?: string): string => {
    if (!value) return "";
    return masked ? maskIpValue(value) : value;
  };

  const addressPort = (address?: string, port?: number): string => {
    if (!address) return "";
    if (!masked) return port != null ? `${address}:${port}` : address;
    return maskAddressPortValue(address, port);
  };

  const hostOrDomain = (value?: string): string => {
    if (!value) return "";
    return masked ? PRIVACY_MASK_DOMAIN : value;
  };

  const url = (value?: string): string => {
    if (!value) return "";
    return masked ? maskUrlValue(value) : value;
  };

  const secret = (value?: string): string => {
    if (!value) return "";
    return masked ? PRIVACY_MASK_SECRET : value;
  };

  const identifier = (value?: string): string => {
    if (!value) return "";
    return masked ? PRIVACY_MASK_ID : value;
  };

  const text = (value?: string): string => {
    if (!value) return "";
    return masked ? PRIVACY_MASK_DOTS : value;
  };

  const sanitizeMessage = (value?: string): string => {
    if (!value) return "";
    return masked ? sanitizeDiagnosticString(value, index.sensitiveTokens) : value;
  };

  const displayNames = (realNames: Map<string, string>): Map<string, string> => {
    if (!masked) return realNames;
    const next = new Map<string, string>();
    for (const [id, label] of index.nodeLabels) next.set(id, label);
    for (const [id, label] of index.landingGroupLabels) {
      if (!next.has(id)) next.set(id, label);
    }
    for (const id of realNames.keys()) {
      if (!next.has(id)) next.set(id, nodeName(id));
    }
    return next;
  };

  const displayInventory = (inventory: Inventory): Inventory => {
    if (!masked) return inventory;
    return {
      ...inventory,
      accounts: inventory.accounts.map((item) => ({
        ...item,
        account: {
          ...item.account,
          displayName: accountName(item.account.id, item.account.displayName),
        },
      })),
      nodes: inventory.nodes.map((node) => ({
        ...node,
        name: nodeName(node.id, node.name),
      })),
      endpoints: inventory.endpoints.map((endpoint) => ({
        ...endpoint,
        name: nodeName(endpoint.entryId, endpoint.name),
      })),
      routes: inventory.routes.map((route) => ({
        ...route,
        name: route.name ? routeCustomName(route.name) : route.name,
      })),
      relayPools: inventory.relayPools?.map((pool) => ({
        ...pool,
        name: poolName(pool.id, pool.name),
      })),
      landingGroups: inventory.landingGroups?.map((group) => ({
        ...group,
        name: landingGroupName(group.id, group.name),
      })),
    };
  };

  return {
    masked,
    toggle,
    setMasked,
    nodeName,
    poolName,
    landingGroupName,
    accountName,
    agentName,
    routeCustomName,
    subscriptionItemName,
    ip,
    addressPort,
    hostOrDomain,
    url,
    secret,
    identifier,
    text,
    sanitizeMessage,
    displayNames,
    displayInventory,
  };
}

const EMPTY_INDEX: PrivacyIndex = {
  nodeLabels: new Map(),
  poolLabels: new Map(),
  landingGroupLabels: new Map(),
  accountLabels: new Map(),
  agentLabels: new Map(),
  sensitiveTokens: [],
};

export const UNMASKED_PRIVACY: PrivacyMask = createPrivacyMask({
  masked: false,
  toggle: () => {},
  setMasked: () => {},
  index: EMPTY_INDEX,
});
