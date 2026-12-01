import { displayRegionFlag, knownRegionCode, regionName, siteRegionCode } from "@/lib/regions";
import { qualityHistory, type QualityRecord } from "./quality-model";
import type { Account, Inventory, Runtime, Suspension } from "./control-types";

// Expired suspensions retain the recovery barrier but no longer suspend a node.
export function isSuspensionActive(pause: Suspension | undefined, now: number) {
 if (!pause) return false;
 if (!pause.resumeAt || pause.resumeAt.startsWith("0001-")) return true;
 const resume = Date.parse(pause.resumeAt);
 return !Number.isFinite(resume) || resume > now;
}
export function amount(value: string) { return `${(Number(BigInt(value) / 1048576n) / 1024).toFixed(2)} GiB`; }
export function used(account: Account) { return account.usage.reduce((sum, item) => sum + BigInt(item.observed) - BigInt(item.baseline), BigInt(account.retiredUsageBytes ?? "0")).toString(); }
export function reported(value: string) {
 const at=Date.parse(value); if (!Number.isFinite(at) || value.startsWith("0001-")) return "尚无上报";
 const seconds=Math.max(0,(Date.now()-at)/1000);
 if(seconds<60)return "刚刚";
 if(seconds<3600)return `${Math.floor(seconds/60)} 分钟前`;
 if(seconds<86400)return `${Math.floor(seconds/3600)} 小时前`;
 return `${Math.floor(seconds/86400)} 天前`;
}
export const routeLabels: Record<string,string> = { verified: "当前验证通过", disabled: "已停用", "temporarily-suspended": "临时停用 · 延期验证", "policy-disabled": "配额或账户策略停用", unverified: "待验证 / 验证过期" };

const REPO_DOC_BASE = "https://github.com/petauron/glivela/blob/main/";

export function repoDocURL(path: string): string {
 return `${REPO_DOC_BASE}${path}`;
}

export type NonOwnedStateInfo = {
 title: string;
 detail: string;
 shortReason: string;
 docs: Array<{ label: string; path: string }>;
};

export function describeNonOwnedState(state: string): NonOwnedStateInfo {
 if (state === "empty") {
  return {
   title: "控制端尚未初始化业务数据（状态：empty）",
   detail:
    "应用已安装不等于业务已初始化；当前处于只读保护，面板不会自动初始化或覆盖已有数据。全新部署请停用控制端后离线执行 glivela initialize-business → activate-controller → enroll-nodes；若从旧环境迁移，请按迁移文档完成导出、adopt-final 与控制器启用；完成后点击「刷新状态」。",
   shortReason: "控制端尚未初始化业务数据（状态：empty），完成初始化或迁移接管前仅可浏览，无法保存。",
   docs: [
    { label: "docs/fresh-install.md（全新初始化）", path: "docs/fresh-install.md" },
    { label: "tools/legacy-export/README.md（迁移接管）", path: "tools/legacy-export/README.md" },
   ],
  };
 }
 if (state === "awaiting-handover") {
  return {
   title: "已加载迁移暂存快照，等待完成离线数据接管（状态：awaiting-handover）",
   detail:
    "当前已读取迁移暂存快照，管理操作暂不可用且不会覆盖原环境数据。请确认旧写入方已停止，按迁移文档完成终态快照、adopt-final 与必要的 activate-controller / enroll-nodes，重启控制端后点击「刷新状态」。",
   shortReason: "控制端已加载迁移快照（状态：awaiting-handover），完成离线数据接管前仅可浏览，无法保存。",
   docs: [
    { label: "tools/legacy-export/README.md（迁移接管）", path: "tools/legacy-export/README.md" },
   ],
  };
 }
 if (state === "storage-unverified") {
  return {
   title: "控制端业务账本校验未通过（状态：storage-unverified）",
   detail:
    "为保护已有账户、凭据和账本不被损坏，当前禁止写入操作。请检查控制端存储密钥文件、状态目录与运行日志，按文档核对或从已验证加密备份恢复后再刷新状态。",
   shortReason: "控制端业务账本校验未通过（状态：storage-unverified），核对或恢复前禁止写入。",
   docs: [
    { label: "docs/controller-ledger-storage.md（账本存储与恢复）", path: "docs/controller-ledger-storage.md" },
    { label: "docs/controller-safety.md（控制端保护说明）", path: "docs/controller-safety.md" },
   ],
  };
 }
 return {
  title: `当前状态：${state}（尚未确认业务数据归属）`,
  detail:
   "管理操作暂不可用，面板不会自动初始化或覆盖已有数据。全新部署请按初始化文档完成离线初始化；迁移部署请按迁移文档完成离线接管；完成后点击「刷新状态」。",
  shortReason: `当前控制端状态为「${state}」，未确认业务归属前仅可浏览，无法保存。`,
  docs: [
   { label: "docs/fresh-install.md（全新初始化）", path: "docs/fresh-install.md" },
   { label: "tools/legacy-export/README.md（迁移接管）", path: "tools/legacy-export/README.md" },
  ],
 };
}

