import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { SelectControl } from "@/components/SelectControl";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { regionName, siteRegionCode } from "@/lib/regions";
import { AssessmentBadge } from "@/views/IPAssessment";
import { NetworkCell, type NetworkControl } from "./NetworkOptimization";
import { NodeEgress } from "./NodeEgress";
import { NodeLabel } from "./NodeLabel";
import {
  describeNonOwnedState,
  formatNodeWithFlag,
  groupRuntimesByPhysicalHost,
  isSuspensionActive,
  nodeRegionSearchText,
  physicalHostDisplayName,
  physicalHostRegion,
  repoDocURL,
  reported,
  summarizePhysicalHost,
} from "./control-format";
import { QualityRecordDetails, UnlockSummary, type QualityControl } from "./IPQuality";
import {
  qualityBatchPending, qualityDue, qualityFreshness, qualityHistory, qualityStates, qualityTargetKey, serviceResult, unlockSummary,
  type QualityBatchTarget, type QualityFreshness, type QualityRecord,
} from "./quality-model";
import { QualityBatchConfirmation, QualityBatchProgress, type QualityConfirmation, type QualityPlan } from "./NodeQualityBatch";
import type { Inventory, Runtime } from "./control-types";
import { relatedRoutesForHost } from "./node-routes";
import { usePrivacy } from "./PrivacyContext";

const columns = 7;
const pageSize = 50;
const emptyFilters = { query: "", region: "all", role: "all", freshness: "all", purpose: "all", order: "name" };
const range = (values: number[]) => Math.min(...values) === Math.max(...values) ? String(Math.min(...values)) : `${Math.min(...values)}–${Math.max(...values)}`;
const family = (address: string) => address.includes(":") ? "IPv6" : "IPv4";

function newBatchId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

type Props = {
  now?: number;
  standalone?: boolean;
  pendingHostIds?: ReadonlySet<string>;
  onClearHostFilter?: () => void;
  onOpenHostRoutes?: (hostId: string) => void;
  onEgressSaved: () => Promise<void>;
  onRefresh?: () => void;
  inventory: Inventory;
  names: Map<string, string>;
  regions?: Map<string, string>;
  agents?: { id: string; name: string; siteId?: string }[];
  sites?: { id: string; name: string }[];
  onBind?: (nodeId: string, expectedAgentId: string, agentId: string) => Promise<boolean>;
  quality: QualityControl;
  network: NetworkControl;
  disabled: boolean;
  onNetwork: (id: string) => void;
  onPause: (id: string) => void;
  onRetire: (id: string) => void;
  onRetireReturnedEntry?: (id: string, confirmation: string, confirmHostReturned: boolean) => Promise<boolean>;
  onRetireLanding?: (id: string, confirmation: string, confirmHostReturned: boolean) => Promise<boolean>;
};

type Outlet = { record: QualityRecord; freshness: QualityFreshness; role?: Runtime["role"] };
type OverviewNode = { id: string; name: string; region?: string; runtimes: Runtime[]; outlets: Outlet[] };

function planQuality(outlets: Outlet[], onlyDue: boolean): QualityPlan {
  const targets: QualityBatchTarget[] = [];
  let unavailable = 0;
  for (const {record: {target}, freshness} of outlets) {
    if (!target || freshness === "active" || (onlyDue && !qualityDue(freshness))) continue;
    if (target.available) {
      const {nodeId, runtimeId, address} = target;
      targets.push({nodeId, runtimeId, address});
    } else {
      unavailable++;
    }
  }
  return {targets, unavailable, onlyDue};
}

function qualitySummary(node: OverviewNode) {
  const reports = node.outlets.filter(({record}) => record.check?.report);
  const current = reports.filter(({record, freshness}) => freshness === "current" && !qualityHistory(record));
  const displayed = current.length > 0 ? current : reports;
  const scores = displayed.flatMap(({record}) => {
    const assessment = record.check?.assessment;
    return assessment?.score != null && assessment.status !== "ip_changed" ? [assessment.score] : [];
  });
  const unlocks = displayed.map(({record}) => unlockSummary(record.check?.report));
  return { current, scores, unlocks, historical: current.length === 0 && reports.length > 0 };
}

function outletMatches(outlet: Outlet, role: string, freshness: string) {
  if (!outlet.record.target || (role !== "all" && outlet.role !== role)) return false;
  if (freshness === "all") return true;
  if (freshness === "due") return qualityDue(outlet.freshness);
  if (freshness === "unavailable") return !outlet.record.target.available;
  return outlet.freshness === freshness;
}

