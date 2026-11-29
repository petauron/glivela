import { displayRegionFlag, knownRegionCode, regionName, siteRegionCode } from "@/lib/regions";
import { qualityHistory, type QualityRecord } from "./quality-model";
import type { Account, Suspension } from "./control-types";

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

// Entry runtime IDs identify application instances; node IDs identify hosts.
// Resolve the explicit binding before displaying a runtime or route name.
export function hostNames(inventory: { nodes: { id: string; name: string; centerAgentId?: string }[]; endpoints: { entryId: string; nodeId: string }[] }, agents: { id: string; name: string }[] = []) {
 const agentNames = new Map(agents.map(agent => [agent.id, agent.name]));
 const hosts = new Map(inventory.nodes.map(node => [node.id, agentNames.get(node.centerAgentId ?? node.id) ?? node.name]));
 const names = new Map(hosts);
 for (const endpoint of inventory.endpoints) names.set(endpoint.entryId, hosts.get(endpoint.nodeId) ?? endpoint.entryId);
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