export type PhysicalHostGroup = {
 id: string;
 runtimes: Runtime[];
 entryRuntime?: Runtime;
 landingRuntime?: Runtime;
};

export type PhysicalHostStatus = {
 kind: "ready" | "partial" | "pending" | "paused";
 label: string;
 tone: "good" | "warning" | "muted";
 pendingRoleCount: number;
 latestReportedAt: string;
};

// Build a verified entryId -> physical nodeId lookup from Reality endpoints.
// Prefer active (non-retired) endpoints when multiple records reference an entry.
export function buildEndpointNodeMap(
 endpoints: readonly { entryId: string; nodeId?: string; retired?: boolean }[] = [],
): Map<string, string> {
 const byEntry = new Map<string, string>();
 for (const endpoint of endpoints) {
  if (!endpoint.nodeId || endpoint.retired) continue;
  byEntry.set(endpoint.entryId, endpoint.nodeId);
 }
 for (const endpoint of endpoints) {
  if (!endpoint.nodeId || byEntry.has(endpoint.entryId)) continue;
  byEntry.set(endpoint.entryId, endpoint.nodeId);
 }
 return byEntry;
}

// Resolve a runtime's verified physical host identity strictly from explicit
// metadata: runtime.hostId -> verifiable entry endpoint.nodeId -> runtime.id.
// Never guess or merge by display name or IP address.
export function runtimePhysicalHostId(
 runtime: Pick<Runtime, "id" | "role" | "hostId">,
 endpointNodeByEntry?: ReadonlyMap<string, string>,
): string {
 if (runtime.hostId) return runtime.hostId;
 if (runtime.role === "entry") {
  const bound = endpointNodeByEntry?.get(runtime.id);
  if (bound) return bound;
 }
 return runtime.id;
}

export function groupRuntimesByPhysicalHost(
 inventory: Pick<Inventory, "runtimes" | "endpoints">,
): PhysicalHostGroup[] {
 const endpointNodes = buildEndpointNodeMap(inventory.endpoints);
 const groups = new Map<string, PhysicalHostGroup>();
 for (const runtime of inventory.runtimes) {
  const hostId = runtimePhysicalHostId(runtime, endpointNodes);
  let group = groups.get(hostId);
  if (!group) {
   group = { id: hostId, runtimes: [] };
   groups.set(hostId, group);
  }
  group.runtimes.push(runtime);
  if (runtime.role === "entry" && !group.entryRuntime) group.entryRuntime = runtime;
  else if (runtime.role === "landing" && !group.landingRuntime) group.landingRuntime = runtime;
 }
 return [...groups.values()];
}