export function NodeWorkspace(props: Props) {
  const privacy = usePrivacy();
  const {inventory, names, quality} = props;
  const now = props.now ?? Date.now();
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focusedId, setFocusedId] = useState<string>();
  const [confirmation, setConfirmation] = useState<QualityConfirmation>();
  const [heldView, setHeldView] = useState<{ batchId: string; viewKey: string; ids: string[] }>();
  const [commandError, setCommandError] = useState("");
  const drawerTrigger = useRef<HTMLButtonElement | null>(null);
  const batch = quality.results?.batch;
  const batchId = batch?.id;
  const activeBatch = !!batch?.items.some(qualityBatchPending);
  const batchLimit = quality.results?.batchLimit ?? 0;
  const actionDisabled = props.disabled || quality.busy || activeBatch || !batchLimit;
  const pendingOnly = props.pendingHostIds !== undefined;
  const inHostFilter = (node: OverviewNode) => !props.pendingHostIds || props.pendingHostIds.has(node.id);
  const openHostRoutes = props.onOpenHostRoutes;
  const rows = useMemo(() => {
    const hosts = groupRuntimesByPhysicalHost(inventory);
    const outlets = new Map<string, Outlet[]>();
    const hostByRuntime = new Map(hosts.flatMap(host => host.runtimes.map(runtime => [runtime.id, {hostId: host.id, role: runtime.role}] as const)));
    const batchByKey = new Map(batch?.items.map(item => [qualityTargetKey(item), item]));
    for (const record of quality.records) {
      const owner = record.target && hostByRuntime.get(record.target.runtimeId);
      const hostId = owner ? owner.hostId : record.target ? "" : record.nodeId;
      if (!hostId) continue;
      const item = batchByKey.get(qualityTargetKey(record));
      const currentItem = item?.runtimeId === record.target?.runtimeId ? item : undefined;
      const outlet: Outlet = {record, freshness: qualityFreshness(record, currentItem, batch?.createdAt), role: owner ? owner.role : undefined};
      const current = outlets.get(hostId);
      if (current) current.push(outlet);
      else outlets.set(hostId, [outlet]);
    }
    return hosts.map(({id, runtimes}) => {
      const name = physicalHostDisplayName(id, runtimes, names);
      return {
        id, runtimes, name: privacy.masked ? privacy.nodeName(id, name) : name,
        region: physicalHostRegion(id, runtimes, props.regions),
        outlets: (outlets.get(id) ?? []).sort((a, b) => family(a.record.address).localeCompare(family(b.record.address)) || a.record.address.localeCompare(b.record.address)),
      };
    });
  }, [inventory, names, props.regions, privacy, quality.records, batch]);

  const runtimeOwners = new Map(rows.flatMap(row => row.runtimes.map(runtime => [runtime.id, row.id] as const)));
  const countOwners = (targets: QualityBatchTarget[]) => new Set(targets.map(target => runtimeOwners.get(target.runtimeId) ?? target.nodeId)).size;
  const rowMap = new Map(rows.map(row => [row.id, row]));
  const focused = focusedId ? rowMap.get(focusedId) : undefined;
  const ready = (node: Runtime) => node.runtimeReady && !isSuspensionActive(inventory.availability?.nodes[node.id], now);
  const search = filters.query.trim().toLocaleLowerCase();
  const matchesNodeText = (node: OverviewNode) => `${node.name} ${nodeRegionSearchText(node.region)}`.toLocaleLowerCase().includes(search);
  const matchesOutletText = (outlet: Outlet) => !privacy.masked && outlet.record.address.toLocaleLowerCase().includes(search);
  const matchOutlet = (node: OverviewNode, outlet: Outlet) => (matchesNodeText(node) || matchesOutletText(outlet)) &&
    outletMatches(outlet, filters.role, filters.freshness);
  const availableRegions = Array.from(new Set(rows.flatMap(row => row.region ? [row.region] : [])))
    .map(value => ({value, label: regionName(value, ["zh-CN"])}))
    .sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
  const matchedByFilter = rows.filter(node => {
    if (!inHostFilter(node)) return false;
    if (!matchesNodeText(node) && !node.outlets.some(matchesOutletText)) return false;
    if (filters.region !== "all" && node.region !== filters.region) return false;
    if (filters.role !== "all" && !node.runtimes.some(runtime => runtime.role === filters.role)) return false;
    if (filters.freshness !== "all" && !node.outlets.some(outlet => matchOutlet(node, outlet))) return false;
    if (filters.purpose === "all") return true;
    return node.outlets.some(({record, freshness, role}) => {
      if (!record.target || !node.runtimes.some(runtime => runtime.id === record.target?.runtimeId && ready(runtime)) ||
        (filters.role !== "all" && role !== filters.role) || freshness !== "current" || !record.check?.report) return false;
      if (filters.purpose === "residential") return record.check.assessment.ipType === "residential";
      const required = filters.purpose === "streaming" ? ["Netflix", "DisneyPlus"] : ["ChatGPT"];
      return required.every(name => serviceResult(record.check?.report?.services.find(service => service.name === name)).unlocked);
    });
  });
  if (filters.order === "quality") {
    const byScore = new Map(matchedByFilter.map(row => {
      const {historical, scores} = qualitySummary(row);
      return [row.id, !historical && scores.length ? Math.min(...scores) : -1] as const;
    }));
    matchedByFilter.sort((a, b) => (byScore.get(b.id) ?? -1) - (byScore.get(a.id) ?? -1) || a.name.localeCompare(b.name, "zh-CN"));
  } else {
    matchedByFilter.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }
  const viewKey = JSON.stringify({ filters, pendingOnly });
  const holdingRows = !!heldView && heldView.viewKey === viewKey && heldView.batchId === batchId;
  const matching = holdingRows ? heldView.ids.flatMap(id => rowMap.get(id) ?? []) : matchedByFilter;
  const pages = Math.max(1, Math.ceil(matching.length / pageSize));
  const activePage = Math.min(page, pages);
  const visible = matching.slice((activePage - 1) * pageSize, activePage * pageSize);
  const selectable = visible.filter(node => node.outlets.some(outlet => outlet.record.target)).map(node => node.id);
  const chosen = rows.filter(node => selected.has(node.id) && inHostFilter(node));
  const chosenCount = chosen.length;
  const filteredOutlets = chosenCount ? [] : matchedByFilter.flatMap(node => node.outlets.filter(outlet => matchOutlet(node, outlet)));
  const plan = chosenCount
    ? planQuality(chosen.flatMap(node => node.outlets), false)
    : planQuality(filteredOutlets, true);
  const retestPlan = chosenCount ? undefined : planQuality(filteredOutlets, false);
  const hasFilters = pendingOnly || !!filters.query || filters.region !== "all" || filters.role !== "all" || filters.freshness !== "all" || filters.purpose !== "all";

  useEffect(() => {
    if (pendingOnly) setFilters(previous => ({ ...emptyFilters, order: previous.order }));
    setHeldView(undefined);
    setSelected(new Set());
    setPage(1);
  }, [pendingOnly]);

  useEffect(() => {
    if (!confirmation || !batchId || batchId !== confirmation.request.id) return;
    setHeldView({batchId, viewKey: confirmation.viewKey, ids: confirmation.matchingIds});
    setConfirmation(undefined);
    setSelected(new Set());
  }, [batchId, confirmation]);

  const changeFilters = (next: Partial<typeof emptyFilters>) => {
    setFilters(previous => ({...previous, ...next}));
    setHeldView(undefined);
    setSelected(new Set());
    setPage(1);
  };
  const resetFilters = () => {
    changeFilters({ ...emptyFilters, order: filters.order });
    props.onClearHostFilter?.();
  };
  const toggle = (ids: string[], value: boolean) => setSelected(previous => {
    const next = new Set(previous);
    for (const id of ids) {
      if (value) next.add(id);
      else next.delete(id);
    }
    return next;
  });
  const begin = (next: QualityPlan, label: string) => {
    setCommandError("");
    setConfirmation({
      plan: next, label, matchingIds: matching.map(node => node.id), viewKey,
      request: { id: newBatchId(), previousId: batch?.id, targets: next.targets, onlyDue: next.onlyDue },
    });
  };
  const submit = async () => {
    if (!confirmation || actionDisabled) return;
    setCommandError("");
    if (!(await quality.startBatch(confirmation.request))) {
      setCommandError("提交未确认。可重试本次提交，或关闭后核对最新进度。");
    }
  };
  const retry = () => {
    const failed = new Map(batch?.items.filter(item => item.state === "failed").map(item => [qualityTargetKey(item), item.runtimeId]));
    const outlets = rows.flatMap(row => row.outlets).filter(({record}) => record.target && failed.get(qualityTargetKey(record)) === record.target.runtimeId);
    const retryPlan = planQuality(outlets, false);
    // Disappeared targets are no longer authorized even if their previous job failed.
    const matched = outlets.filter(({record}) => record.target).length;
    begin({...retryPlan, unavailable: retryPlan.unavailable + failed.size - matched}, "仅重试失败项");
  };
  const selectedOnPage = selectable.filter(id => selected.has(id)).length;
  return <div className="gl-primary gl-node-overview">
    <div className="gl-toolbar gl-node-toolbar">
      <label className="gl-search"><Search aria-hidden="true"/><input aria-label="搜索节点" placeholder="搜索节点、地区或出口 IP…" value={filters.query} onChange={event => changeFilters({query: event.target.value})}/></label>
      <SelectControl aria-label="按地区筛选" value={filters.region} onValueChange={region => changeFilters({region})} options={[{value: "all", label: "全部地区"}, ...availableRegions]}/>
      <SelectControl aria-label="按角色筛选" value={filters.role} onValueChange={role => changeFilters({role})} options={[{value: "all", label: "全部角色"}, {value: "entry", label: "入口"}, {value: "landing", label: "落地 / 中转"}]}/>
      <SelectControl aria-label="按检测状态筛选" value={filters.freshness} onValueChange={freshness => changeFilters({freshness})} options={[
        {value: "all", label: "全部检测状态"}, {value: "due", label: "待更新"}, {value: "unchecked", label: "未检测"}, {value: "expired", label: "已过期"}, {value: "failed", label: "检测失败"}, {value: "active", label: "排队 / 检测中"}, {value: "unavailable", label: "暂不可测"},
      ]}/>
      <SelectControl aria-label="按用途筛选" value={filters.purpose} onValueChange={purpose => changeFilters({purpose})} options={[{value: "all", label: "全部用途"}, {value: "ai", label: "ChatGPT"}, {value: "streaming", label: "Netflix + Disney+"}, {value: "residential", label: "家宽出口"}]}/>
      <div className="gl-node-batch-actions">
        <Button className="gl-node-batch-button" disabled={actionDisabled || !plan.targets.length} onClick={() => begin(plan, chosenCount ? "检测选中节点" : "检测当前筛选的待更新出口")}>{chosenCount ? "检测选中" : "检测待更新"}{plan.targets.length ? `（${plan.targets.length}）` : ""}</Button>
        {retestPlan ? <DropdownMenu>
          <DropdownMenuTrigger aria-label="更多检测操作" disabled={actionDisabled || !retestPlan.targets.length} render={<Button variant="outline" size="icon"/>}><ChevronDown aria-hidden="true"/></DropdownMenuTrigger>
          <DropdownMenuContent align="end"><DropdownMenuGroup>
            <DropdownMenuItem onClick={() => begin(retestPlan, "重测当前筛选的全部出口")}>重测筛选全部（{retestPlan.targets.length}）</DropdownMenuItem>
          </DropdownMenuGroup></DropdownMenuContent>
        </DropdownMenu> : null}
      </div>
    </div>
    {rows.length ? <div className="gl-node-table-meta">
      <div>
        <span>{chosenCount ? `已选 ${chosenCount} 台主机` : `${matching.length} 台匹配主机`}</span>
        {pendingOnly ? <span> · 主机状态 · 待核验</span> : null}
        {quality.results ? <span> · {plan.targets.length} 个{chosenCount ? "可检测" : "待更新"}出口{plan.unavailable ? ` · ${plan.unavailable} 个暂不可测` : ""}</span> : null}
        {quality.results && !batchLimit ? <span> · 当前控制端仅支持在详情中检测单个出口</span> : null}
        {chosenCount ? <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>清除勾选</Button> : null}
        {hasFilters ? <Button variant="ghost" size="sm" onClick={resetFilters}>清除筛选</Button> : null}
        {holdingRows && !activeBatch ? <Button variant="ghost" size="sm" onClick={() => setHeldView(undefined)}>应用最新筛选结果</Button> : null}
      </div>
      <SelectControl aria-label="节点排序" value={filters.order} onValueChange={order => {
        setFilters(previous => ({...previous, order}));
        setHeldView(undefined);
        setPage(1);
      }} options={[{value: "name", label: "按名称"}, {value: "quality", label: "IP 质量优先"}]}/>
    </div> : null}
    {quality.error && !confirmation ? <p role="alert" className="gl-overview-error">质量请求未确认：{privacy.sanitizeMessage(quality.error)}<Button variant="ghost" onClick={quality.reload}>刷新状态</Button></p> : null}
    {batch ? <QualityBatchProgress batch={batch} nodeCount={countOwners(batch.items)} disabled={actionDisabled} onRetry={retry}
      outletLabel={target => {
        const hostId = runtimeOwners.get(target.runtimeId) ?? target.nodeId;
        const name = rowMap.get(hostId)?.name ?? privacy.identifier(hostId);
        return `${name} · ${privacy.ip(target.address)}`;
      }}/> : null}
    <div className="glivela-node-list">
      <Table aria-label="Glivela 节点" className="gl-node-summary-table">
        <colgroup><col className="gl-node-check-column"/><col className="gl-node-name-column"/><col className="gl-node-state-column"/><col/><col/><col className="gl-node-time-column"/><col className="gl-node-action-column"/></colgroup>
        <TableHeader><TableRow>
          <TableHead scope="col"><Checkbox aria-label="勾选本页节点" disabled={!selectable.length} checked={selectedOnPage > 0 && selectedOnPage === selectable.length} indeterminate={selectedOnPage > 0 && selectedOnPage < selectable.length} onCheckedChange={value => toggle(selectable, value)}/></TableHead>
          <TableHead scope="col">节点</TableHead><TableHead scope="col">配置回执</TableHead>
          <TableHead scope="col">IP 质量</TableHead><TableHead scope="col">解锁</TableHead>
          <TableHead scope="col">最近检测</TableHead><TableHead scope="col" className="gl-node-action-cell">操作</TableHead>
        </TableRow></TableHeader>
        <TableBody>{visible.map(node => <NodeRow key={node.id} node={node} inventory={inventory} now={now} checked={selected.has(node.id)} open={focusedId === node.id} qualityLoaded={!!quality.results}
          canDetect={!actionDisabled && planQuality(node.outlets, false).targets.length > 0}
          onSelect={value => toggle([node.id], value)} onOpen={button => { drawerTrigger.current = button; setFocusedId(node.id); }}
          onDetect={() => begin(planQuality(node.outlets, false), "检测节点出口")}/>)}
          {!matching.length ? <TableRow><TableCell colSpan={columns} className="gl-overview-empty">{rows.length === 0 ? <div className="gl-empty gl-node-zero-empty"><h3>还没有已上报的节点</h3>{inventory.state !== "owned" ? (() => { const info = describeNonOwnedState(inventory.state); return <><p>{info.title}。{info.detail}</p><p className="gl-secondary">节点需由 Vastora 在目标主机安装统一 Glivela 节点端，完成登记并按需启用角色后才会在此出现。</p><div className="gl-doc-links">{info.docs.map(doc => <a key={doc.path} href={repoDocURL(doc.path)} target="_blank" rel="noreferrer">{doc.label}</a>)}</div></>; })() : <><p>Glivela 面板不会自动向空白主机安装节点。已安装节点包不等于角色已启用或已上报，请依次确认：1）已在 Vastora 为目标主机安装统一 Glivela 节点端；2）首批节点已随离线 enroll-nodes 登记（后续新增/未登记角色再通过已有管理入口登记）；3）已在节点主机执行 glivela activate-node-role 启用所需角色并等待首次上报。</p><div className="gl-doc-links"><a href={repoDocURL("docs/fresh-install.md")} target="_blank" rel="noreferrer">docs/fresh-install.md（全新初始化）</a><a href={repoDocURL("docs/operator-configuration.md#installing-a-unified-node")} target="_blank" rel="noreferrer">docs/operator-configuration.md（统一节点安装与角色启用）</a><a href={repoDocURL("docs/node-pair.md")} target="_blank" rel="noreferrer">docs/node-pair.md（同机入口与落地隔离要求）</a></div></>}{props.onRefresh ? <Button type="button" variant="outline" onClick={props.onRefresh}>刷新节点状态</Button> : null}</div> : <><span>当前筛选下没有匹配的主机</span><Button variant="ghost" onClick={resetFilters}>清除筛选</Button></>}</TableCell></TableRow> : null}
        </TableBody>
      </Table>
    </div>
    <footer className="gl-list-footer gl-node-footer">
      <span>共 {rows.length} 台主机 · 当前显示 {visible.length} 台{!quality.results ? quality.error ? " · 质量记录读取失败" : " · 质量记录读取中…" : ""}</span>
      {pages > 1 ? <nav aria-label="节点分页"><Button size="sm" variant="ghost" disabled={activePage === 1} onClick={() => setPage(activePage - 1)}>上一页</Button><span>{activePage} / {pages}</span><Button size="sm" variant="ghost" disabled={activePage === pages} onClick={() => setPage(activePage + 1)}>下一页</Button></nav> : null}
    </footer>
    <Sheet open={!!focused} onOpenChange={open => { if (!open) setFocusedId(undefined); }}>
      {focused ? <SheetContent className="gl-panel-sheet gl-node-drawer" data-standalone={props.standalone || undefined} finalFocus={() => drawerTrigger.current}>
        <SheetHeader>
          <SheetTitle><NodeLabel name={focused.name} regionCode={focused.region}/></SheetTitle>
          <SheetDescription>按出口查看 IP 质量、解锁结果和节点维护操作。</SheetDescription>
        </SheetHeader>
        <NodeDetails key={focused.id} {...props} node={focused} now={now}
          onOpenHostRoutes={openHostRoutes && (hostId => {
            drawerTrigger.current = null;
            setFocusedId(undefined);
            openHostRoutes(hostId);
          })}
          onNetwork={id => {setFocusedId(undefined); props.onNetwork(id);}} onPause={id => {setFocusedId(undefined); props.onPause(id);}}/>
      </SheetContent> : null}
    </Sheet>
    <QualityBatchConfirmation confirmation={confirmation} nodeCount={countOwners(confirmation?.plan.targets ?? [])} busy={quality.busy} blocked={actionDisabled} limit={batchLimit}
      error={commandError || (actionDisabled && activeBatch ? "已有一批检测正在进行，请稍候。" : "")}
      standalone={props.standalone} onClose={() => setConfirmation(undefined)} onConfirm={() => void submit()}/>
  </div>;
}

