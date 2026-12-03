import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UserRound, X, ExternalLink, Link2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectControl } from "@/components/SelectControl";
import { PlanEditor } from "./ControlForms";
import { NodeLabel } from "./NodeLabel";
import { singleHopPublication, SingleHopPublishStatus } from "./SingleHopPublication";
import { SubscriptionAccess } from "./SubscriptionAccess";
import { SubscriptionOrderEditor } from "./SubscriptionOrder";
import { amount, formatNodeWithFlag, used } from "./control-format";
import type { Inventory } from "./control-types";
import { routeTopologyKind } from "./relay-pool-model";
import {
  accountDisplayLabel,
  deliveredRouteDisplayLabel,
  diagnoseEmptySubscription,
  evaluateTrackedRoutesInSubscription,
  routeSubscriptionItemId,
  type DeliveredRouteRef,
  type RecentRouteDelivery,
  type RouteAttention,
  type SubscriptionOrderStatus,
} from "./route-delivery";
import { usePrivacy } from "./PrivacyContext";

type Save = (operation: string, body: unknown) => Promise<boolean>;

export function AccountWorkspace({
  inventory,
  singleHopGuide = false,
  onDismissSingleHopGuide,
  active,
  disabled,
  save,
  token,
  tokenAccountId,
  createdAccountId,
  focusAccountRequest,
  recentDelivery,
  routeAttention,
  names,
  regions,
  now,
  syncSeq = 0,
  onRefreshInventory,
  onOpenNodes,
  onOpenRoutes,
  onOpenSubscriptionStatus,
  onViewRoute,
  onCreate,
}: {
  inventory: Inventory;
  singleHopGuide?: boolean;
  onDismissSingleHopGuide?: () => void;
  active: boolean;
  disabled: boolean;
  save: Save;
  token: string;
  tokenAccountId: string;
  createdAccountId: string;
  focusAccountRequest?: {
    seq: number;
    accountId: string;
    routeIds?: string[];
    focusSection?: "subscription";
  } | null;
  recentDelivery?: RecentRouteDelivery | null;
  routeAttention?: ReadonlyMap<string, RouteAttention>;
  names?: Map<string, string>;
  regions?: Map<string, string>;
  now?: number;
  syncSeq?: number;
  onRefreshInventory?: () => void | Promise<boolean>;
  onOpenNodes?: () => void;
  onOpenRoutes?: () => void;
  onOpenSubscriptionStatus: (accountId: string) => void;
  onViewRoute?: (routeId: string, accountId?: string) => void;
  onCreate: () => void;
}) {
  const privacy = usePrivacy();
  const [selected, setSelected] = useState("");
  const [closed, setClosed] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);
  const [missingFocusAccountId, setMissingFocusAccountId] = useState("");
  const [focusedRouteContext, setFocusedRouteContext] = useState<{ accountId: string; routeIds: string[] } | null>(null);
  const [pendingFocusRouteIds, setPendingFocusRouteIds] = useState<string[] | undefined>(undefined);
  const [pendingSubscriptionFocusSeq, setPendingSubscriptionFocusSeq] = useState(0);
  const [orderDirty, setOrderDirty] = useState(false);
  const [orderStatus, setOrderStatus] = useState<SubscriptionOrderStatus>();
  const [syncingAll, setSyncingAll] = useState(false);
  const [guideAccountId, setGuideAccountId] = useState("");
  const guideHeadingRef = useRef<HTMLHeadingElement>(null);
  const lastHandledFocusSeq = useRef(0);
  const subscriptionSectionRef = useRef<HTMLElement | null>(null);
  const subscriptionHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const hasUnsaved = dirty || orderDirty;

  const orderChanged = useCallback((value: boolean) => {
    setOrderDirty(value);
    if (!value) setPendingSelection(null);
  }, []);

  useEffect(() => {
    if (createdAccountId) {
      setSelected(createdAccountId);
      setClosed(false);
      setDirty(false);
      setOrderDirty(false);
      setMissingFocusAccountId("");
      setFocusedRouteContext(null);
      setPendingFocusRouteIds(undefined);
    }
  }, [createdAccountId]);

  // Explicit non-empty selected ID never silently falls back to accounts[0] if temporarily missing from local inventory
  const current = selected
    ? inventory.accounts.find((a) => a.account.id === selected)
    : inventory.accounts[0];
  const guideAccount = inventory.accounts.length === 1
    ? inventory.accounts[0]
    : inventory.accounts.find(({ account }) => account.id === guideAccountId);

  useEffect(() => {
    if (active && singleHopGuide) guideHeadingRef.current?.focus();
  }, [active, singleHopGuide]);

  const select = useCallback(
    (id: string) => {
      if (singleHopGuide) onDismissSingleHopGuide?.();
      if (hasUnsaved && id !== current?.account.id) {
        if (singleHopGuide && current) {
          setSelected(current.account.id);
          setClosed(false);
        }
        setPendingSelection(id);
        setPendingFocusRouteIds(undefined);
        return false;
      }
      if (id !== current?.account.id) {
        setDirty(false);
        setOrderDirty(false);
        setFocusedRouteContext(null);
        setPendingFocusRouteIds(undefined);
      }
      setMissingFocusAccountId("");
      setSelected(id);
      setClosed(false);
      return true;
    },
    [current?.account.id, hasUnsaved, onDismissSingleHopGuide, singleHopGuide],
  );

  // Exact accountId (+ optional routeIds & section focus) request from RouteCanvas / RouteWorkspace / persistent delivery banner.
  // Never auto-fetches credentials and never silently overwrites unsaved account/sort edits.
  useEffect(() => {
    if (!focusAccountRequest || focusAccountRequest.seq === lastHandledFocusSeq.current) return;
    lastHandledFocusSeq.current = focusAccountRequest.seq;
    const targetId = focusAccountRequest.accountId;
    const nextRouteIds = focusAccountRequest.routeIds?.length ? focusAccountRequest.routeIds : undefined;
    const exists = inventory.accounts.some((a) => a.account.id === targetId);
    if (!exists) {
      setMissingFocusAccountId(targetId);
      setPendingFocusRouteIds(nextRouteIds);
      if (!hasUnsaved) {
        // Clear stale inspector so mobile drawer never covers the missing-account refresh notice
        setSelected("");
        setClosed(true);
      }
      return;
    }
    setMissingFocusAccountId("");
    if (current?.account.id === targetId) {
      setSelected(targetId);
      setClosed(false);
      setFocusedRouteContext(nextRouteIds ? { accountId: targetId, routeIds: nextRouteIds } : null);
      setPendingFocusRouteIds(undefined);
      if (focusAccountRequest.focusSection === "subscription") {
        setPendingSubscriptionFocusSeq(focusAccountRequest.seq);
      }
      return;
    }
    if (hasUnsaved) {
      setPendingSelection(targetId);
      setPendingFocusRouteIds(nextRouteIds);
      return;
    }
    setDirty(false);
    setOrderDirty(false);
    setSelected(targetId);
    setClosed(false);
    setFocusedRouteContext(nextRouteIds ? { accountId: targetId, routeIds: nextRouteIds } : null);
    setPendingFocusRouteIds(undefined);
    if (focusAccountRequest.focusSection === "subscription") {
      setPendingSubscriptionFocusSeq(focusAccountRequest.seq);
    }
  }, [current?.account.id, focusAccountRequest, hasUnsaved, inventory.accounts]);

  // If a focused account was temporarily missing and appears after refresh, auto-select it cleanly
  useEffect(() => {
    if (!missingFocusAccountId) return;
    if (!inventory.accounts.some((a) => a.account.id === missingFocusAccountId)) return;
    const targetId = missingFocusAccountId;
    setMissingFocusAccountId("");
    if (hasUnsaved && current?.account.id !== targetId) {
      setPendingSelection(targetId);
      return;
    }
    setSelected(targetId);
    setClosed(false);
    setFocusedRouteContext(
      pendingFocusRouteIds?.length ? { accountId: targetId, routeIds: pendingFocusRouteIds } : null,
    );
    setPendingFocusRouteIds(undefined);
    if (focusAccountRequest?.accountId === targetId && focusAccountRequest.focusSection === "subscription") {
      setPendingSubscriptionFocusSeq(focusAccountRequest.seq);
    }
  }, [current?.account.id, focusAccountRequest, hasUnsaved, inventory.accounts, missingFocusAccountId, pendingFocusRouteIds]);

  // Land directly on the subscription section (scroll + focus heading) without ever auto-fetching credentials
  useEffect(() => {
    if (!pendingSubscriptionFocusSeq || !active || !current || closed) return;
    setPendingSubscriptionFocusSeq(0);
    subscriptionSectionRef.current?.scrollIntoView?.({ block: "start", behavior: "auto" });
    subscriptionHeadingRef.current?.focus?.({ preventScroll: false });
  }, [active, closed, current, pendingSubscriptionFocusSeq]);

  const readSubscriptionLink = (id: string) => {
    if (!select(id)) return;
    void save("account-subscription", { accountId: id });
  };

  const accountLabelFor = useCallback(
    (id: string) => privacy.accountName(id, accountDisplayLabel(inventory.accounts, id)),
    [inventory.accounts, privacy],
  );
  const resolvedNames = useMemo(
    () => privacy.displayNames(names ?? new Map<string, string>()),
    [names, privacy],
  );
  const trackedForCurrent = useMemo((): DeliveredRouteRef[] => {
    if (!current) return [];
    const accountId = current.account.id;
    if (focusedRouteContext && focusedRouteContext.accountId === accountId && focusedRouteContext.routeIds.length > 0) {
      return focusedRouteContext.routeIds.map((routeId): DeliveredRouteRef => {
        const live = inventory.routes.find((r) => r.id === routeId && r.accountId === accountId);
        if (live) {
          const entryName = resolvedNames.get(live.entryId) ?? (privacy.masked ? privacy.nodeName(live.entryId) : live.entryId);
          const egressName = resolvedNames.get(live.egressId) ?? (privacy.masked ? privacy.nodeName(live.egressId) : live.egressId);
          return {
            routeId: live.id,
            accountId: live.accountId,
            entryId: live.entryId,
            egressId: live.egressId,
            relayPoolId: live.relayPoolId,
            label: `${formatNodeWithFlag(entryName, regions?.get(live.entryId))} → ${formatNodeWithFlag(egressName, regions?.get(live.egressId))}`,
          };
        }
        const fromRecent = recentDelivery?.routes.find(
          (r) => r.routeId === routeId && r.accountId === accountId,
        );
        if (fromRecent) return fromRecent;
        return {
          routeId,
          accountId,
          entryId: "",
          egressId: "",
          label: privacy.identifier(routeId),
        };
      });
    }
    if (recentDelivery && recentDelivery.accountId === accountId) {
      return recentDelivery.routes;
    }
    return [];
  }, [current, focusedRouteContext, inventory.routes, privacy, recentDelivery, regions, resolvedNames]);

  const trackedPublishChecks = useMemo(
    () =>
      current && trackedForCurrent.length > 0
        ? evaluateTrackedRoutesInSubscription({
            inventory,
            accountId: current.account.id,
            trackedRoutes: trackedForCurrent,
            orderStatus,
            now: now ?? Date.now(),
            refreshPending: recentDelivery?.accountId === current.account.id && Boolean(recentDelivery.refreshPending),
            maskItemName: privacy.masked ? (name) => privacy.subscriptionItemName(name) : undefined,
            sanitizeError: privacy.masked ? privacy.sanitizeMessage : undefined,
          })
        : [],
    [current, inventory, now, orderStatus, privacy, recentDelivery?.accountId, recentDelivery?.refreshPending, trackedForCurrent],
  );

  const currentOrderMatchesAccount = orderStatus?.accountId === current?.account.id ? orderStatus : undefined;
  const anyTrackedPublished = trackedPublishChecks.some((check) => check.status === "published");
  const anyTrackedUnpublished = trackedPublishChecks.some((check) => check.status !== "published");
  const anyForwardingIssue = trackedPublishChecks.some((check) => {
    const attention = routeAttention?.get(check.routeRef.routeId);
    return check.routeStage.kind !== "verified" || Boolean(attention && !attention.backupAvailable);
  });
  const suggestConnection = !anyForwardingIssue && !anyTrackedUnpublished;
  const publishedItems =
    currentOrderMatchesAccount?.phase === "loaded" && !currentOrderMatchesAccount.staleDueToDraft
      ? currentOrderMatchesAccount.view?.items
      : undefined;
  const accountPublishableCount = publishedItems?.length ?? 0;
  const nativePublication = useMemo(() => singleHopPublication(publishedItems), [publishedItems]);
  const publishedBreakdown = useMemo(() => {
    if (!publishedItems?.length) return "";
    const routeKindsById = new Map(inventory.routes
      .filter((route) => route.accountId === current?.account.id)
      .map((route) => [routeSubscriptionItemId(route.id), routeTopologyKind(route)]));
    const counts = { native: 0, "two-hop": 0, pooled: 0, unknown: 0 };
    for (const item of publishedItems) {
      if (item.kind === "native") counts.native += 1;
      else if (item.kind === "route") counts[routeKindsById.get(item.id) ?? "unknown"] += 1;
      else counts.unknown += 1;
    }
    const parts = [`单跳 ${counts.native}`, `双跳 ${counts["two-hop"]}`, `三跳 ${counts.pooled}`];
    if (counts.unknown > 0) parts.push(`类型待确认 ${counts.unknown}`);
    return parts.join(" · ");
  }, [current?.account.id, inventory.routes, publishedItems]);
  const needsOrderRecovery =
    !currentOrderMatchesAccount ||
    currentOrderMatchesAccount.phase === "idle" ||
    currentOrderMatchesAccount.phase === "error" ||
    Boolean(currentOrderMatchesAccount.staleDueToDraft) ||
    accountPublishableCount === 0 ||
    anyTrackedUnpublished || anyForwardingIssue;
  const activeEndpoints = useMemo(
    () => inventory.endpoints.filter((endpoint) => !endpoint.retired),
    [inventory.endpoints],
  );
  const emptySubDiagnosis = useMemo(
    () =>
      current &&
      currentOrderMatchesAccount?.phase === "loaded" &&
      !currentOrderMatchesAccount.staleDueToDraft &&
      accountPublishableCount === 0
        ? diagnoseEmptySubscription({
            inventory,
            account: current,
            now: now ?? Date.now(),
            names: resolvedNames,
          })
        : null,
    [accountPublishableCount, current, currentOrderMatchesAccount, inventory, now, resolvedNames],
  );
  const orderRefreshToken = current
    ? `${current.account.desiredRevision}|${recentDelivery?.accountId === current.account.id ? recentDelivery.seq : 0}|${focusAccountRequest?.accountId === current.account.id ? focusAccountRequest.seq : 0}|${syncSeq}`
    : "";

  const syncRoutesAndSubscription = async () => {
    if (syncingAll) return;
    setSyncingAll(true);
    try {
      if (onRefreshInventory) {
        await onRefreshInventory();
      } else if (!orderDirty) {
        currentOrderMatchesAccount?.reload?.();
      }
    } finally {
      setSyncingAll(false);
    }
  };

  return (
    <div className="gl-split">
      <div className="gl-primary">
        {singleHopGuide && inventory.accounts.length ? (
          <section className="gl-message" aria-label="单跳订阅引导">
            <h2 ref={guideHeadingRef} tabIndex={-1}>单跳订阅</h2>
            <p>单跳由同一台入口接入和出网。可查看现有账户已授权入口的订阅，或新增独立账户。</p>
            {inventory.accounts.length > 1 ? (
              <SelectControl aria-label="选择现有订阅账户" value={guideAccount?.account.id ?? ""}
                onValueChange={setGuideAccountId} placeholder="选择账户"
                options={inventory.accounts.map(({ account }) => ({ value: account.id, label: accountLabelFor(account.id) }))}/>
            ) : null}
            {guideAccount ? (
              <p>
                {Array.isArray(guideAccount.entryIds)
                  ? guideAccount.entryIds.length > 0
                    ? `当前所选账户已授权 ${guideAccount.entryIds.length} 个单跳入口，可点击「查看现有订阅」核对完整入口与发布状态。`
                    : "当前所选账户暂无已授权的单跳入口（0 个），订阅不包含单跳节点；仍可查看现有订阅状态。"
                  : "当前接口未返回已授权入口列表，可点击「查看现有订阅」核对。"}
              </p>
            ) : null}
            <p>现有账户不能更改已授权的单跳入口。新增独立账户会生成新链接，需在客户端重新导入。原账户及用量保留。</p>
            <div className="gl-overview-actions">
              <Button type="button" disabled={!guideAccount}
                onClick={() => guideAccount && onOpenSubscriptionStatus(guideAccount.account.id)}>查看现有订阅</Button>
              <Button type="button" variant="outline" disabled={disabled || hasUnsaved} onClick={onCreate}>新增独立账户</Button>
            </div>
            <p>{hasUnsaved
              ? "请先在现有账户保存或放弃更改，再新增独立账户。"
              : "新账户有独立的订阅链接和用量记录。原账户继续使用原链接。"}</p>
          </section>
        ) : null}
        {missingFocusAccountId ? (
          <div className="gl-delivery-missing-bar" role="status">
            <span>目标账户（{privacy.identifier(missingFocusAccountId)}）暂未出现在当前本地清单中，请点击刷新状态后查看。</span>
            <div className="gl-delivery-missing-actions">
              {onRefreshInventory ? (
                <Button type="button" variant="outline" disabled={disabled} onClick={() => void onRefreshInventory()}>
                  <RefreshCw />
                  刷新状态
                </Button>
              ) : null}
              <Button type="button" variant="ghost" onClick={() => setMissingFocusAccountId("")}>
                收起提示
              </Button>
            </div>
          </div>
        ) : null}
        <div className="gl-table-scroll">
          <table className="gl-data-table gl-accounts">
            <thead>
              <tr>
                <th>账户名称</th>
                <th>状态</th>
                <th>已用流量 / 总额度</th>
                <th>下次重置</th>
                <th>
                  <span className="sr-only">账户操作</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {inventory.accounts.map((item) => {
                const value = used(item);
                const limit = BigInt(item.account.plan.totalBytes);
                const percentage =
                  limit > 0n
                    ? Math.min(100, Math.max(0, Number((BigInt(value) * 1000n) / limit) / 10))
                    : null;
                const displayLabel = accountLabelFor(item.account.id);
                return (
                  <tr
                    key={item.account.id}
                    data-account-id={item.account.id}
                    data-selected={!closed && current?.account.id === item.account.id}
                  >
                    <td>
                      <button className="gl-node-name" onClick={() => select(item.account.id)}>
                        <span className="gl-node-symbol">
                          <UserRound />
                        </span>
                        <strong>{displayLabel}</strong>
                      </button>
                    </td>
                    <td>
                      <span className="gl-status" data-tone={item.account.plan.enabled ? "good" : "muted"}>
                        {item.account.plan.enabled ? "启用" : "停用"}
                      </span>
                    </td>
                    <td className="gl-account-usage">
                      <strong>{amount(value)}</strong>
                      <span> / {limit > 0n ? amount(item.account.plan.totalBytes) : "未限额"}</span>
                      {percentage !== null ? (
                        <div
                          className="gl-usage-track"
                          role="progressbar"
                          aria-label={`${displayLabel} 周期用量`}
                          aria-valuenow={percentage}
                          aria-valuemin={0}
                          aria-valuemax={100}
                        >
                          <span style={{ width: `${percentage}%` }} />
                        </div>
                      ) : null}
                    </td>
                    <td className="gl-secondary">
                      {item.schedule.nextResetAt && !item.schedule.nextResetAt.startsWith("0001-")
                        ? new Date(item.schedule.nextResetAt).toLocaleDateString()
                        : "未设置"}
                    </td>
                    <td>
                      <div className="gl-row-actions">
                        <Button type="button" variant="outline" onClick={() => onOpenSubscriptionStatus(item.account.id)}>
                          查看订阅状态
                        </Button>
                        <Button variant="outline" onClick={() => select(item.account.id)}>
                          编辑配置
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!inventory.accounts.length ? (
            <div className="gl-empty">
              <UserRound />
              <h3>还没有账户</h3>
              {activeEndpoints.length === 0 ? (
                <>
                  <p>创建账户时必须勾选至少 1 个活跃入口节点（当前暂无可用活跃入口）。请先在「节点」页确认入口已登记、启用并上报，再回来新增账户。</p>
                  <div className="gl-overview-empty-actions">
                    {onOpenNodes ? (
                      <Button type="button" onClick={onOpenNodes}>
                        前往节点页检查
                      </Button>
                    ) : null}
                    <Button variant="outline" onClick={onCreate} disabled={disabled}>
                      新增账户
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <p>创建账户时需先勾选至少 1 个活跃入口（会授权单跳代理），创建后即可配置转发线路并查看订阅。</p>
                  <Button onClick={onCreate} disabled={disabled}>
                    新增账户
                  </Button>
                </>
              )}
            </div>
          ) : null}
        </div>
        <footer className="gl-list-footer">共 {inventory.accounts.length} 个账户</footer>
      </div>
      {current && !closed ? (
        <aside
          className="gl-inspector gl-account-inspector"
          data-account-id={current.account.id}
          data-mobile-open={!!selected && !singleHopGuide}
          aria-label="账户详情"
        >
          <header>
            <div>
              <h2>{accountLabelFor(current.account.id)}</h2>
              <span className="gl-status" data-tone={current.account.plan.enabled ? "good" : "muted"}>
                {current.account.plan.enabled ? "启用" : "停用"}
              </span>
            </div>
            <button
              className="gl-icon-button"
              aria-label="关闭账户详情"
              onClick={() => {
                if (hasUnsaved) {
                  setPendingSelection("@close");
                  return;
                }
                setDirty(false);
                setOrderDirty(false);
                setClosed(true);
                setSelected("");
              }}
            >
              <X />
            </button>
          </header>
          {pendingSelection ? (
            <div className="gl-unsaved" role="alert">
              <h3>有未保存的更改</h3>
              <p>当前账户的更改还没有保存。</p>
              <div>
                <Button variant="outline" onClick={() => setPendingSelection(null)}>
                  继续编辑
                </Button>
                <Button
                  onClick={() => {
                    setDirty(false);
                    setOrderDirty(false);
                    if (pendingSelection === "@close") {
                      setSelected("");
                      setClosed(true);
                      setFocusedRouteContext(null);
                    } else {
                      setSelected(pendingSelection);
                      setClosed(false);
                      setFocusedRouteContext(
                        pendingFocusRouteIds?.length
                          ? { accountId: pendingSelection, routeIds: pendingFocusRouteIds }
                          : null,
                      );
                      if (
                        focusAccountRequest?.accountId === pendingSelection &&
                        focusAccountRequest.focusSection === "subscription"
                      ) {
                        setPendingSubscriptionFocusSeq(focusAccountRequest.seq);
                      }
                    }
                    setPendingFocusRouteIds(undefined);
                    setPendingSelection(null);
                  }}
                >
                  放弃更改{pendingSelection === "@close" ? "并关闭" : "并切换"}
                </Button>
              </div>
            </div>
          ) : null}

          <section
            ref={subscriptionSectionRef}
            className="gl-account-subscription-section"
            aria-label="订阅访问"
          >
            <h3 ref={subscriptionHeadingRef} tabIndex={-1}>
              <Link2 />
              订阅访问
            </h3>

            {/* 4-stage factual subscription publishability status (reusing SubscriptionOrder single fetch) */}
            <div className="gl-sub-readiness-box" role="note">
              {!currentOrderMatchesAccount || currentOrderMatchesAccount.phase === "idle" ? (
                <p className="gl-context-copy">本账户可发布订阅状态尚未读取。</p>
              ) : currentOrderMatchesAccount.phase === "loading" ? (
                <p className="gl-context-copy">正在读取本账户当前可发布订阅节点…</p>
              ) : currentOrderMatchesAccount.phase === "error" ? (
                <p className="gl-context-copy">
                  订阅清单读取失败（{privacy.sanitizeMessage(currentOrderMatchesAccount.error) || "请稍后重试"}），暂无法确认可发布节点。
                </p>
              ) : currentOrderMatchesAccount.staleDueToDraft ? (
                <p className="gl-context-copy">
                  已保留排序草稿；清单尚未重新读取，下方「订阅排序」仍显示上次读取结果，保存顺序或点击「重新读取并放弃更改」后可确认最新可发布状态。
                </p>
              ) : accountPublishableCount > 0 ? (
                <p className="gl-context-copy">
                  本账户订阅当前有 <strong>{accountPublishableCount}</strong> 个可发布节点（{publishedBreakdown}）
                  {anyTrackedUnpublished ? "（请在下方逐条核对本次线路）" : ""}。
                </p>
              ) : (
                <div className="gl-sub-empty-diagnosis">
                  <p className="gl-context-copy">
                    本次读取的账户订阅清单为空。以下是可核对的账户与线路状态。
                  </p>
                  {emptySubDiagnosis ? (
                    <ul className="gl-sub-diagnosis-list">
                      {emptySubDiagnosis.items.map((item) => (
                        <li key={item.cause}>
                          <span>{item.cause}</span>{" "}
                          <span className="gl-secondary">{item.nextStep}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {emptySubDiagnosis ? (
                    <div className="gl-overview-actions">
                      {emptySubDiagnosis.items.some((item) => item.target === "nodes") && onOpenNodes ? (
                        <Button type="button" variant="outline" onClick={onOpenNodes}>
                          前往节点页检查
                        </Button>
                      ) : null}
                      {emptySubDiagnosis.items.some((item) => item.target === "routes") && onOpenRoutes ? (
                        <Button type="button" variant="outline" onClick={onOpenRoutes}>
                          前往线路页核对
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}

              <details className="gl-context-details gl-native-entries" open>
                <summary>
                  <strong>单跳入口发布状态</strong>
                  <span>
                    {Array.isArray(current.entryIds)
                      ? `${current.entryIds.length} 个已授权入口（不可修改）`
                      : "已授权入口列表未返回（不可修改）"}
                  </span>
                </summary>
                <p className="gl-context-copy">
                  {Array.isArray(current.entryIds)
                    ? current.entryIds.length === 0
                      ? "当前账户暂无已授权单跳入口（0 个），且无法向原账户补加；如需使用单跳入口，请新增独立账户。"
                      : "已授权入口在创建时确定，不能更改；如需使用其他入口，请新增独立账户。"
                    : "当前接口未返回已授权入口列表；已授权入口在创建时确定，不能更改。"}
                </p>
                {current.entryIds?.length ? (
                  <ul className="gl-overview-route-list" aria-label="本账户的单跳入口发布状态">
                    {current.entryIds.map((entryId) => (
                      <li className="gl-overview-route-row" key={entryId}>
                        <strong><NodeLabel name={resolvedNames.get(entryId) ?? privacy.nodeName(entryId)} regionCode={regions?.get(entryId)} /></strong>
                        <SingleHopPublishStatus inventory={inventory} account={current} entryId={entryId}
                          publication={nativePublication} now={now ?? Date.now()}/>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </details>

              {trackedPublishChecks.length > 0 ? (
                <ul className="gl-sub-tracked-list" aria-label="目标线路的订阅发布核对">
                  {trackedPublishChecks.map((check) => {
                    const probeReason = check.routeStage.kind === "verified" ? routeAttention?.get(check.routeRef.routeId)?.reason : undefined;
                    return (
                      <li
                        key={check.routeRef.routeId}
                        data-tracked-route-id={check.routeRef.routeId}
                        data-publish-status={check.status}
                      >
                        <div className="gl-sub-tracked-head">
                          <strong>{deliveredRouteDisplayLabel(check.routeRef, resolvedNames, regions)}</strong>
                          {onViewRoute ? (
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() => onViewRoute(check.routeRef.routeId, check.routeRef.accountId)}
                            >
                              查看线路
                            </Button>
                          ) : null}
                        </div>
                        <span className="gl-status" data-tone={check.tone}>
                          {check.summary}
                        </span>
                        <div className="gl-context-copy">
                          <span className="gl-status" data-tone={probeReason ? "warning" : check.routeStage.tone}>
                            转发状态 · {probeReason ?? check.routeStage.label}
                          </span>
                          {check.routeStage.kind !== "verified" ? <p>{check.routeStage.detail}</p> : null}
                          {probeReason ? <p>配置已核验。请查看线路探活记录。</p> : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : null}

              {anyForwardingIssue ? (
                <p className="gl-context-copy">请先核对上方线路的转发状态，待问题解除后再验证连接。</p>
              ) : anyTrackedPublished && !anyTrackedUnpublished ? (
                <p className="gl-context-copy">
                  目标线路已出现在本账户可发布订阅中。请点击下方「查看订阅链接」手动获取链接，并在客户端导入验证连通性。
                </p>
              ) : anyTrackedPublished && anyTrackedUnpublished ? (
                <p className="gl-context-copy">
                  提示：部分目标线路尚未确认进入本账户订阅，请核对上方每条线路状态后再决定是否分发；仍可按需手动查看该账户现有订阅。
                </p>
              ) : anyTrackedUnpublished ? (
                <p className="gl-context-copy">
                  提示：目标线路尚未确认进入本账户订阅，暂不建议现在分发新线路链接；仍可按需手动查看该账户现有订阅。
                </p>
              ) : null}

              {needsOrderRecovery && currentOrderMatchesAccount?.reload ? (
                orderDirty ? (
                  !currentOrderMatchesAccount.staleDueToDraft ? (
                    <p className="gl-context-copy">
                      当前有未保存的排序草稿；如需同步最新线路状态并重新读取可发布清单，请先在下方「订阅排序」保存顺序，或显式点击「重新读取并放弃更改」。
                    </p>
                  ) : null
                ) : (
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={disabled || syncingAll || currentOrderMatchesAccount.phase === "loading"}
                      onClick={() => void syncRoutesAndSubscription()}
                    >
                      <RefreshCw className={syncingAll ? "gl-spinning" : ""} />
                      同步线路状态并重新读取订阅清单
                    </Button>
                  </div>
                )
              ) : null}
            </div>

            <p>点「查看订阅链接」后可复制到客户端。链接含访问凭据，请私下保存。{suggestConnection ? "导入后选择目标节点并试连。" : ""}</p>
            <Button
              variant="outline"
              className="gl-wide"
              disabled={disabled}
              onClick={() => readSubscriptionLink(current.account.id)}
            >
              <ExternalLink />
              查看订阅链接
            </Button>
            {token && tokenAccountId === current.account.id ? (
              <SubscriptionAccess key={tokenAccountId + token} token={token} suggestConnection={suggestConnection} />
            ) : null}
          </section>

          <SubscriptionOrderEditor
            key={current.account.id}
            accountId={current.account.id}
            active={active}
            disabled={disabled}
            refreshToken={orderRefreshToken}
            save={save}
            onDirtyChange={orderChanged}
            onStatusChange={setOrderStatus}
          />

          <section className="gl-account-editor">
            <h3>额度与启停配置</h3>
            <label className="gl-readonly-field">
              账户名称
              <Input readOnly value={privacy.masked ? accountLabelFor(current.account.id) : current.account.displayName} title="当前接口不支持在线修改账户名称" />
            </label>
            <p className="gl-context-copy gl-account-rename-note">
              此表单仅调整额度、到期与启停，不支持在线修改账户名称（标识：<code>{privacy.identifier(current.account.id)}</code>）或更改已授权入口。新建账户属于独立身份，会生成新的订阅链接与独立用量账本，不会迁移原账户链接、额度计数或历史记录。
            </p>
            <PlanEditor
              key={`${current.account.id}/${current.account.desiredRevision}`}
              initial={current.account.plan}
              disabled={disabled}
              onDirtyChange={(value) => {
                setDirty(value);
                if (!value) setPendingSelection(null);
              }}
              onSave={(plan) =>
                save("account-plan", {
                  accountId: current.account.id,
                  expectedRevision: current.account.desiredRevision,
                  plan,
                })
              }
            />
          </section>
          <section>
            <h3>重置当前周期用量</h3>
            <Button
              className="gl-wide"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                if (window.confirm("只重置这个账户的本周期用量，保留原始计数、身份和历史。继续？"))
                  void save("account-reset", {
                    accountId: current.account.id,
                    expectedRevision: current.account.desiredRevision,
                  });
              }}
            >
              重置当前周期用量
            </Button>
          </section>
        </aside>
      ) : null}
    </div>
  );
}
