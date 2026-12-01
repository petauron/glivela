import { useId, useState, type FormEvent, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Inventory, LandingGroup, LandingGroupMember, Route } from "./control-types";
import { accountOptionLabel } from "./route-delivery";
import { usePrivacy } from "./PrivacyContext";

type Save = (operation: string, body: unknown) => Promise<boolean>;
type GroupForm = { id: string; revision: string; name: string; members: LandingGroupMember[] };

export function LandingGroupWorkspace({ inventory, names, disabled, save }: {
  inventory: Inventory;
  names: ReadonlyMap<string, string>;
  disabled: boolean;
  save: Save;
}) {
  const privacy = usePrivacy();
  const [draft, setDraft] = useState<GroupForm | null>(null);
  const [candidate, setCandidate] = useState("");
  const [removeId, setRemoveId] = useState("");
  const [createRoute, setCreateRoute] = useState(false);
  const groups = inventory.landingGroups ?? [];
  const nodeName = (id: string) => (privacy.masked ? privacy.nodeName(id, names.get(id)) : (names.get(id) ?? id));
  const groupLabel = (group: Pick<LandingGroup, "id" | "name">) => privacy.landingGroupName(group.id, group.name);
  const candidates = inventory.runtimes.filter((runtime) =>
    runtime.role === "landing" && runtime.certificateId &&
    !draft?.members.some((member) => member.nodeId === runtime.id),
  );
  const addMember = () => {
    const node = candidates.find((runtime) => runtime.id === candidate);
    if (!node?.certificateId || !draft || draft.members.length >= 16) return;
    setDraft({ ...draft, members: [...draft.members, { nodeId: node.id, certificateId: node.certificateId }] });
    setCandidate("");
  };
  const moveMember = (index: number, position: number) => {
    if (!draft) return;
    const members = [...draft.members];
    [members[index], members[position]] = [members[position], members[index]];
    setDraft({ ...draft, members });
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || !draft.name.trim() || draft.members.length === 0) return;
    const ok = await save("landing-groups", {
      group: { ...draft, name: draft.name.trim() },
      expectedRevision: draft.revision,
    });
    if (ok) setDraft(null);
  };
  const edit = (group: LandingGroup) => {
    setDraft({ id: group.id, name: group.name, revision: group.revision, members: group.members });
    setCandidate("");
    setRemoveId("");
  };
  return (
    <section className="gl-pools-section" aria-label="落地组管理">
      <div className="gl-toolbar">
        <Button type="button" disabled={disabled || draft !== null} onClick={() => {
          setDraft({ id: "landing-group-" + crypto.randomUUID(), revision: "0", name: "", members: [] });
          setCandidate("");
        }}>新增落地组</Button>
        {groups.length > 0 ? <Button type="button" variant="outline" disabled={disabled} onClick={() => setCreateRoute(!createRoute)}>
          {createRoute ? "收起线路表单" : "新增组线路"}
        </Button> : null}
      </div>
      {createRoute ? <CreateLandingGroupRoute inventory={inventory} names={names} disabled={disabled} save={save} onSaved={() => setCreateRoute(false)} /> : null}
      {draft ? (
        <form className="gl-pool-card gl-landing-group-binding" onSubmit={(event) => void submit(event)}>
          <label>组名<Input type={privacy.masked ? "password" : "text"} required maxLength={512} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
          {draft.revision !== "0" ? <small>组 ID　{privacy.identifier(draft.id)}</small> : null}
          <p className="gl-context-copy">从上到下按优先级选路。首个可用成员承接新连接。</p>
          <ol className="gl-landing-group-members">
            {draft.members.map((member, index) => (
              <li key={member.nodeId}>
                <span>{nodeName(member.nodeId)}{index === 0 ? " · 主用" : ""}</span>
                <div className="gl-pool-card-actions">
                  <Button type="button" variant="outline" disabled={disabled || index === 0} onClick={() => moveMember(index, index - 1)} aria-label={`上移 ${nodeName(member.nodeId)}`}>上移</Button>
                  <Button type="button" variant="outline" disabled={disabled || index === draft.members.length - 1} onClick={() => moveMember(index, index + 1)} aria-label={`下移 ${nodeName(member.nodeId)}`}>下移</Button>
                  <Button type="button" variant="ghost" disabled={disabled} onClick={() => setDraft({ ...draft, members: draft.members.filter((item) => item.nodeId !== member.nodeId) })} aria-label={`移除 ${nodeName(member.nodeId)}`}>移除</Button>
                </div>
              </li>
            ))}
          </ol>
          <label>添加成员
            <select value={candidate} onChange={(event) => setCandidate(event.target.value)} disabled={disabled}>
              <option value="">选择落地节点</option>
              {candidates.map((node) => <option value={node.id} key={node.id}>{nodeName(node.id)}</option>)}
            </select>
          </label>
          <div className="gl-pool-card-actions">
            <Button type="button" variant="outline" disabled={disabled || !candidate || draft.members.length >= 16} onClick={addMember}>添加</Button>
            <Button type="submit" disabled={disabled || !draft.name.trim() || draft.members.length === 0}>保存落地组</Button>
            <Button type="button" variant="ghost" disabled={disabled} onClick={() => setDraft(null)}>取消</Button>
          </div>
        </form>
      ) : null}
      {groups.length === 0 && !draft ? <p className="gl-context-copy">创建组后，可在线路详情里绑定最终落地。</p> : null}
      <div className="gl-landing-group-list">
        {groups.map((group) => {
          const references = inventory.routes.filter((route) => route.landingGroup?.primaryGroupId === group.id || route.landingGroup?.ipv4GroupId === group.id);
          return (
            <article className="gl-pool-card" key={group.id}>
              <header className="gl-pool-card-header">
                <div><h3>{groupLabel(group)}</h3><p>{group.availableMemberIds.length}/{group.members.length} 台节点就绪 · {references.length} 条关联线路</p></div>
                <div className="gl-pool-card-actions">
                  <Button type="button" variant="outline" disabled={disabled || draft !== null} onClick={() => edit(group)}>编辑</Button>
                  {removeId === group.id ? (
                    <>
                      <Button type="button" variant="destructive" disabled={disabled || references.length > 0} onClick={async () => {
                        if (await save("landing-groups", { group: { id: group.id }, expectedRevision: group.revision, delete: true })) setRemoveId("");
                      }}>确认删除</Button>
                      <Button type="button" variant="ghost" onClick={() => setRemoveId("")}>取消</Button>
                    </>
                  ) : (
                    <Button type="button" variant="ghost" disabled={disabled || references.length > 0 || draft !== null} onClick={() => setRemoveId(group.id)}>删除</Button>
                  )}
                </div>
              </header>
              <ol className="gl-landing-group-members">
                {group.members.map((member, index) => <li key={member.nodeId}>
                  <span>{nodeName(member.nodeId)}{index === 0 ? " · 主用" : ""}</span>
                  <span className="gl-status" data-tone={group.availableMemberIds.includes(member.nodeId) ? "good" : "muted"}>
                    {group.availableMemberIds.includes(member.nodeId) ? "节点就绪" : "节点未就绪"}
                  </span>
                </li>)}
              </ol>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function CreateLandingGroupRoute({ inventory, names, disabled, save, onSaved }: {
  inventory: Inventory;
  names: ReadonlyMap<string, string>;
  disabled: boolean;
  save: Save;
  onSaved: () => void;
}) {
  const privacy = usePrivacy();
  const displayInventory = privacy.displayInventory(inventory);
  const [accountId, setAccountId] = useState("");
  const [entryId, setEntryId] = useState("");
  const [primary, setPrimary] = useState("");
  const [ipv4, setIPv4] = useState("");
  const [relay, setRelay] = useState("");
  const [id] = useState(() => "route-" + crypto.randomUUID());
  const account = inventory.accounts.find((item) => item.account.id === accountId);
  const entries = inventory.runtimes.filter((node) => node.role === "entry" && node.landingGroupCapable && account?.entryIds?.includes(node.id));
  const groups = inventory.landingGroups ?? [];
  const nodeName = (nodeId: string) => (privacy.masked ? privacy.nodeName(nodeId, names.get(nodeId)) : (names.get(nodeId) ?? nodeId));
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!account || !entryId || !primary) return;
    const ok = await save("routes", {
      id, accountId, entryId, enabled: true, hideNative: false,
      egressId: primary, primaryLandingGroupId: primary,
      ...(ipv4 ? { ipv4EgressId: ipv4, ipv4LandingGroupId: ipv4 } : {}),
      ...(relay ? { relayPoolId: relay } : {}),
      expectedRevision: account.account.desiredRevision,
    });
    if (ok) onSaved();
  };
  return (
    <form className="gl-pool-card gl-landing-group-binding" onSubmit={(event) => void submit(event)}>
      <h3>新增组线路</h3>
      <label>账户<select required value={accountId} onChange={(event) => { setAccountId(event.target.value); setEntryId(""); }} disabled={disabled}>
        <option value="">选择账户</option>
        {displayInventory.accounts.map((item) => <option key={item.account.id} value={item.account.id}>{accountOptionLabel(displayInventory.accounts, item)}</option>)}
      </select></label>
      <label>入口<select required value={entryId} onChange={(event) => setEntryId(event.target.value)} disabled={disabled || entries.length === 0}>
        <option value="">选择支持落地组的入口</option>
        {entries.map((entry) => <option key={entry.id} value={entry.id}>{nodeName(entry.id)}</option>)}
      </select></label>
      <label>{ipv4 ? "IPv6 落地组" : "落地组"}<select required value={primary} onChange={(event) => setPrimary(event.target.value)} disabled={disabled}>
        <option value="">选择落地组</option>
        {groups.filter((group) => group.id !== ipv4).map((group) => <option key={group.id} value={group.id}>{privacy.landingGroupName(group.id, group.name)}</option>)}
      </select></label>
      <label>中转<select value={relay} onChange={(event) => setRelay(event.target.value)} disabled={disabled || !!ipv4}>
        <option value="">双跳代理 · 出口组</option>
        {(inventory.relayPools ?? []).map((pool) => <option key={pool.id} value={pool.id}>{privacy.poolName(pool.id, pool.name)}</option>)}
      </select></label>
      <label>IPv4 分流<select value={ipv4} onChange={(event) => setIPv4(event.target.value)} disabled={disabled || !!relay}>
        <option value="">关闭 IPv4 分流</option>
        {groups.filter((group) => group.id !== primary).map((group) => <option key={group.id} value={group.id}>{privacy.landingGroupName(group.id, group.name)}</option>)}
      </select></label>
      <div><Button type="submit" disabled={disabled || !account || !entryId || !primary}>保存线路</Button></div>
    </form>
  );
}

export function LandingGroupRouteEditor({ route, groups, entryCapable, names, disabled, save, sectionRef, headingRef, highlighted }: {
  route: Route;
  groups: readonly LandingGroup[];
  entryCapable: boolean;
  names: ReadonlyMap<string, string>;
  disabled: boolean;
  save: Save;
  sectionRef?: RefObject<HTMLElement | null>;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  highlighted?: boolean;
}) {
  const privacy = usePrivacy();
  const labelId = useId();
  const [primary, setPrimary] = useState("");
  const [ipv4, setIPv4] = useState("");
  const [usePrimaryMemberExit, setUsePrimaryMemberExit] = useState(false);
  const [useIPv4MemberExit, setUseIPv4MemberExit] = useState(false);
  const [confirmRetirement, setConfirmRetirement] = useState(false);
  const binding = route.landingGroup;
  const groupName = (id: string) => privacy.landingGroupName(id, groups.find((group) => group.id === id)?.name ?? id);
  const memberName = (id: string) => (privacy.masked ? privacy.nodeName(id, names.get(id)) : (names.get(id) ?? id));
  if (!binding && groups.length === 0) return null;
  const change = (action: "prepare" | "activate" | "cancel" | "retire-fixed") => save("landing-group-routes", {
    action,
    grantId: route.id,
    expectedRevision: binding?.revision ?? "0",
    ...(action === "prepare" ? {
      primaryGroupId: primary,
      ipv4GroupId: ipv4,
      ...(primary && usePrimaryMemberExit ? { usePrimaryMemberExit: true } : {}),
      ...(ipv4 && useIPv4MemberExit ? { useIpv4MemberExit: true } : {}),
    } : {}),
  });
  const pathsReady = Boolean(
    binding &&
    binding.applied &&
    (!binding.primaryGroupId || binding.primaryReadyIds.length > 0) &&
    (!binding.ipv4GroupId || binding.ipv4ReadyIds.length > 0),
  );
  const replacedFixedLanding = Boolean(
    (binding?.primaryGroupId && binding.primaryGroupId !== route.egressId) ||
    (binding?.ipv4GroupId && binding.ipv4GroupId !== route.ipv4EgressId),
  );

  return (
    <section
      ref={sectionRef}
      className="gl-landing-group-binding gl-route-landing-panel"
      data-focused={highlighted || undefined}
      aria-labelledby={labelId}
    >
      <h3 id={labelId} ref={headingRef} tabIndex={-1}>最终落地</h3>
      {binding ? (
        <>
          <p role="status" className="gl-context-copy">
            {binding.active
              ? (binding.applied ? "落地组已应用" : "切换已提交，等待入口回执")
              : pathsReady
                ? "所选落地组的路径探测已通过"
                : binding.applied
                  ? "已准备落地组，等待路径探测"
                  : "已准备落地组，等待入口回执"}
          </p>
          {[
            { id: binding.primaryGroupId, ready: binding.primaryReadyIds, label: route.ipv4EgressId ? "IPv6" : "落地组" },
            { id: binding.ipv4GroupId, ready: binding.ipv4ReadyIds, label: "IPv4" },
          ].map(({ id, ready, label }) => id ? (
            <p key={id}><strong>{label}　{groupName(id)}</strong> · {ready.length} 台路径可用
              {ready.length > 0 ? ` · ${ready.map((member) => memberName(member)).join("、")}` : ""}
            </p>
          ) : null)}
          {!binding.active ? <div className="gl-pool-card-actions">
            <Button type="button" disabled={disabled || !pathsReady}
              onClick={() => void change("activate")}>切换到落地组</Button>
            <Button type="button" variant="outline" disabled={disabled} onClick={() => void change("cancel")}>取消准备</Button>
          </div> : null}
          {binding.active && replacedFixedLanding ? (
            binding.fixedTransportRetired ? <p className="gl-context-copy">此线路的旧固定转发已停用。</p> : (
              <div className="gl-pool-card-actions">
                {confirmRetirement ? <>
                  <Button type="button" variant="destructive" disabled={disabled || !pathsReady || !route.enabled}
                    onClick={async () => { if (await change("retire-fixed")) setConfirmRetirement(false); }}>确认停用旧转发</Button>
                  <Button type="button" variant="outline" onClick={() => setConfirmRetirement(false)}>取消</Button>
                </> : <Button type="button" variant="outline" disabled={disabled || !pathsReady || !route.enabled}
                  onClick={() => setConfirmRetirement(true)}>停用旧固定转发</Button>}
              </div>
            )
          ) : null}
        </>
      ) : (
        <>
          {entryCapable ? (
            <>
              <label>{route.ipv4EgressId ? "IPv6 落地" : "落地"}
                <select value={primary} onChange={(event) => setPrimary(event.target.value)} disabled={disabled}>
                  <option value="">保留固定落地</option>
                  {groups.filter((group) => group.id !== ipv4).map((group) => <option key={group.id} value={group.id}>{groupName(group.id)}</option>)}
                </select>
              </label>
              {primary ? <label className="gl-checkbox">
                <input type="checkbox" checked={usePrimaryMemberExit} disabled={disabled}
                  onChange={(event) => setUsePrimaryMemberExit(event.target.checked)} />
                {route.ipv4EgressId ? "IPv6 使用组员各自的出口 IP" : "使用组员各自的出口 IP"}
              </label> : null}
              {route.ipv4EgressId ? <label>IPv4 落地
                <select value={ipv4} onChange={(event) => setIPv4(event.target.value)} disabled={disabled}>
                  <option value="">保留固定落地</option>
                  {groups.filter((group) => group.id !== primary).map((group) => <option key={group.id} value={group.id}>{groupName(group.id)}</option>)}
                </select>
              </label> : null}
              {ipv4 ? <label className="gl-checkbox">
                <input type="checkbox" checked={useIPv4MemberExit} disabled={disabled}
                  onChange={(event) => setUseIPv4MemberExit(event.target.checked)} />
                IPv4 使用组员各自的出口 IP
              </label> : null}
              <div className="gl-pool-card-actions">
                <Button type="button" variant="outline" disabled={disabled || !route.enabled || (!primary && !ipv4)}
                  onClick={() => void change("prepare")}>准备落地组</Button>
              </div>
              {!route.enabled ? <p className="gl-context-copy">请先启用线路，再准备落地组。</p> : null}
            </>
          ) : <p className="gl-context-copy">入口需要支持落地组的运行版本。</p>}
        </>
      )}
    </section>
  );
}

export function landingGroupTopology(inventory: Inventory, names: Map<string, string>) {
  const active = inventory.routes.filter((route) => route.landingGroup?.active);
  if (active.length === 0) return { inventory, names };
  const groupIds = new Set(active.flatMap((route) =>
    [route.landingGroup?.primaryGroupId, route.landingGroup?.ipv4GroupId].filter((id): id is string => !!id),
  ));
  const displayNames = new Map(names);
  const runtimes = [...inventory.runtimes];
  for (const group of inventory.landingGroups ?? []) {
    if (!groupIds.has(group.id)) continue;
    displayNames.set(group.id, group.name);
    const ready = active.some(({ landingGroup: binding }) => binding?.applied && (
      binding.primaryGroupId === group.id && binding.primaryReadyIds.length > 0 ||
      binding.ipv4GroupId === group.id && binding.ipv4ReadyIds.length > 0
    ));
    runtimes.push({ id: group.id, role: "landing", runtimeReady: ready, revision: group.revision, reportedAt: "", peers: [] });
  }
  return {
    names: displayNames,
    inventory: {
      ...inventory,
      runtimes,
      routes: inventory.routes.map((route) => route.landingGroup?.active ? {
        ...route,
        egressId: route.landingGroup.primaryGroupId ?? route.egressId,
        ipv4EgressId: route.landingGroup.ipv4GroupId ?? route.ipv4EgressId,
      } : route),
    },
  };
}