function NodeRow({ node, inventory, now, checked, open, qualityLoaded, canDetect, onSelect, onOpen, onDetect }: {
  node: OverviewNode; inventory: Inventory; now: number; checked: boolean; open: boolean; qualityLoaded: boolean; canDetect: boolean;
  onSelect: (value: boolean) => void; onOpen: (trigger: HTMLButtonElement) => void; onDetect: () => void;
}) {
  const currentTargets = node.outlets.filter(({record}) => record.target);
  const v6 = currentTargets.filter(({record}) => family(record.address) === "IPv6").length;
  const v4 = currentTargets.length - v6;
  const roles = [...new Set(node.runtimes.map(runtime => runtime.role === "entry" ? "入口" : "落地 / 中转"))];
  const nodeMeta = [...roles, ...(v4 ? [`IPv4 ×${v4}`] : []), ...(v6 ? [`IPv6 ×${v6}`] : [])].join(" · ");
  const {scores, unlocks, current, historical} = qualitySummary(node);
  const hostStatus = summarizePhysicalHost(node.runtimes, inventory.availability, now);
  const latest = node.outlets.flatMap(({record}) => record.check?.checkedAt ? [record.check.checkedAt] : [])
    .reduce((a, b) => Date.parse(a) > Date.parse(b) ? a : b, "");
  const active = currentTargets.filter(({freshness}) => freshness === "active").length;
  const failed = currentTargets.filter(({freshness}) => freshness === "failed").length;
  const due = currentTargets.filter(({freshness}) => qualityDue(freshness)).length;
  const available = currentTargets.filter(({record}) => record.target?.available).length;
  const note = active ? `${active} 个排队 / 检测中` : failed ? `${failed} 个失败`
    : due ? `${due} 个待更新` : currentTargets.length ? `${current.length}/${currentTargets.length} 个有结果` : "";
  return <TableRow data-node-id={node.id} data-state={checked ? "selected" : undefined} data-quality={failed ? "failed" : due ? "due" : undefined}>
    <TableCell><Checkbox aria-label={`勾选 ${node.name}`} checked={checked} disabled={!currentTargets.length} onCheckedChange={onSelect}/></TableCell>
    <TableCell><button type="button" className="gl-node-name" aria-label={`查看 ${node.name} 详情`} aria-haspopup="dialog" aria-expanded={open} title={node.name} onClick={event => onOpen(event.currentTarget)}>
      <span><strong><NodeLabel name={node.name} regionCode={node.region}/></strong><small>{nodeMeta}</small></span>
    </button></TableCell>
    <TableCell><span className="gl-node-receipt" data-tone={hostStatus.tone}>{hostStatus.label}</span>
      {hostStatus.latestReportedAt ? <small className="gl-secondary gl-node-cell-note"><time dateTime={hostStatus.latestReportedAt} title={hostStatus.latestReportedAt}>{reported(hostStatus.latestReportedAt)}</time></small> : null}
    </TableCell>
    <TableCell className="gl-node-number">{scores.length ? range(scores) : "—"}{historical ? <small className="gl-secondary gl-node-cell-note">上次报告</small> : null}</TableCell>
    <TableCell className="gl-node-number">{unlocks.length ? `${range(unlocks.map(result => result.count))} / ${unlocks[0].total}` : "—"}{historical ? <small className="gl-secondary gl-node-cell-note">上次报告</small> : null}</TableCell>
    <TableCell className="gl-node-number">
      {latest ? <time dateTime={latest} title={new Date(latest).toLocaleString("zh-CN")}>{reported(latest)}</time> : <span className="gl-secondary">{!qualityLoaded ? "读取中…" : currentTargets.length ? "未检测" : "暂无出口"}</span>}
      {note ? <small className="gl-node-cell-note" data-tone={active ? "muted" : failed ? "failed" : due ? "due" : "muted"}>{note}{available < currentTargets.length ? ` · ${currentTargets.length - available} 个暂不可测` : ""}</small> : null}
    </TableCell>
    <TableCell className="gl-node-action-cell"><Button variant="ghost" size="sm" disabled={!canDetect} aria-label={`检测 ${node.name} 的出口`} onClick={onDetect}>检测</Button></TableCell>
  </TableRow>;
}

