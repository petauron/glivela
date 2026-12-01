import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { qualityBatchPending, qualityTargetKey, type QualityBatch, type QualityBatchRequest, type QualityBatchTarget } from "./quality-model";

export type QualityPlan = { targets: QualityBatchTarget[]; unavailable: number; onlyDue: boolean };
export type QualityConfirmation = { plan: QualityPlan; request: QualityBatchRequest; label: string; matchingIds: string[]; viewKey: string };

const reasons: Record<string, string> = {
  already_checking: "已有检测",
  already_current: "已有最新结果",
  target_changed: "节点或出口已变化",
  target_unavailable: "节点或检测程序暂不可用",
  quality_limit: "质量记录已达上限",
  timeout: "检测超时",
  docker_unavailable: "节点检测环境不可用",
  download_failed: "节点未能下载检测镜像",
  invalid_report: "检测报告无效",
  ip_changed: "实际出口 IP 已变化",
  interrupted: "检测已中断",
};

export function QualityBatchProgress({ batch, nodeCount, disabled, outletLabel, onRetry }: {
  batch: QualityBatch; nodeCount: number; disabled: boolean; outletLabel: (target: QualityBatchTarget) => string; onRetry: () => void;
}) {
  const queued = batch.items.filter(item => item.state === "queued").length;
  const running = batch.items.filter(item => item.state === "running").length;
  const succeeded = batch.items.filter(item => item.state === "succeeded").length;
  const failed = batch.items.filter(item => item.state === "failed");
  const skipped = batch.items.filter(item => item.state === "skipped");
  const done = batch.items.length - queued - running;
  const omissions = new Map<string, number>();
  for (const item of [...failed, ...skipped]) {
    const reason = reasons[item.error ?? ""] ?? "检测未完成";
    omissions.set(reason, (omissions.get(reason) ?? 0) + 1);
  }
  return <section className="gl-node-progress" aria-label="最近一批出口检测">
    <div className="gl-node-progress-line">
      <span role="status"><strong>{done < batch.items.length ? "检测进行中" : "本批检测完成"}</strong> · {nodeCount} 个节点 · {batch.items.length} 个出口 · 已处理 {done}/{batch.items.length}</span>
      {failed.length > 0 && !batch.items.some(qualityBatchPending) ? <Button variant="outline" size="sm" disabled={disabled} onClick={onRetry}>仅重试失败项（{failed.length}）</Button> : null}
    </div>
    <progress aria-label="批量检测完成出口数" value={done} max={batch.items.length}/>
    <div className="gl-node-progress-line gl-secondary">
      <span>排队 {queued} · 检测中 {running} · 成功 {succeeded} · 失败 {failed.length} · 跳过 {skipped.length}</span>
      {omissions.size > 0 ? <span>{Array.from(omissions, ([reason, count]) => `${reason} ${count}`).join(" · ")}</span> : null}
    </div>
    {omissions.size > 0 ? <details>
      <summary>失败与跳过详情</summary>
      <ul>{[...failed, ...skipped].map(item => <li key={qualityTargetKey(item)}>{outletLabel(item)} · {item.state === "failed" ? "失败" : "跳过"} · {reasons[item.error ?? ""] ?? "检测未完成"}</li>)}</ul>
    </details> : null}
  </section>;
}

export function QualityBatchConfirmation({ confirmation, nodeCount, busy, blocked, limit, error, standalone, onClose, onConfirm }: {
  confirmation: QualityConfirmation | undefined; nodeCount: number; busy: boolean; blocked: boolean; limit: number; error: string; standalone?: boolean;
  onClose: () => void; onConfirm: () => void;
}) {
  return <Sheet open={!!confirmation} onOpenChange={open => { if (!open && !busy) onClose(); }}>
    {confirmation ? <SheetContent className="gl-panel-sheet gl-node-confirmation" data-standalone={standalone || undefined}>
      <SheetHeader>
        <SheetTitle>{confirmation.label}</SheetTitle>
        <SheetDescription>一次检测会更新 IP 质量与服务解锁。任务排队后可离开本页。</SheetDescription>
      </SheetHeader>
      <div className="gl-dialog-body">
        <strong>{nodeCount} 个节点 · {confirmation.plan.targets.length} 个可检测出口</strong>
        {confirmation.plan.unavailable ? <p className="gl-secondary">另有 {confirmation.plan.unavailable} 个出口暂不可测。</p> : null}
        {confirmation.plan.targets.length > limit ? <p role="alert">每批最多 {limit} 个出口，请缩小范围。</p> : null}
        {error ? <p role="alert" className="gl-node-command-error">{error}</p> : null}
      </div>
      <SheetFooter className="gl-node-confirmation-actions">
        <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button disabled={busy || blocked || confirmation.plan.targets.length === 0 || confirmation.plan.targets.length > limit} onClick={onConfirm}>{busy ? "提交中…" : "开始检测"}</Button>
      </SheetFooter>
    </SheetContent> : null}
  </Sheet>;
}
