import { useId, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectControl } from "@/components/SelectControl";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { NodeLabel } from "./NodeLabel";
import { formatNodeWithFlag } from "./control-format";
import type {
  EntryRelayConfig,
  Inventory,
  ObservatoryConfig,
  RelayPoolMember,
  RelayPoolStrategy,
  RelayPoolView,
  Runtime,
} from "./control-types";
import {
  DEFAULT_OBSERVATORY_CONFIG,
  DEFAULT_POOL_STRATEGY,
  MAX_OBSERVATORY_INTERVAL_SEC,
  MIN_OBSERVATORY_INTERVAL_SEC,
  buildDefaultRelayPoolMember,
  buildEntryRelayConfigPayload,
  buildRelayPoolChangePayload,
  effectiveEntryObservatory,
  formatRevisionReceipt,
  isRelayPoolCandidateRuntime,
  isZeroTimestamp,
  normalizeRelayPoolMember,
  validateObservatoryDraft,
  validatePoolDraft,
} from "./relay-pool-model";

export function RelayPoolEditor({
  inventory,
  names,
  regions,
  initial,
  initialAppendNodeId,
  disabled,
  save,
}: {
  inventory: Inventory;
  names: Map<string, string>;
  regions?: Map<string, string>;
  initial?: RelayPoolView;
  initialAppendNodeId?: string;
  disabled: boolean;
  save: (operation: string, body: unknown) => Promise<boolean>;
}) {
  const formID = useId();
  const isEdit = !!initial;
  const initialDraft = (() => {
    const existing = initial ? initial.members.map(normalizeRelayPoolMember) : [];
    if (!initialAppendNodeId) return { members: existing, appendedNodeId: null as string | null };
    if (existing.some((m) => m.nodeId === initialAppendNodeId)) {
      return { members: existing, appendedNodeId: null as string | null };
    }
    const target = inventory.runtimes.find((rt) => rt.id === initialAppendNodeId);
    const nextMember = buildDefaultRelayPoolMember(target);
    if (!nextMember) return { members: existing, appendedNodeId: null as string | null };
    return { members: [...existing, nextMember], appendedNodeId: nextMember.nodeId };
  })();
  const [baseRevision, setBaseRevision] = useState(initial?.revision ?? "0");
  const [newPoolId, setNewPoolId] = useState("");
  const poolId = initial?.id ?? newPoolId;
  const [name, setName] = useState(initial?.name ?? "");
  const [expected, setExpected] = useState(String(initial?.strategy.expected ?? DEFAULT_POOL_STRATEGY.expected));
  const [maxRttMs, setMaxRttMs] = useState(String(initial?.strategy.maxRttMs ?? DEFAULT_POOL_STRATEGY.maxRttMs));
  const [tolerance, setTolerance] = useState(
    String((initial ? initial.strategy.tolerance : DEFAULT_POOL_STRATEGY.tolerance) ?? 0),
  );
  const [members, setMembers] = useState<RelayPoolMember[]>(() => initialDraft.members);
  const [appendedNodeId, setAppendedNodeId] = useState<string | null>(() => initialDraft.appendedNodeId);
  const [addNodeId, setAddNodeId] = useState("");
  const [error, setError] = useState("");
  const externalChanged = isEdit && !!initial && initial.revision !== baseRevision;

  const reloadLatestPool = () => {
    if (!initial) return;
    setBaseRevision(initial.revision);
    setName(initial.name);
    setExpected(String(initial.strategy.expected));
    setMaxRttMs(String(initial.strategy.maxRttMs));
    setTolerance(String(initial.strategy.tolerance ?? 0));
    setMembers(initial.members.map(normalizeRelayPoolMember));
    setAppendedNodeId(null);
    setError("");
  };

  const landings = inventory.runtimes.filter(isRelayPoolCandidateRuntime);
  const availableLandings = landings.filter((rt) => !members.some((m) => m.nodeId === rt.id));
  const nodeName = (id: string) => names.get(id) ?? id;

  const addMember = () => {
    const target = landings.find((rt) => rt.id === addNodeId);
    const next = buildDefaultRelayPoolMember(target);
    if (!next) return;
    if (members.some((m) => m.nodeId === next.nodeId)) return;
    setMembers((prev) => [...prev, next]);
    setAddNodeId("");
    setError("");
  };

  const updateMember = (index: number, patch: Partial<RelayPoolMember>) => {
    setMembers((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
    setError("");
  };

  const moveMember = (index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= members.length) return;
    setMembers((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIndex, 0, item);
      return copy;
    });
  };

  const removeMember = (index: number) => {
    setMembers((prev) => {
      const removed = prev[index];
      if (removed && removed.nodeId === appendedNodeId) setAppendedNodeId(null);
      return prev.filter((_, idx) => idx !== index);
    });
    setError("");
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    const strategy: RelayPoolStrategy = {
      expected: Number(expected),
      maxRttMs: Number(maxRttMs),
      tolerance: tolerance.trim() === "" ? 0 : Number(tolerance),
    };
    const draft = { id: poolId, name, strategy, members };
    const validationError = validatePoolDraft(draft);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError("");
    await save(
      "relay-pools",
      buildRelayPoolChangePayload({
        id: poolId,
        name,
        revision: baseRevision,
        expectedRevision: baseRevision,
        strategy,
        members,
      }),
    );
  };

  return (
    <form className="gl-pool-form" onSubmit={(event) => void handleSubmit(event)}>
      <FieldGroup>
        {appendedNodeId && members.some((m) => m.nodeId === appendedNodeId) ? (
          <div className="gl-unsaved" role="status" data-draft-append-node={appendedNodeId}>
            <h3>成员已加入草稿</h3>
            <p>
              已将「{formatNodeWithFlag(nodeName(appendedNodeId), regions?.get(appendedNodeId))}」及其默认地址加入当前草稿。
            </p>
          </div>
        ) : null}
        {externalChanged && initial ? (
          <div className="gl-unsaved" role="status">
            <h3>检测到外部配置已更新</h3>
            <p>
              中转池当前修订已更新为 rev {initial.revision}（当前草稿基于 rev {baseRevision}）。您的未保存修改已保留；可重新加载最新配置，或按原基准版本提交由控制面校验冲突。
            </p>
            <div>
              <Button type="button" variant="outline" disabled={disabled} onClick={reloadLatestPool}>
                重新加载最新配置
              </Button>
            </div>
          </div>
        ) : null}
        {initial ? (
          <Field aria-labelledby={`${formID}-pool-id-label`}>
            <FieldTitle id={`${formID}-pool-id-label`}>中转池 ID（只读）</FieldTitle>
            <code className="select-text break-all text-sm">{initial.id}</code>
          </Field>
        ) : (
          <Field>
            <FieldLabel htmlFor={`${formID}-id`}>中转池 ID</FieldLabel>
            <Input
              id={`${formID}-id`}
              aria-describedby={`${formID}-id-help`}
              required
              disabled={disabled}
              placeholder="例如：pool-ap-east"
              value={newPoolId}
              onChange={(event) => {
                setNewPoolId(event.target.value);
                setError("");
              }}
            />
            <FieldDescription id={`${formID}-id-help`}>用于线路引用，创建后固定。</FieldDescription>
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor={`${formID}-name`}>
            显示名称
            <Input
              id={`${formID}-name`}
              required
              disabled={disabled}
              placeholder="例如：东亚中转池"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError("");
              }}
            />
          </FieldLabel>
        </Field>

        <fieldset className="gl-pool-fieldset">
          <legend>中转成员（有序候选，共 {members.length} 个）</legend>
          <p className="gl-context-copy">
            成员顺序决定候选次序和兜底优先级。离线成员也可移除，保存后控制面会向受影响的入口和下游落地提交撤销配置。
          </p>
          <div className="gl-pool-add-row">
            <SelectControl
              id={`${formID}-add-member`}
              aria-label="选择要加入中转池的落地节点"
              disabled={disabled || availableLandings.length === 0}
              value={addNodeId}
              onValueChange={setAddNodeId}
              placeholder={availableLandings.length ? "选择已登记的落地节点…" : "没有可新增的落地节点"}
              options={availableLandings.map((rt) => ({
                value: rt.id,
                label: `${formatNodeWithFlag(nodeName(rt.id), regions?.get(rt.id))}（${rt.runtimeReady ? "已应用" : "离线/待回执"}${rt.relayPoolCapable ? " · 支持 EIH" : ""}）`,
              }))}
            />
            <Button type="button" variant="outline" disabled={disabled || !addNodeId} onClick={addMember}>
              <Plus />
              加入成员
            </Button>
          </div>

          {members.length === 0 ? (
            <p className="gl-context-copy">当前没有成员；空池保存后会触发 Fail-Closed，绑定该池的线路将处于阻断状态且不会回退直连。</p>
          ) : (
            <ol className="gl-pool-member-editor-list">
              {members.map((member, index) => {
                const rt = landings.find((n) => n.id === member.nodeId);
                return (
                  <li key={member.nodeId} className="gl-pool-member-editor-card">
                    <div className="gl-pool-member-editor-head">
                      <div>
                        <strong>
                          #{index + 1} <NodeLabel name={nodeName(member.nodeId)} regionCode={regions?.get(member.nodeId)} />
                        </strong>
                        <small>
                          {rt ? formatRevisionReceipt(rt.revision, rt.appliedRevision, rt.runtimeReady) : "未找到运行时回执"}
                          {member.drained ? " · 成员已排空" : ""}
                        </small>
                      </div>
                      <div className="gl-pool-member-editor-actions">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={disabled || index === 0}
                          aria-label={`上移 ${nodeName(member.nodeId)}`}
                          onClick={() => moveMember(index, -1)}
                        >
                          <ArrowUp />
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={disabled || index === members.length - 1}
                          aria-label={`下移 ${nodeName(member.nodeId)}`}
                          onClick={() => moveMember(index, 1)}
                        >
                          <ArrowDown />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={disabled}
                          aria-label={`移除成员 ${nodeName(member.nodeId)}`}
                          onClick={() => removeMember(index)}
                        >
                          <X />
                        </Button>
                      </div>
                    </div>
                    <div className="gl-pool-member-ip-grid">
                      <Field>
                        <FieldLabel>
                          入站 IPv4 (24000)
                          <Input
                            disabled={disabled}
                            placeholder="例如：198.51.100.10"
                            value={member.ingressIpv4 ?? ""}
                            onChange={(event) => updateMember(index, { ingressIpv4: event.target.value })}
                          />
                        </FieldLabel>
                      </Field>
                      <Field>
                        <FieldLabel>
                          入站 IPv6 (24000)
                          <Input
                            disabled={disabled}
                            placeholder="例如：2001:db8::10"
                            value={member.ingressIpv6 ?? ""}
                            onChange={(event) => updateMember(index, { ingressIpv6: event.target.value })}
                          />
                        </FieldLabel>
                      </Field>
                      <Field>
                        <FieldLabel>
                          出站源 IPv4
                          <Input
                            disabled={disabled}
                            placeholder="例如：198.51.100.10"
                            value={member.egressIpv4 ?? ""}
                            onChange={(event) => updateMember(index, { egressIpv4: event.target.value })}
                          />
                        </FieldLabel>
                      </Field>
                      <Field>
                        <FieldLabel>
                          出站源 IPv6
                          <Input
                            disabled={disabled}
                            placeholder="例如：2001:db8::10"
                            value={member.egressIpv6 ?? ""}
                            onChange={(event) => updateMember(index, { egressIpv6: event.target.value })}
                          />
                        </FieldLabel>
                      </Field>
                    </div>
                    {member.drained ? (
                      <p className="gl-context-copy">
                        当前状态：成员排空{member.drainReason ? `（${member.drainReason}）` : ""}
                        {member.drainResumeAt && !isZeroTimestamp(member.drainResumeAt)
                          ? ` · 计划恢复 ${new Date(member.drainResumeAt).toLocaleString()}`
                          : " · 手动恢复"}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </fieldset>

        <fieldset className="gl-pool-fieldset">
          <legend>自动选路</legend>
          <p className="gl-context-copy">
            入口会探测经各中转节点到固定落地的路径，为新连接优先选择较稳定的路径。
          </p>
          <details
            className="gl-context-details gl-pool-strategy"
            onInvalid={(event) => { event.currentTarget.open = true; }}
          >
            <summary>高级选路设置</summary>
            <FieldGroup className="mt-3">
              <Field>
                <FieldLabel htmlFor={`${formID}-expected`}>参与分流的路径数</FieldLabel>
                <Input
                  id={`${formID}-expected`}
                  aria-describedby={`${formID}-expected-help`}
                  className="max-w-32"
                  type="number"
                  min={1}
                  max={64}
                  step={1}
                  required
                  disabled={disabled}
                  value={expected}
                  onChange={(event) => setExpected(event.target.value)}
                />
                <FieldDescription id={`${formID}-expected-help`}>
                  填 2 时，每条新连接会从最稳定的最多 2 条合格路径中随机选一条。
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formID}-max-rtt`}>探测延迟上限（毫秒）</FieldLabel>
                <Input
                  id={`${formID}-max-rtt`}
                  aria-describedby={`${formID}-max-rtt-help`}
                  className="max-w-32"
                  type="number"
                  min={50}
                  max={30000}
                  step={1}
                  required
                  disabled={disabled}
                  value={maxRttMs}
                  onChange={(event) => setMaxRttMs(event.target.value)}
                />
                <FieldDescription id={`${formID}-max-rtt-help`}>
                  填 500 时，探测延迟达到 500 毫秒的路径会被排除。
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formID}-tolerance`}>探测失败率上限（0–1）</FieldLabel>
                <Input
                  id={`${formID}-tolerance`}
                  aria-describedby={`${formID}-tolerance-help`}
                  className="max-w-32"
                  type="number"
                  min={0}
                  max={1}
                  step="any"
                  disabled={disabled}
                  value={tolerance}
                  onChange={(event) => setTolerance(event.target.value)}
                />
                <FieldDescription id={`${formID}-tolerance-help`}>
                  0.05 表示最多允许 5% 的探测失败。填 0 或留空会关闭失败率筛选。
                </FieldDescription>
              </Field>
            </FieldGroup>
            <p>如果没有路径通过筛选，入口会尝试成员顺序中第一条已配置到入口的路径。</p>
          </details>
        </fieldset>

        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        <Button type="submit" disabled={disabled}>
          {isEdit ? "保存中转池配置" : "创建中转池"}
        </Button>
      </FieldGroup>
    </form>
  );
}

export function EntryObservatoryEditor({
  entry,
  name,
  regionCode,
  initialConfig,
  disabled,
  save,
}: {
  entry: Runtime;
  name: string;
  regionCode?: string;
  initialConfig?: EntryRelayConfig;
  disabled: boolean;
  save: (operation: string, body: unknown) => Promise<boolean>;
}) {
  const formID = useId();
  const effective = effectiveEntryObservatory(entry.id, initialConfig ? { [entry.id]: initialConfig } : undefined);
  const latestConfigRevision = initialConfig?.revision ?? "0";
  const [baseEntryRevision, setBaseEntryRevision] = useState(entry.revision);
  const [baseConfigRevision, setBaseConfigRevision] = useState(latestConfigRevision);
  const [sourceIpv4, setSourceIpv4] = useState(initialConfig?.sourceIpv4 ?? "");
  const [sourceIpv6, setSourceIpv6] = useState(initialConfig?.sourceIpv6 ?? "");
  const [customObservatory, setCustomObservatory] = useState(effective.custom);
  const [destination, setDestination] = useState(effective.config.destination);
  const [intervalSec, setIntervalSec] = useState(String(effective.config.intervalSec));
  const [sampling, setSampling] = useState(String(effective.config.sampling));
  const [timeoutSec, setTimeoutSec] = useState(String(effective.config.timeoutSec));
  const [error, setError] = useState("");
  const externalChanged = entry.revision !== baseEntryRevision || latestConfigRevision !== baseConfigRevision;

  const reloadLatestConfig = () => {
    const nextEff = effectiveEntryObservatory(entry.id, initialConfig ? { [entry.id]: initialConfig } : undefined);
    setBaseEntryRevision(entry.revision);
    setBaseConfigRevision(latestConfigRevision);
    setSourceIpv4(initialConfig?.sourceIpv4 ?? "");
    setSourceIpv6(initialConfig?.sourceIpv6 ?? "");
    setCustomObservatory(nextEff.custom);
    setDestination(nextEff.config.destination);
    setIntervalSec(String(nextEff.config.intervalSec));
    setSampling(String(nextEff.config.sampling));
    setTimeoutSec(String(nextEff.config.timeoutSec));
    setError("");
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    let observatory: ObservatoryConfig | undefined;
    if (customObservatory) {
      observatory = {
        destination: destination.trim(),
        intervalSec: Number(intervalSec),
        sampling: Number(sampling),
        timeoutSec: Number(timeoutSec),
      };
      const validationError = validateObservatoryDraft(observatory);
      if (validationError) {
        setError(validationError);
        return;
      }
    }
    setError("");
    await save(
      "entry-observatory",
      buildEntryRelayConfigPayload(entry.id, baseEntryRevision, baseConfigRevision, {
        sourceIpv4: sourceIpv4.trim() || undefined,
        sourceIpv6: sourceIpv6.trim() || undefined,
        observatory,
      }),
    );
  };

  return (
    <form className="gl-pool-form" onSubmit={(event) => void handleSubmit(event)}>
      <FieldGroup>
        {externalChanged ? (
          <div className="gl-unsaved" role="status">
            <h3>检测到外部配置或节点修订已更新</h3>
            <p>
              服务端当前已更新为 R{entry.revision} / C{latestConfigRevision}（当前草稿基于 R{baseEntryRevision} / C{baseConfigRevision}
              ）。您的未保存输入已保留；可点击重新加载最新配置，或按原基准版本提交（由服务端 CAS 校验并发冲突）。
            </p>
            <div>
              <Button type="button" variant="outline" disabled={disabled} onClick={reloadLatestConfig}>
                重新加载最新配置
              </Button>
            </div>
          </div>
        ) : null}
        <div className="gl-readonly-field">
          <span>目标入口与回执状态</span>
          <p className="gl-context-copy">
            <strong><NodeLabel name={name} regionCode={regionCode} /></strong> · {formatRevisionReceipt(entry.revision, entry.appliedRevision, entry.runtimeReady)} · 草稿基准 R
            {baseEntryRevision} / C{baseConfigRevision}
            {entry.relayPoolCapable ? " · 支持中转池渲染" : " · 尚未上报中转池渲染能力"}
          </p>
        </div>

        <Field>
          <FieldLabel htmlFor={`${formID}-src4`}>
            显式公网源 IPv4（留空沿用入口默认监听地址）
            <Input
              id={`${formID}-src4`}
              disabled={disabled}
              placeholder={entry.publicIpv4 ? `当前默认：${entry.publicIpv4}` : "例如：198.51.100.2"}
              value={sourceIpv4}
              onChange={(event) => setSourceIpv4(event.target.value)}
            />
          </FieldLabel>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${formID}-src6`}>
            显式公网源 IPv6（留空沿用入口默认监听地址）
            <Input
              id={`${formID}-src6`}
              disabled={disabled}
              placeholder={entry.publicIpv6 ? `当前默认：${entry.publicIpv6}` : "例如：2001:db8::2"}
              value={sourceIpv6}
              onChange={(event) => setSourceIpv6(event.target.value)}
            />
          </FieldLabel>
        </Field>

        <Field>
          <FieldLabel className="gl-toggle-label" htmlFor={`${formID}-custom-obs`}>
            自定义 burstObservatory 探测参数
            <input
              id={`${formID}-custom-obs`}
              className="gl-toggle"
              type="checkbox"
              role="switch"
              disabled={disabled}
              checked={customObservatory}
              onChange={(event) => {
                setCustomObservatory(event.target.checked);
                if (!event.target.checked) setError("");
              }}
            />
          </FieldLabel>
          <FieldDescription>
            关闭时使用默认配置（{DEFAULT_OBSERVATORY_CONFIG.destination}，间隔 {DEFAULT_OBSERVATORY_CONFIG.intervalSec}s，采样 {DEFAULT_OBSERVATORY_CONFIG.sampling} 次，超时 {DEFAULT_OBSERVATORY_CONFIG.timeoutSec}s）。探测参数属进程级配置，仅在入口存在池化三跳线路时激活。
          </FieldDescription>
        </Field>

        {customObservatory ? (
          <fieldset className="gl-pool-fieldset">
            <legend>入口 burstObservatory.pingConfig</legend>
            <Field>
              <FieldLabel htmlFor={`${formID}-dest`}>
                探测目标 URL
                <Input
                  id={`${formID}-dest`}
                  required
                  disabled={disabled}
                  value={destination}
                  onChange={(event) => setDestination(event.target.value)}
                />
              </FieldLabel>
            </Field>
            <div className="gl-pool-strategy-grid">
              <Field>
                <FieldLabel htmlFor={`${formID}-interval`}>
                  探测间隔（秒，{MIN_OBSERVATORY_INTERVAL_SEC}-{MAX_OBSERVATORY_INTERVAL_SEC}）
                  <Input
                    id={`${formID}-interval`}
                    type="number"
                    min={MIN_OBSERVATORY_INTERVAL_SEC}
                    max={MAX_OBSERVATORY_INTERVAL_SEC}
                    step={1}
                    required
                    disabled={disabled}
                    value={intervalSec}
                    onChange={(event) => setIntervalSec(event.target.value)}
                  />
                </FieldLabel>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formID}-sampling`}>
                  窗口采样次数 (1-10)
                  <Input
                    id={`${formID}-sampling`}
                    type="number"
                    min={1}
                    max={10}
                    step={1}
                    required
                    disabled={disabled}
                    value={sampling}
                    onChange={(event) => setSampling(event.target.value)}
                  />
                </FieldLabel>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formID}-timeout`}>
                  单次超时（秒，1-30）
                  <Input
                    id={`${formID}-timeout`}
                    type="number"
                    min={1}
                    max={30}
                    step={1}
                    required
                    disabled={disabled}
                    value={timeoutSec}
                    onChange={(event) => setTimeoutSec(event.target.value)}
                  />
                </FieldLabel>
              </Field>
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setDestination(DEFAULT_OBSERVATORY_CONFIG.destination);
                setIntervalSec(String(DEFAULT_OBSERVATORY_CONFIG.intervalSec));
                setSampling(String(DEFAULT_OBSERVATORY_CONFIG.sampling));
                setTimeoutSec(String(DEFAULT_OBSERVATORY_CONFIG.timeoutSec));
                setError("");
              }}
            >
              填入默认探测参数
            </Button>
          </fieldset>
        ) : null}

        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        <Button type="submit" disabled={disabled}>
          保存入口探测与源地址配置
        </Button>
      </FieldGroup>
    </form>
  );
}