function NodeDetails({ node, inventory, quality, agents = [], sites = [], onBind, onOpenHostRoutes, ...props }: Props & { node: OverviewNode; now: number }) {
  const privacy = usePrivacy();
  const binding = inventory.nodes.find(item => item.id === node.id);
  const [selectedAgent, setSelectedAgent] = useState(binding?.centerAgentId ?? "");
  const siteRegions = new Map(sites.map(site => [site.id, siteRegionCode(site)]));
  const relatedCount = onOpenHostRoutes ? relatedRoutesForHost(inventory, node.runtimes).size : 0;
  const pendingRoles = node.runtimes.filter((runtime) =>
    !runtime.runtimeReady && !isSuspensionActive(inventory.availability?.nodes[runtime.id], props.now),
  );
  return <div className="gl-overview-detail">
    {pendingRoles.length > 0 ? (
      <section aria-label="待核验角色" className="gl-overview-runtime">
        <h3>待核验角色（{pendingRoles.length}）</h3>
        <ul className="gl-overview-route-list">
          {pendingRoles.map((runtime) => (
            <li key={runtime.id}>
              {runtime.role === "entry" ? "入口" : "落地 / 中转"} · {privacy.nodeName(runtime.id, props.names.get(runtime.id))}
            </li>
          ))}
        </ul>
      </section>
    ) : null}
    {onOpenHostRoutes ? <div>
      {relatedCount > 0
        ? <Button type="button" variant="outline" onClick={() => onOpenHostRoutes(node.id)}>查看关联线路（{relatedCount}）</Button>
        : <p className="gl-secondary">暂无关联转发线路</p>}
    </div> : null}
    <section className="gl-overview-exits">
      <h3>出口质量与解锁</h3>
      {node.outlets.length ? node.outlets.map(({record, freshness, role}) => <details key={qualityTargetKey(record)} className="gl-overview-exit" open={node.outlets.length === 1 || undefined}>
        <summary>
          <span className="gl-quality-identity"><strong>{family(record.address)} · {privacy.ip(record.address)}</strong>
            <span className="gl-secondary">{role ? `${role === "entry" ? "入口" : "落地 / 中转"} · ` : ""}{freshness === "active" ? "排队 / 检测中" : freshness === "failed" ? "检测失败" : freshness === "expired" ? "历史 / 待更新" : record.check ? qualityStates[record.check.state] ?? "待确认" : "尚未检测"}{record.check?.checkedAt ? ` · ${new Date(record.check.checkedAt).toLocaleString("zh-CN")}` : ""}</span>
          </span>
          <AssessmentBadge language="zh-CN" assessment={record.check?.assessment}/><UnlockSummary record={record}/>
        </summary>
        <QualityRecordDetails record={record} control={quality} disabled={props.disabled}/>
      </details>) : <p className="gl-secondary">当前节点暂无可匹配的出口检测记录。</p>}
    </section>
      {binding && agents.length > 0 && onBind ? <section className="gl-overview-runtime"><h3>关联 Vastora 主机</h3><p className="gl-secondary">选择实际对应的主机。关联后，面板会使用主机名称和公网地址，可在新增中转成员时自动填入地址。</p>{binding.centerAgentId && !agents.some(agent=>agent.id===binding.centerAgentId) ? <p role="status">已关联的主机不存在或不可见，请核对后重新选择。</p> : null}<SelectControl aria-label={`${node.name} 关联的 Vastora 主机`} value={selectedAgent || "unbound"} onValueChange={value => setSelectedAgent(value === "unbound" ? "" : value)} options={[{value:"unbound",label:"未关联"},...(selectedAgent && !agents.some(agent=>agent.id===selectedAgent)?[{value:selectedAgent,label:"已关联主机不可见",disabled:true}]:[]),...agents.map(agent=>({value:agent.id,label:formatNodeWithFlag(privacy.agentName(agent.id, agent.name), agent.siteId ? siteRegions.get(agent.siteId) : undefined)}))]}/><Button variant="outline" disabled={props.disabled || selectedAgent === (binding.centerAgentId ?? "")} onClick={()=>void onBind(node.id,binding.centerAgentId ?? "",selectedAgent)}>保存关联</Button></section> : null}

    {node.runtimes.map(runtime => <RuntimeDetails key={runtime.id} node={runtime} inventory={inventory} {...props}/>)}
  </div>;
}

