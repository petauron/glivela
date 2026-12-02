import type { IPQualityAssessment, IPQualityReport, IPQualityService } from "../ip-quality-types";

// Reports contain terminal ESC sequences that must be removed before display.
// eslint-disable-next-line no-control-regex
const ansiEscapePattern = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const serializedAnsiEscapePattern = /\\?x1b\[[0-?]*[ -/]*[@-~]/gi;

export function cleanIPQualityValue(value?: string) {
  return (value ?? "").replace(ansiEscapePattern, "").replace(serializedAnsiEscapePattern, "").replace(/\s+/g, " ").trim();
}

export type QualityBatchTarget = { nodeId: string; runtimeId: string; address: string };
export type QualityTarget = QualityBatchTarget & { available: boolean };
export type QualityBatchItem = QualityBatchTarget & { state: "queued" | "running" | "succeeded" | "failed" | "skipped"; error?: string };
export type QualityBatch = { id: string; createdAt: string; items: QualityBatchItem[] };
export type QualityBatchRequest = { id: string; previousId?: string; targets: QualityBatchTarget[]; onlyDue: boolean };
export const qualityTargetKey = (target: { nodeId: string; address: string }) => `${target.nodeId}/${target.address}`;
export const qualityBatchPending = (item: QualityBatchItem) => item.state === "queued" || item.state === "running";
export type QualityCheck = { nodeId: string; address: string; id: string; state: string; error?: string; report?: IPQualityReport; assessment: IPQualityAssessment; checkedAt?: string; updatedAt?: string; historical: boolean };
export type QualityResults = { targets: QualityTarget[]; checks: QualityCheck[]; batch?: QualityBatch; batchLimit?: number };
export type QualityRecord = { target?: QualityTarget; check?: QualityCheck; nodeId: string; address: string };
export const qualityStates: Record<string, string> = { pending: "等待节点领取", running: "检测中", succeeded: "已有结果", failed: "检测失败" };
export const qualityCategories = [
  { id: "streaming", label: "流媒体", services: [{ name: "Netflix", label: "Netflix" }, { name: "DisneyPlus", label: "Disney+" }, { name: "Youtube", label: "YouTube" }, { name: "AmazonPrimeVideo", label: "Prime Video" }] },
  { id: "ai", label: "AI", services: [{ name: "ChatGPT", label: "ChatGPT" }] },
  { id: "other", label: "其他", services: [{ name: "TikTok", label: "TikTok" }, { name: "Reddit", label: "Reddit" }] },
] as const;

export function qualityRecords(results?: QualityResults): QualityRecord[] {
  if (!results) return [];
  const checks = new Map(results.checks.map(check => [qualityTargetKey(check), check]));
  const targets = new Set(results.targets.map(target => qualityTargetKey(target)));
  return [
    ...results.targets.map(target => ({ target, check: checks.get(qualityTargetKey(target)), nodeId: target.nodeId, address: target.address })),
    ...results.checks.filter(check => !targets.has(qualityTargetKey(check))).map(check => ({ check, nodeId: check.nodeId, address: check.address })),
  ];
}

export function serviceResult(service?: IPQualityService) {
  const status = cleanIPQualityValue(service?.status).toLowerCase();
  if (status === "yes") return { label: "已解锁", tone: "good", unlocked: true };
  if (["org", "originals only", "nf.only"].includes(status)) return { label: "仅自制", tone: "warning", unlocked: false };
  if (["apponly", "webonly"].includes(status)) return { label: status === "apponly" ? "仅 APP" : "仅网页", tone: "warning", unlocked: false };
  if (["no", "block"].includes(status)) return { label: "未解锁", tone: "bad", unlocked: false };
  if (["failed", "fail", "error"].includes(status)) return { label: "检测失败", tone: "muted", unlocked: false };
  if (["", "null", "pending"].includes(status)) return { label: "待确认", tone: "muted", unlocked: false };
  // Keep unfamiliar provider results visible without inferring success or a ban.
  return { label: cleanIPQualityValue(service?.status), tone: "muted", unlocked: false };
}

export function unlockSummary(report?: IPQualityReport) {
  const count = qualityCategories.reduce((sum, category) => sum + category.services.filter(meta => serviceResult(report?.services.find(service => service.name === meta.name)).unlocked).length, 0);
  const total = qualityCategories.reduce((sum, category) => sum + category.services.length, 0);
  return { count, total, label: !report ? "未检测" : count === total ? "全部解锁" : count > 0 ? "部分解锁" : "尚无确认解锁" };
}

export function qualityHistory(record: QualityRecord) {
  const check = record.check;
  return !!check?.report && (!record.target || check.historical || check.state !== "succeeded" || check.assessment.status === "expired" || check.assessment.status === "ip_changed");
}

export type QualityFreshness = "unchecked" | "expired" | "failed" | "active" | "current";

export function qualityFreshness(record: QualityRecord, batch?: QualityBatchItem, batchCreatedAt?: string): QualityFreshness {
  if (batch && qualityBatchPending(batch)) return "active";
  const check = record.check;
  if (check?.state === "pending" || check?.state === "running") return "active";
  const updatedAt = Date.parse(check?.updatedAt ?? "");
  const batchFailed = batch?.state === "failed" && (!Number.isFinite(updatedAt) || updatedAt < Date.parse(batchCreatedAt ?? ""));
  if (batchFailed || check?.state === "failed") return "failed";
  if (!check?.report) return "unchecked";
  return qualityHistory(record) ? "expired" : "current";
}

export function qualityDue(freshness: QualityFreshness) {
  return freshness === "unchecked" || freshness === "expired" || freshness === "failed";
}