export function summarizePhysicalHost(
 runtimes: readonly Runtime[],
 availability: Inventory["availability"],
 now: number,
): PhysicalHostStatus {
 let readyCount = 0;
 let pausedCount = 0;
 let latestReportedAt = runtimes[0]?.reportedAt ?? "";
 let latestReportedMs = Number.NEGATIVE_INFINITY;
 for (const runtime of runtimes) {
  const paused = isSuspensionActive(availability?.nodes[runtime.id], now);
  if (paused) pausedCount += 1;
  else if (runtime.runtimeReady) readyCount += 1;
  if (runtime.reportedAt && !runtime.reportedAt.startsWith("0001-")) {
   const parsed = Date.parse(runtime.reportedAt);
   if (Number.isFinite(parsed) && parsed > latestReportedMs) {
    latestReportedMs = parsed;
    latestReportedAt = runtime.reportedAt;
   }
  }
 }
 const total = runtimes.length;
 const pendingRoleCount = Math.max(0, total - readyCount - pausedCount);
 if (total > 0 && pausedCount === total) {
  return { kind: "paused", label: "已停用", tone: "muted", pendingRoleCount, latestReportedAt };
 }
 if (total > 0 && readyCount === total) {
  return { kind: "ready", label: "已应用", tone: "good", pendingRoleCount, latestReportedAt };
 }
 if (readyCount > 0) {
  return {
   kind: "partial",
   label: pendingRoleCount > 0 ? "部分待核验" : "部分已停用",
   tone: "warning",
   pendingRoleCount,
   latestReportedAt,
  };
 }
 return { kind: "pending", label: "待核验", tone: "warning", pendingRoleCount, latestReportedAt };
}

export function physicalHostDisplayName(
 hostId: string,
 runtimes: readonly Pick<Runtime, "id">[],
 names: ReadonlyMap<string, string>,
): string {
 const direct = names.get(hostId);
 if (direct) return direct;
 for (const runtime of runtimes) {
  const found = names.get(runtime.id);
  if (found) return found;
 }
 return hostId;
}

export function physicalHostRegion(
 hostId: string,
 runtimes: readonly Pick<Runtime, "id">[],
 regions?: ReadonlyMap<string, string>,
): string | undefined {
 if (!regions) return undefined;
 const direct = regions.get(hostId);
 if (direct) return direct;
 for (const runtime of runtimes) {
  const found = regions.get(runtime.id);
  if (found) return found;
 }
 return undefined;
}

// Entry runtime IDs identify application instances; node IDs identify hosts.
// Resolve the explicit binding before displaying a runtime or route name.
export function hostNames(
 inventory: {
  nodes: readonly { id: string; name: string; centerAgentId?: string }[];
  endpoints: readonly { entryId: string; nodeId: string; retired?: boolean }[];
  runtimes?: readonly { id: string; hostId?: string }[];
 },
 agents: readonly { id: string; name: string }[] = [],
) {
 const agentNames = new Map(agents.map(agent => [agent.id, agent.name]));
 const hosts = new Map(inventory.nodes.map(node => [node.id, agentNames.get(node.centerAgentId ?? node.id) ?? node.name]));
 const names = new Map(hosts);
 const endpointNodes = buildEndpointNodeMap(inventory.endpoints);
 for (const [entryId, nodeId] of endpointNodes) names.set(entryId, hosts.get(nodeId) ?? entryId);
 if (inventory.runtimes) {
  for (const runtime of inventory.runtimes) {
   if (runtime.hostId) {
    const resolved = hosts.get(runtime.hostId);
    if (resolved) names.set(runtime.id, resolved);
   }
  }
 }
 return names;
}

type RegionCandidate = {
 code: string;
 tier: number;
 checkedAtMs: number;
 ipv6: boolean;
 address: string;
};

function isBetterRegionCandidate(next: RegionCandidate, current: RegionCandidate | undefined): boolean {
 if (!current) return true;
 if (next.tier !== current.tier) return next.tier < current.tier;
 if (next.checkedAtMs !== current.checkedAtMs) return next.checkedAtMs > current.checkedAtMs;
 if (next.ipv6 !== current.ipv6) return !next.ipv6;
 return next.address.localeCompare(current.address) < 0;
}