function RuntimeDetails({ node, inventory, network, disabled, onNetwork, onPause, onRetire, onRetireLanding, onRetireReturnedEntry, onEgressSaved, now }: Pick<Props, "inventory" | "network" | "disabled" | "onNetwork" | "onPause" | "onRetire" | "onRetireLanding" | "onRetireReturnedEntry" | "onEgressSaved"> & { node: Runtime; now: number }) {
  const privacy = usePrivacy();
  const pause = inventory.availability?.nodes[node.id];
  const paused = isSuspensionActive(pause, now);
  const [confirmation, setConfirmation] = useState("");
  const [hostReturned, setHostReturned] = useState(false);
  const confirmationId = useId();
  const returnedId = useId();
  const maskedNodeId = privacy.identifier(node.id);
  return <section className="gl-overview-runtime" data-runtime-id={node.id}><h3>{node.role === "entry" ? "入口维护" : "出口与中转维护"} · <span className="gl-status" data-tone={paused ? "muted" : node.runtimeReady ? "good" : "warning"}>{paused ? "已停用" : node.runtimeReady ? "已应用" : "待核验"}</span></h3><p className="gl-secondary">配置修订 {node.revision} · 最后上报 {reported(node.reportedAt)}。应用回执不等于完整线路验证。</p><NetworkCell summary nodeId={node.id} control={network} onOpen={() => onNetwork(node.id)}/><div className="gl-overview-actions"><Button variant="outline" onClick={() => onNetwork(node.id)}>查看网络优化</Button><Button variant="outline" onClick={() => onPause(node.id)}>临时停用与恢复…</Button></div><details className="gl-context-details gl-identity"><summary>节点标识</summary><code>{maskedNodeId}</code></details>
    <NodeEgress node={node} disabled={disabled} onSaved={onEgressSaved}/>
    {node.role === "landing" && onRetireLanding && node.certificateId && pause?.reason === "maintenance" && (!pause.resumeAt || pause.resumeAt.startsWith("0001-")) ? <details className="gl-context-details"><summary>永久清退已退租落地…</summary><p>先停用全部关联线路，再清退。撤销运行身份、删除专属线路密钥和诊断记录，保留账号累计已用总额；其他节点的关联传输授权将撤销，不改变其余线路与账号账本。不会登录、停止或卸载退租主机。</p><label htmlFor={returnedId}><input id={returnedId} type="checkbox" checked={hostReturned} disabled={disabled} onChange={event => setHostReturned(event.target.checked)}/>确认该主机已退租，不再使用</label><label htmlFor={confirmationId}>输入节点标识 {maskedNodeId} 确认永久清退</label><Input id={confirmationId} type={privacy.masked ? "password" : "text"} value={confirmation} disabled={disabled} onChange={event => setConfirmation(event.target.value)} autoComplete="off" spellCheck={false}/><Button variant="outline" disabled={disabled || !hostReturned || confirmation !== node.id} onClick={() => void onRetireLanding(node.id, confirmation, hostReturned)}>永久清退落地</Button></details> : null}
    {node.role === "entry" && onRetireReturnedEntry && node.certificateId && pause?.reason === "maintenance" && (!pause.resumeAt || pause.resumeAt.startsWith("0001-")) ? <details className="gl-context-details"><summary>永久清退已退租入口…</summary><p>先停用关联线路。此操作不可撤销，将撤销入口身份并删除专属线路、密钥和检测记录，保留其他节点及账号累计用量。不会登录退租主机；迁移归档和备份仍需另行清理。</p><label htmlFor={returnedId}><input id={returnedId} type="checkbox" checked={hostReturned} disabled={disabled} onChange={event => setHostReturned(event.target.checked)}/>确认该主机已退租，不再使用</label><label htmlFor={confirmationId}>输入节点标识 {maskedNodeId} 确认永久清退</label><Input id={confirmationId} type={privacy.masked ? "password" : "text"} value={confirmation} disabled={disabled} onChange={event => setConfirmation(event.target.value)} autoComplete="off" spellCheck={false}/><Button variant="outline" disabled={disabled || !hostReturned || confirmation !== node.id} onClick={() => void onRetireReturnedEntry(node.id, confirmation, hostReturned)}>永久清退入口</Button></details> : null}
    {node.role === "entry" && pause?.reason === "maintenance" && (!pause.resumeAt || pause.resumeAt.startsWith("0001-")) ? <details className="gl-context-details"><summary>退役入口…</summary><p>将该离线入口及其线路移出当前列表和订阅，保留身份、配置、流量与历史。入口须至少 5 分钟未上报，且未绑定服务端专属传输；此操作不会停止或清理离线主机。</p><Button variant="outline" disabled={disabled} onClick={() => onRetire(node.id)}>确认退役</Button></details> : null}
  </section>;
}
