import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectControl } from "@/components/SelectControl";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { LatencyCell, latencyKey, type RouteLatency } from "./RouteLatency";
import { NodeLabel } from "./NodeLabel";
import { formatNodeWithFlag, isSuspensionActive } from "./control-format";
import type { Inventory, Plan } from "./control-types";
import { usePrivacy } from "./PrivacyContext";
import { accountOptionLabel } from "./route-delivery";
const unlimited: Plan = { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true };
const PLAN_UNIT = 1073741824n;
const MAX_PLAN_BYTES = 9223372036854775807n;

function formatQuotaGiB(totalBytes: string): string {
  const n = BigInt(totalBytes);
  return n === 0n ? "0" : `${n / PLAN_UNIT}.${((n % PLAN_UNIT) * 1000n / PLAN_UNIT).toString().padStart(3, "0")}`.replace(/\.?0+$/, "");
}

function formatPlanDateInput(value: string): string {
  if (value === "0") return "";
  const d = new Date(Number(value));
  if (!Number.isFinite(d.getTime())) return "";
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function summarizePlan(plan: Plan): string {
  const parts: string[] = [];
  parts.push(plan.totalBytes === "0" ? "不限额" : `${formatQuotaGiB(plan.totalBytes)} GiB`);
  if (plan.expiryTime === "0") {
    parts.push("不限到期");
  } else {
    const ms = Number(plan.expiryTime);
    parts.push(Number.isFinite(ms) ? `${new Date(ms).toLocaleDateString()} 到期` : "已设到期");
  }
  if (plan.resetDays > 0) parts.push(`每 ${plan.resetDays} 天重置`);
  if (!plan.enabled) parts.push("创建后先停用");
  return parts.join(" · ");
}

function PlanFields({
  plan,
  quota,
  date,
  error,
  disabled,
  onPlanChange,
  onQuotaChange,
  onDateChange,
  onErrorChange,
  onDirty,
}: {
  plan: Plan;
  quota: string;
  date: string;
  error: string;
  disabled: boolean;
  onPlanChange: (next: Plan) => void;
  onQuotaChange: (next: string) => void;
  onDateChange: (next: string) => void;
  onErrorChange: (next: string) => void;
  onDirty?: () => void;
}) {
  return <>
    <Field><FieldLabel>总额度（GiB，0 不限）<Input required inputMode="decimal" pattern="[0-9]+([.][0-9]{1,9})?" disabled={disabled} value={quota} onChange={event => {
      onDirty?.();
      const value = event.target.value;
      onQuotaChange(value);
      if (!/^[0-9]+(?:\.[0-9]{1,9})?$/.test(value)) {
        onErrorChange("请输入有效的额度，最多 9 位小数。");
        return;
      }
      const [whole, fraction = ""] = value.split(".");
      const bytes = BigInt(whole) * PLAN_UNIT + BigInt(fraction || "0") * PLAN_UNIT / 10n ** BigInt(fraction.length);
      if (bytes > MAX_PLAN_BYTES) {
        onErrorChange("额度超出支持范围。");
        return;
      }
      onErrorChange("");
      onPlanChange({ ...plan, totalBytes: String(bytes) });
    }} /></FieldLabel></Field>
    <Field><FieldLabel>到期时间<Input type="datetime-local" disabled={disabled || plan.expiryTime === "0"} required={plan.expiryTime !== "0"} value={date} onChange={e => {
      onDirty?.();
      onDateChange(e.target.value);
      const value = new Date(e.target.value).getTime();
      if (Number.isFinite(value)) onPlanChange({ ...plan, expiryTime: String(value) });
    }} /></FieldLabel><label className="gl-checkbox"><input type="checkbox" disabled={disabled} checked={plan.expiryTime === "0"} onChange={e => {
      onDirty?.();
      if (e.target.checked) {
        onPlanChange({ ...plan, expiryTime: "0" });
      } else {
        const value = Date.now() + 30 * 86400000;
        onDateChange(formatPlanDateInput(String(value)));
        onPlanChange({ ...plan, expiryTime: String(value) });
      }
    }} />不限到期时间</label></Field>
    <Field><FieldLabel>周期天数（0 不重置）<Input type="number" min={0} max={3650} required disabled={disabled} value={plan.resetDays} onChange={event => {
      onDirty?.();
      onPlanChange({ ...plan, resetDays: Number(event.target.value) });
    }} /></FieldLabel></Field>
    <Field><FieldLabel className="gl-toggle-label">启用账户<input className="gl-toggle" type="checkbox" role="switch" disabled={disabled} checked={plan.enabled} onChange={event => {
      onDirty?.();
      onPlanChange({ ...plan, enabled: event.target.checked });
    }} /></FieldLabel></Field>
    {error ? <p role="alert" className="text-destructive">{error}</p> : null}
  </>;
}
export function AvailabilityEditor({ inventory, names, regions, disabled, save, initialNodeID = "", expanded = false }: { expanded?: boolean; initialNodeID?: string; inventory: Inventory; names: Map<string, string>; regions?: Map<string, string>; disabled: boolean; save: (operation: string, body: unknown) => Promise<boolean> }) {
  const privacy = usePrivacy();
  const formID = useId();
  const [id, setID] = useState(initialNodeID);
  const [reason, setReason] = useState("traffic-exhausted");
  const [resumeAt, setResumeAt] = useState("");
  const [error, setError] = useState("");
  const nodeName = (nodeId: string, fallback?: string) => (privacy.masked ? privacy.nodeName(nodeId, names.get(nodeId) ?? fallback) : (names.get(nodeId) ?? fallback ?? nodeId));
  const entries = new Map(inventory.endpoints.filter(e => !e.retired).map(e => [e.entryId, formatNodeWithFlag(nodeName(e.entryId), regions?.get(e.entryId))]));
  for (const n of inventory.runtimes) if (!entries.has(n.id)) entries.set(n.id, formatNodeWithFlag(nodeName(n.id), regions?.get(n.id)));
  if (inventory.state === "empty") for (const n of inventory.nodes) if (!entries.has(n.id)) entries.set(n.id, formatNodeWithFlag(nodeName(n.id, n.name), regions?.get(n.id)));
  const state = inventory.availability;
  const pause = state?.nodes[id];
  const reset = inventory.endpoints.find(e => e.entryId === id)?.nextResetAt;
  const localTime = (value: string) => { const date = new Date(value); return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  return <details open={expanded} className="gl-form-disclosure"><summary className="cursor-pointer">临时停用与恢复验证</summary><p className="my-3 text-sm text-muted-foreground">保留配置、身份、授权和账本，仅暂停订阅发布及本次线路验收。到期只开始重新验证，不直接认定恢复；已缓存的客户端订阅需要刷新。</p><form onSubmit={event => {
    event.preventDefault(); setError("");
    const date = resumeAt ? new Date(resumeAt) : undefined;
    if (date && (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now())) { setError("请选择未来的恢复时间。"); return; }
    if (id && state) void save("availability", { id, reason, resumeAt: date?.toISOString(), expectedRevision: state.revision });
  }}><FieldGroup>
    <Field><FieldLabel htmlFor={`${formID}-availability-node`}>节点</FieldLabel><SelectControl id={`${formID}-availability-node`} aria-label="节点" required disabled={disabled} value={id} onValueChange={value => { setID(value); setResumeAt(""); setError(""); }} placeholder="请选择" options={[...entries].map(([value, label]) => ({ value, label }))} /></Field>
    <Field><FieldLabel htmlFor={`${formID}-availability-reason`}>原因</FieldLabel><SelectControl id={`${formID}-availability-reason`} aria-label="原因" disabled={disabled} value={reason} onValueChange={setReason} options={[{ value: "traffic-exhausted", label: "流量用尽" }, { value: "maintenance", label: "维护" }]} /></Field>
    <Field data-invalid={!!error}><FieldLabel>恢复验证时间（本机时区；留空则手动恢复）<Input type="datetime-local" disabled={disabled} aria-invalid={!!error} value={resumeAt} onChange={event => setResumeAt(event.target.value)} /></FieldLabel>{error ? <p role="alert">{error}</p> : null}</Field>
    {reset && Date.parse(reset) > Date.now() ? <Button type="button" variant="outline" disabled={disabled} onClick={() => setResumeAt(localTime(reset))}>使用下次流量重置时间</Button> : null}
    {pause ? <p role="status">{pause.reason === "traffic-exhausted" ? "流量用尽" : "维护"} · {pause.resumeAt && !pause.resumeAt.startsWith("0001-") ? `恢复验证时间 ${new Date(pause.resumeAt).toLocaleString()}；是否可用以最新线路验证为准` : "等待手动恢复"}</p> : null}
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={disabled || !id || !state}>保存临时停用</Button>{pause ? <Button type="button" variant="outline" disabled={disabled} onClick={() => void save("availability", { id, reason: "resume", expectedRevision: state?.revision })}>立即重新验证</Button> : null}</div>
  </FieldGroup></form></details>;
}

export function PlanEditor({ initial, disabled, onSave, onDirtyChange }: { initial: Plan; disabled: boolean; onSave: (plan: Plan) => Promise<boolean>; onDirtyChange?: (dirty: boolean) => void }) {
  const [plan, setPlan] = useState(initial);
  const [quota, setQuota] = useState(() => formatQuotaGiB(initial.totalBytes));
  const [error, setError] = useState("");
  const [date, setDate] = useState(() => formatPlanDateInput(initial.expiryTime));
  return <form onSubmit={async event => { event.preventDefault(); if (!error && await onSave(plan)) onDirtyChange?.(false); }}><FieldGroup>
    <PlanFields
      plan={plan}
      quota={quota}
      date={date}
      error={error}
      disabled={disabled}
      onPlanChange={setPlan}
      onQuotaChange={setQuota}
      onDateChange={setDate}
      onErrorChange={setError}
      onDirty={() => onDirtyChange?.(true)}
    />
    <Button className="gl-wide" type="submit" disabled={disabled || !!error}>保存账户配置</Button>
  </FieldGroup></form>;
}

export function CreateAccount({ inventory, names, regions, now = Date.now(), disabled, save, onOpenNodes }: {
  inventory: Inventory;
  names: Map<string, string>;
  regions?: Map<string, string>;
  now?: number;
  disabled: boolean;
  save: (operation: string, body: unknown) => Promise<boolean>;
  onOpenNodes?: () => void;
}) {
  const privacy = usePrivacy();
  const id = useRef(crypto.randomUUID());
  const [name, setName] = useState("");
  const [entries, setEntries] = useState<string[]>([]);
  const [plan, setPlan] = useState<Plan>(unlimited);
  const [quota, setQuota] = useState(() => formatQuotaGiB(unlimited.totalBytes));
  const [date, setDate] = useState("");
  const [planError, setPlanError] = useState("");
  const entryStatusId = useId();
  const recommendedInput = useRef<HTMLInputElement>(null);
  const entryStatus = new Map(inventory.runtimes.filter((node) => node.role === "entry").map((node) => [node.id, node]));
  const activeEndpoints = inventory.endpoints.filter((endpoint) => !endpoint.retired).map((endpoint) => {
    const runtime = entryStatus.get(endpoint.entryId);
    const paused = isSuspensionActive(inventory.availability?.nodes[endpoint.entryId], now);
    const ready = Boolean(runtime?.runtimeReady && !paused);
    const status = paused ? "临时停用" : ready ? "入口已就绪" : runtime ? "入口待核验" : "尚无入口运行回执";
    return { ...endpoint, ready, status };
  }).sort((a, b) => Number(b.ready) - Number(a.ready));
  const recommended = activeEndpoints.find((endpoint) => endpoint.ready);
  const nodeName = (nodeId: string) => (privacy.masked ? privacy.nodeName(nodeId, names.get(nodeId)) : (names.get(nodeId) ?? nodeId));
  useEffect(() => {
    if (inventory.accounts.some(item => item.account.id === id.current)) {
      id.current = crypto.randomUUID();
      setName("");
      setEntries([]);
      setPlan(unlimited);
      setQuota(formatQuotaGiB(unlimited.totalBytes));
      setDate("");
      setPlanError("");
    }
  }, [inventory.accounts]);
  return <details open className="gl-form-disclosure"><summary className="cursor-pointer">新增账户</summary><form className="mt-3" onSubmit={event => {
    event.preventDefault();
    if (activeEndpoints.length && entries.length && name.trim() && !planError) {
      void save("accounts", { id: id.current, name: name.trim(), entryIds: entries, plan });
    }
  }}><FieldGroup>
    <Field>
      <FieldLabel>名称<Input type={privacy.masked ? "password" : "text"} required value={name} disabled={disabled} placeholder="例如：家庭主账户" onChange={event => setName(event.target.value)} /></FieldLabel>
      <FieldDescription>新账户有独立的订阅链接和用量记录，需在客户端重新导入。请填写便于辨识的正式名称，创建后当前不支持在线修改。</FieldDescription>
    </Field>
    {activeEndpoints.length === 0 ? (
      <div className="gl-rc-alerts" role="alert">
        <h4>当前没有可用的活跃入口节点</h4>
        <p>创建账户时必须至少勾选 1 个活跃入口以生成基础凭证。请先在「节点」页确认已有入口完成登记并处于非退役状态，再回来新增账户。</p>
        {onOpenNodes ? (
          <div className="mt-2">
            <Button type="button" variant="outline" onClick={onOpenNodes}>前往「节点」页检查</Button>
          </div>
        ) : null}
      </div>
    ) : (
      <div className="gl-create-account-entries">
        <FieldLabel>选择单跳入口（必选，已选 {entries.length}/{activeEndpoints.length}）</FieldLabel>
        <FieldDescription>勾选入口会授权此账户的单跳代理（创建后不能更改），优先选择已就绪的入口。保存后在账户页核对实际可发布的节点，再复制链接并在客户端试连。</FieldDescription>
        {recommended && entries.length === 0 ? (
          <Button type="button" variant="outline" disabled={disabled} onClick={() => {
            recommendedInput.current?.focus();
            setEntries([recommended.entryId]);
          }}>
            选择已就绪入口 · {nodeName(recommended.entryId)}
          </Button>
        ) : null}
        <div className="mt-2 flex flex-col gap-2">
          {activeEndpoints.map((endpoint, index) => (
            <Field key={endpoint.id}>
              <FieldLabel>
                <input
                  ref={endpoint.id === recommended?.id ? recommendedInput : undefined}
                  type="checkbox"
                  aria-describedby={`${entryStatusId}-${index}`}
                  disabled={disabled}
                  checked={entries.includes(endpoint.entryId)}
                  onChange={event => setEntries(event.target.checked ? [...entries, endpoint.entryId] : entries.filter(entryId => entryId !== endpoint.entryId))}
                />
                <NodeLabel name={nodeName(endpoint.entryId)} regionCode={regions?.get(endpoint.entryId)} />
              </FieldLabel>
              <span id={`${entryStatusId}-${index}`} className="gl-status" data-tone={endpoint.ready ? "good" : "warning"}>{endpoint.status}</span>
            </Field>
          ))}
        </div>
        {entries.length === 0 ? <FieldDescription>请至少勾选 1 个入口后创建。</FieldDescription> : null}
      </div>
    )}
    <details className="gl-context-details gl-create-account-plan">
      <summary>额度与到期设置（当前：{summarizePlan(plan)}，可选创建前设置）</summary>
      <div className="mt-3">
        <FieldGroup>
          <PlanFields
            plan={plan}
            quota={quota}
            date={date}
            error={planError}
            disabled={disabled}
            onPlanChange={setPlan}
            onQuotaChange={setQuota}
            onDateChange={setDate}
            onErrorChange={setPlanError}
          />
        </FieldGroup>
      </div>
    </details>
    <Button type="submit" disabled={disabled || activeEndpoints.length === 0 || entries.length === 0 || !name.trim() || !!planError}>创建账户</Button>
  </FieldGroup></form></details>;
}

export function CreateRoute({ inventory, names, regions, disabled, save, latencies, now, latencyFailed, onDirtyChange, onOpenAccounts, onOpenNodes }: { inventory: Inventory; names: Map<string, string>; regions?: Map<string, string>; disabled: boolean; save: (operation: string, body: unknown) => Promise<boolean>; latencies: Map<string, RouteLatency>; now: number; latencyFailed: boolean; onDirtyChange?: (dirty: boolean) => void; onOpenAccounts?: () => void; onOpenNodes?: () => void }) {
  const privacy = usePrivacy();
  const displayInventory = privacy.displayInventory(inventory);
  const nodeName = (nodeId: string) => (privacy.masked ? privacy.nodeName(nodeId, names.get(nodeId)) : (names.get(nodeId) ?? nodeId));
  const formID = useId();
  const id = useRef(crypto.randomUUID());
  const [mode, setMode] = useState<"two-hop" | "pooled">("two-hop");
  const [accountID, setAccountID] = useState(() => (inventory.accounts.length === 1 ? inventory.accounts[0].account.id : ""));
  const [entryID, setEntryID] = useState("");
  const [relayPoolID, setRelayPoolID] = useState("");
  const [egressID, setEgressID] = useState("");
  const [landingAddress, setLandingAddress] = useState("");
  const [expectedExit, setExpectedExit] = useState("");
  const [egressIp, setEgressIp] = useState("");
  const [ingressFamily, setIngressFamily] = useState("auto");
  const [routeName, setRouteName] = useState("");
  const [udp, setUdp] = useState(false);
  const [hideNative, setHideNative] = useState(false);
  useEffect(() => {
    if (!accountID && inventory.accounts.length === 1) {
      setAccountID(inventory.accounts[0].account.id);
    }
  }, [accountID, inventory.accounts]);
  useEffect(() => {
    if (inventory.routes.some(item => item.id === id.current)) {
      id.current = crypto.randomUUID();
      setAccountID(inventory.accounts.length === 1 ? inventory.accounts[0].account.id : "");
      setEntryID(""); setRelayPoolID(""); setEgressID("");
      setLandingAddress(""); setExpectedExit(""); setEgressIp(""); setIngressFamily("auto"); setRouteName("");
      setUdp(false); setHideNative(false);
    }
  }, [inventory.accounts, inventory.routes]);
  const isDirty = Boolean(
    mode !== "two-hop" ||
    (inventory.accounts.length > 1 && accountID) ||
    entryID ||
    relayPoolID ||
    egressID ||
    landingAddress.trim() ||
    expectedExit.trim() ||
    egressIp.trim() ||
    ingressFamily !== "auto" ||
    routeName.trim() ||
    udp ||
    hideNative,
  );
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);
  const account = inventory.accounts.find(a => a.account.id === accountID);
  const entryRuntimes = inventory.runtimes.filter(node => node.role === "entry");
  const entry = entryRuntimes.find(node => node.id === entryID);
  const entryUnauthorized = Boolean(account && entryID && Array.isArray(account.entryIds) && !account.entryIds.includes(entryID));
  const pools = inventory.relayPools ?? [];
  const selectedPool = pools.find(pool => pool.id === relayPoolID);
  const twoHopLandings = entry?.peers ?? [];
  const pooledLandings = inventory.runtimes.filter(node => node.role === "landing" && node.id !== entryID);
  const selectedLandingRuntime = pooledLandings.find(node => node.id === egressID);
  const entryCapableForPool = !!entry?.relayPoolCapable;
  const canSubmit = mode === "two-hop"
    ? !!account && !!entry && !entryUnauthorized && twoHopLandings.includes(egressID)
    : !!account && !!entry && !entryUnauthorized && entryCapableForPool && !!selectedPool && !!selectedLandingRuntime;
  return <form onSubmit={event => {
    event.preventDefault();
    if (!canSubmit || !account || !entry) return;
    if (mode === "pooled") {
      const payload: Record<string, unknown> = {
        id: id.current,
        accountId: accountID,
        entryId: entryID,
        egressId: egressID,
        relayPoolId: relayPoolID,
        enabled: true,
        hideNative,
        expectedRevision: account.account.desiredRevision,
      };
      if (udp) payload.udp = true;
      if (landingAddress.trim()) payload.landingAddress = landingAddress.trim();
      if (expectedExit.trim()) payload.expectedExit = expectedExit.trim();
      if (egressIp.trim()) payload.egressIp = egressIp.trim();
      if (ingressFamily !== "auto") payload.ingressFamily = ingressFamily;
      if (routeName.trim()) payload.name = routeName.trim();
      void save("routes", payload);
      return;
    }
    const payload: Record<string, unknown> = {
      id: id.current,
      accountId: accountID,
      entryId: entryID,
      egressId: egressID,
      enabled: true,
      hideNative,
      expectedRevision: account.account.desiredRevision,
    };
    if (udp) payload.udp = true;
    void save("routes", payload);
  }}><FieldGroup>
    {inventory.accounts.length === 0 ? (
      <div className="gl-rc-alerts" role="alert">
        <p>当前还没有可用账户，请先在「账户与订阅」新增账户后再创建线路。</p>
        {onOpenAccounts ? <div className="mt-2"><Button type="button" variant="outline" onClick={onOpenAccounts}>前往账户与订阅</Button></div> : null}
      </div>
    ) : null}
    {entryRuntimes.length === 0 ? (
      <div className="gl-rc-alerts" role="alert">
        <p>当前还没有已登记的入口节点，请先在「节点」页确认入口角色已启用并上报。</p>
        {onOpenNodes ? <div className="mt-2"><Button type="button" variant="outline" onClick={onOpenNodes}>前往节点页检查</Button></div> : null}
      </div>
    ) : null}
    <div className="gl-segment" role="group" aria-label="线路类型">
      <button type="button" aria-pressed={mode === "two-hop"} onClick={() => { setMode("two-hop"); setEgressID(""); }}>双跳代理</button>
      <button type="button" aria-pressed={mode === "pooled"} onClick={() => { setMode("pooled"); setEgressID(""); }}>三跳代理</button>
    </div>
    <FieldDescription>{mode === "pooled" ? "入口 → 中转池成员 → 出口" : "入口 → 出口"}</FieldDescription>
    <Field><FieldLabel htmlFor={`${formID}-account`}>账户</FieldLabel><SelectControl id={`${formID}-account`} aria-label="账户" required disabled={disabled || inventory.accounts.length === 0} value={accountID} onValueChange={setAccountID} placeholder="请选择" options={displayInventory.accounts.map(a => ({ value: a.account.id, label: accountOptionLabel(displayInventory.accounts, a) }))} /></Field>
    <Field>
      <FieldLabel htmlFor={`${formID}-entry`}>入口</FieldLabel>
      <SelectControl id={`${formID}-entry`} aria-label="入口" required disabled={disabled || entryRuntimes.length === 0} value={entryID} onValueChange={value => { setEntryID(value); setEgressID(""); }} placeholder="请选择" options={entryRuntimes.map(n => ({ value: n.id, label: `${formatNodeWithFlag(nodeName(n.id), regions?.get(n.id))}${account && Array.isArray(account.entryIds) && !account.entryIds.includes(n.id) ? "（该账户未授权）" : ""}${mode === "pooled" && !n.relayPoolCapable ? "（尚未上报中转池能力）" : ""}` }))} />
      {entryUnauthorized ? <p role="alert" className="gl-inline-error">所选账户未授权此入口的基础凭证，无法保存；请切换已授权该入口的账户，或前往「账户与订阅」新建包含该入口的账户。</p> : null}
    </Field>
    {mode === "pooled" ? <>
      <Field>
        <FieldLabel htmlFor={`${formID}-pool`}>中转池</FieldLabel>
        <SelectControl id={`${formID}-pool`} aria-label="中转池" required disabled={disabled || pools.length === 0} value={relayPoolID} onValueChange={setRelayPoolID} placeholder={pools.length ? "请选择中转池" : "请先在「线路 → 高级管理」创建中转池"} options={pools.map(pool => ({ value: pool.id, label: `${privacy.poolName(pool.id, pool.name)}（${pool.members.filter(m => !m.drained && !m.nodeSuspended && m.runtimeReady).length}/${pool.members.length} 就绪 · expected=${pool.strategy.expected}）` }))} />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${formID}-pooled-landing`}>固定出口落地</FieldLabel>
        <SelectControl id={`${formID}-pooled-landing`} aria-label="固定出口落地" required disabled={disabled || !entryID} value={egressID} onValueChange={value => {
          setEgressID(value);
          // Leave landingAddress and expectedExit empty by default so backend
          // ChangeRoute applies its authoritative IPv6Only / Transport default.
          setLandingAddress("");
          setExpectedExit("");
        }} placeholder="请选择已登记落地" options={pooledLandings.map(node => ({ value: node.id, label: `${formatNodeWithFlag(nodeName(node.id), regions?.get(node.id))}${node.egressIp ? ` · 出口 ${privacy.ip(node.egressIp)}` : ""}${node.occupiedPort24000?.length ? " · 24000 待切窗" : ""}` }))} />
      </Field>
      <Field><FieldLabel htmlFor={`${formID}-route-name`}>线路备注名（可选）<Input id={`${formID}-route-name`} type={privacy.masked ? "password" : "text"} disabled={disabled} placeholder="例如：日本固定出口（池化）" value={routeName} onChange={event => setRouteName(event.target.value)} /></FieldLabel></Field>
      <Field>
        <FieldLabel htmlFor={`${formID}-landing-address`}>
          落地连接地址（留空使用后端默认地址）
          <Input id={`${formID}-landing-address`} type={privacy.masked ? "password" : "text"} disabled={disabled} placeholder="留空交给控制面按落地默认传输地址选择" value={landingAddress} onChange={event => setLandingAddress(event.target.value)} />
        </FieldLabel>
        {selectedLandingRuntime && (selectedLandingRuntime.publicIpv4 || selectedLandingRuntime.publicIpv6) ? (
          <div className="gl-address-hints" role="group" aria-label="落地公网候选地址">
            <Button type="button" variant="outline" disabled={disabled || landingAddress === ""} onClick={() => setLandingAddress("")}>使用后端默认</Button>
            {selectedLandingRuntime.publicIpv4 ? (
              <Button type="button" variant="outline" disabled={disabled} onClick={() => setLandingAddress(selectedLandingRuntime.publicIpv4!)}>指定 IPv4：{privacy.ip(selectedLandingRuntime.publicIpv4)}</Button>
            ) : null}
            {selectedLandingRuntime.publicIpv6 ? (
              <Button type="button" variant="outline" disabled={disabled} onClick={() => setLandingAddress(selectedLandingRuntime.publicIpv6!)}>指定 IPv6：{privacy.ip(selectedLandingRuntime.publicIpv6)}</Button>
            ) : null}
          </div>
        ) : null}
        <FieldDescription>双栈落地默认留空时由控制面选择默认传输地址；若中转池仅配置 IPv4 出站，请勿强制指定 IPv6 地址。</FieldDescription>
      </Field>
      <div className="gl-pool-member-ip-grid">
        <Field><FieldLabel htmlFor={`${formID}-egress-ip`}>指定出口源 IP（可选）<Input id={`${formID}-egress-ip`} type={privacy.masked ? "password" : "text"} disabled={disabled} placeholder="留空沿用落地默认出口" value={egressIp} onChange={event => setEgressIp(event.target.value)} /></FieldLabel></Field>
        <Field><FieldLabel htmlFor={`${formID}-expected-exit`}>期望出口 IP（可选）<Input id={`${formID}-expected-exit`} type={privacy.masked ? "password" : "text"} disabled={disabled} placeholder={selectedLandingRuntime?.egressIp ? `默认：${privacy.ip(selectedLandingRuntime.egressIp)}` : "留空沿用落地默认出口"} value={expectedExit} onChange={event => setExpectedExit(event.target.value)} /></FieldLabel></Field>
      </div>
      <Field><FieldLabel htmlFor={`${formID}-ingress-family`}>入口到中转地址族</FieldLabel><SelectControl id={`${formID}-ingress-family`} aria-label="入口到中转地址族" disabled={disabled} value={ingressFamily} onValueChange={setIngressFamily} options={[{ value: "auto", label: "自动（优先兼容的 IPv6 / IPv4）" }, { value: "ipv4", label: "仅 IPv4" }, { value: "ipv6", label: "仅 IPv6" }]} /></Field>
      {entry && !entryCapableForPool ? <p role="alert" className="gl-inline-error">该入口尚未上报中转池渲染能力，暂不可提交三跳代理；请先升级入口并确认回执能力，或切回「双跳代理」。</p> : null}
    </> : <>
      <Field>
        <FieldLabel htmlFor={`${formID}-landing`}>已授权落地</FieldLabel>
        <SelectControl id={`${formID}-landing`} aria-label="已授权落地" required disabled={disabled || !entryID || twoHopLandings.length === 0} value={egressID} onValueChange={setEgressID} placeholder={entryID && twoHopLandings.length === 0 ? "当前入口暂无已授权落地" : "请选择"} options={twoHopLandings.map(id => ({ value: id, label: `${formatNodeWithFlag(nodeName(id), regions?.get(id))}${optionLatency(latencies.get(latencyKey(entryID, id)), now, latencyFailed)}` }))} />
        {entryID && twoHopLandings.length === 0 ? <p role="alert" className="gl-inline-error">该入口暂无可选的出口节点。到「节点」确认落地角色已登记并上报，再核对控制端是否为此入口授权该落地。</p> : null}
      </Field>
      {entryID && egressID ? <div className="text-sm"><span className="text-muted-foreground">落地传输端口 TCP 1080 参考延迟：</span><LatencyCell value={latencies.get(latencyKey(entryID, egressID))} now={now} failed={latencyFailed} /></div> : null}
    </>}
    <Field><FieldLabel className="gl-toggle-label" htmlFor={`${formID}-udp`}>启用 UDP（XUDP）<input id={`${formID}-udp`} className="gl-toggle" type="checkbox" role="switch" disabled={disabled} checked={udp} onChange={event => setUdp(event.target.checked)} /></FieldLabel><FieldDescription>在既有 SS2022 TCP 隧道内承载 XUDP；UDP 443 保持阻断。</FieldDescription></Field>
    <Field><FieldLabel className="gl-toggle-label" htmlFor={`${formID}-hide-native`}>隐藏单跳 VLESS<input id={`${formID}-hide-native`} className="gl-toggle" type="checkbox" role="switch" aria-describedby={`${formID}-hide-native-hint`} disabled={disabled} checked={hideNative} onChange={event => setHideNative(event.target.checked)} /></FieldLabel><FieldDescription id={`${formID}-hide-native-hint`}>仅对当前所选账户与入口生效：在订阅中隐藏该入口的单跳 VLESS 节点，保留转发线路、其他账户与其他入口，不影响原身份与历史流量。</FieldDescription></Field>
    <Button type="submit" disabled={disabled || !canSubmit}>{mode === "pooled" ? "新增三跳代理" : "新增线路"}</Button>
  </FieldGroup></form>;
}

function optionLatency(value: RouteLatency | undefined, now: number, failed: boolean) {
  if (!value) return " · 未检测";
  if (failed || value.state === "stale" || value.checkedAt && now - Date.parse(value.checkedAt) > 120_000) return " · 已过期";
  if (value.state === "ready" && value.latencyMs != null) return ` · ${value.latencyMs.toFixed(1)} ms${value.latencyMs > 100 ? "（偏高）" : ""}`;
  return value.state === "unreachable" ? " · 不可达" : value.state === "unavailable" ? " · 节点离线或暂停" : value.state === "pending" ? " · 检测中" : " · 未检测";
}