// Resolve each node/runtime/entry ID to an ISO 3166-1 alpha-2 region code.
// Priority: Vastora site region first, falling back to non-historical/same-IP
// IPQuality exit report region; omit when unknown rather than guessing.
export function hostRegions(
 inventory: {
  nodes: readonly { id: string; name: string; centerAgentId?: string }[];
  endpoints: readonly { entryId: string; nodeId: string }[];
  runtimes: readonly { id: string; hostId?: string }[];
 },
 agents: readonly { id: string; name: string; siteId?: string }[] = [],
 sites: readonly { id: string; name: string }[] = [],
 qualityRecords: readonly QualityRecord[] = [],
): Map<string, string> {
 const siteRegions = new Map<string, string>();
 for (const site of sites) {
  const code = siteRegionCode(site);
  if (code) siteRegions.set(site.id, code);
 }
 const agentRegions = new Map<string, string>();
 for (const agent of agents) {
  if (!agent.siteId) continue;
  const code = siteRegions.get(agent.siteId);
  if (code) agentRegions.set(agent.id, code);
 }

 const hostRegion = new Map<string, string>();
 const knownNodeIds = new Set<string>();
 for (const node of inventory.nodes) {
  knownNodeIds.add(node.id);
  const code = agentRegions.get(node.centerAgentId ?? node.id);
  if (code) hostRegion.set(node.id, code);
 }
 for (const runtime of inventory.runtimes) {
  const hostId = runtime.hostId || runtime.id;
  if (hostRegion.has(hostId) || knownNodeIds.has(hostId)) continue;
  const code = agentRegions.get(hostId) ?? agentRegions.get(runtime.id);
  if (code) hostRegion.set(hostId, code);
 }

 const runtimeToHost = new Map<string, string>();
 for (const endpoint of inventory.endpoints) runtimeToHost.set(endpoint.entryId, endpoint.nodeId);
 for (const runtime of inventory.runtimes) {
  if (runtime.hostId) runtimeToHost.set(runtime.id, runtime.hostId);
 }

 const hostFallback = new Map<string, RegionCandidate>();
 const runtimeFallback = new Map<string, RegionCandidate>();
 const nodeFallback = new Map<string, RegionCandidate>();
 for (const record of qualityRecords) {
  const check = record.check;
  const code = knownRegionCode(check?.report?.regionCode);
  if (!check || !code || !record.target || check.historical || check.assessment.status === "ip_changed") {
   continue;
  }
  const parsed = check.checkedAt ? Date.parse(check.checkedAt) : Number.NaN;
  const candidate: RegionCandidate = {
   code,
   tier: qualityHistory(record) ? 1 : 0,
   checkedAtMs: Number.isFinite(parsed) ? parsed : 0,
   ipv6: record.address.includes(":"),
   address: record.address,
  };
  const runtimeId = record.target.runtimeId;
  const hostId = runtimeToHost.get(runtimeId) ?? runtimeToHost.get(record.nodeId) ?? record.nodeId;
  if (isBetterRegionCandidate(candidate, hostFallback.get(hostId))) hostFallback.set(hostId, candidate);
  if (isBetterRegionCandidate(candidate, runtimeFallback.get(runtimeId))) runtimeFallback.set(runtimeId, candidate);
  if (isBetterRegionCandidate(candidate, nodeFallback.get(record.nodeId))) nodeFallback.set(record.nodeId, candidate);
 }

 for (const [hostId, candidate] of hostFallback) {
  if (!hostRegion.has(hostId)) hostRegion.set(hostId, candidate.code);
 }

 const regions = new Map<string, string>(hostRegion);
 for (const endpoint of inventory.endpoints) {
  const code = hostRegion.get(endpoint.nodeId);
  if (code) regions.set(endpoint.entryId, code);
 }
 for (const runtime of inventory.runtimes) {
  const hostId = runtime.hostId || runtime.id;
  const code = hostRegion.get(hostId) ?? runtimeFallback.get(runtime.id)?.code;
  if (code && !regions.has(runtime.id)) regions.set(runtime.id, code);
 }
 for (const [nodeId, candidate] of nodeFallback) {
  if (!regions.has(nodeId)) regions.set(nodeId, candidate.code);
 }
 return regions;
}

export function formatNodeWithFlag(name: string, regionCode?: string): string {
 const flag = displayRegionFlag(regionCode);
 return flag ? `${flag} ${name}` : name;
}

export function nodeRegionSearchText(regionCode?: string): string {
 const code = knownRegionCode(regionCode);
 if (!code) return "";
 const localized = regionName(code, ["zh-CN"]);
 return localized && localized !== code ? `${code} ${localized}` : code;
}
