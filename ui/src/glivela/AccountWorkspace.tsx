import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UserRound, X, ExternalLink, Link2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PlanEditor } from "./ControlForms";
import { SubscriptionAccess } from "./SubscriptionAccess";
import { SubscriptionOrderEditor } from "./SubscriptionOrder";
import { amount, formatNodeWithFlag, used } from "./control-format";
import type { Inventory } from "./control-types";
import {
  accountDisplayLabel,
  deliveredRouteDisplayLabel,
  evaluateTrackedRoutesInSubscription,
  type DeliveredRouteRef,
  type RecentRouteDelivery,
  type SubscriptionOrderStatus,
} from "./route-delivery";

type Save = (operation: string, body: unknown) => Promise<boolean>;

export function AccountWorkspace({
  inventory,
  active,
  disabled,
  save,
  token,
  tokenAccountId,
  createdAccountId,
  focusAccountRequest,
  recentDelivery,
  names,
  regions,
  now,
  onRefreshInventory,
  onViewRoute,
  onCreate,
}: {
  inventory: Inventory;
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
  names?: Map<string, string>;
  regions?: Map<string, string>;
  now?: number;
  onRefreshInventory?: () => void;
  onViewRoute?: (routeId: string, accountId?: string) => void;
  onCreate: () => void;
}) {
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

  const select = useCallback(
    (id: string) => {
      if (hasUnsaved && id !== current?.account.id) {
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
    [current?.account.id, hasUnsaved],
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

  const subscription = (id: string) => {
    if (!select(id)) return;
    void save("account-subscription", { accountId: id });
  };

  const resolvedNames = useMemo(() => names ?? new Map<string, string>(), [names]);
  const trackedForCurrent = useMemo((): DeliveredRouteRef[] => {
    if (!current) return [];
    const accountId = current.account.id;
    if (focusedRouteContext && focusedRouteContext.accountId === accountId && focusedRouteContext.routeIds.length > 0) {
      return focusedRouteContext.routeIds.map((routeId): DeliveredRouteRef => {
        const live = inventory.routes.find((r) => r.id === routeId && r.accountId === accountId);
        if (live) {
          return {
            routeId: live.id,
            accountId: live.accountId,
            entryId: live.entryId,
            egressId: live.egressId,
            relayPoolId: live.relayPoolId,
            label: `${formatNodeWithFlag(resolvedNames.get(live.entryId) ?? live.entryId, regions?.get(live.entryId))} → ${formatNodeWithFlag(resolvedNames.get(live.egressId) ?? live.egressId, regions?.get(live.egressId))}`,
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
          label: routeId,
        };
      });
    }
    if (recentDelivery && recentDelivery.accountId === accountId) {
      return recentDelivery.routes;
    }
    return [];
  }, [current, focusedRouteContext, inventory.routes, recentDelivery, regions, resolvedNames]);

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
          })
        : [],
    [current, inventory, now, orderStatus, recentDelivery?.accountId, recentDelivery?.refreshPending, trackedForCurrent],
  );

  const currentOrderMatchesAccount = orderStatus?.accountId === current?.account.id ? orderStatus : undefined;
  const anyTrackedPublished = trackedPublishChecks.some((check) => check.status === "published");
  const anyTrackedUnpublished = trackedPublishChecks.some((check) => check.status !== "published");
  const allTrackedPublished =
    trackedPublishChecks.length > 0 && trackedPublishChecks.every((check) => check.status === "published");
  const accountPublishableCount =
    currentOrderMatchesAccount?.phase === "loaded" && currentOrderMatchesAccount.view?.available
      ? currentOrderMatchesAccount.view.items.length
      : 0;
  const needsOrderRecovery =
    !currentOrderMatchesAccount ||
    currentOrderMatchesAccount.phase === "idle" ||
    currentOrderMatchesAccount.phase === "error" ||
    Boolean(currentOrderMatchesAccount.staleDueToDraft) ||
    accountPublishableCount === 0 ||
    anyTrackedUnpublished;
  const orderRefreshToken = current
    ? `${current.account.desiredRevision}|${recentDelivery?.accountId === current.account.id ? recentDelivery.seq : 0}|${focusAccountRequest?.accountId === current.account.id ? focusAccountRequest.seq : 0}`
    : "";

  return (
    <div className="gl-split">
      <div className="gl-primary">
        {missingFocusAccountId ? (
          <div className="gl-delivery-missing-bar" role="status">
            <span>目标账户（{missingFocusAccountId}）暂未出现在当前本地清单中，请点击刷新状态后查看。</span>
            <div className="gl-delivery-missing-actions">
              {onRefreshInventory ? (
                <Button type="button" variant="outline" disabled={disabled} onClick={onRefreshInventory}>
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
                const displayLabel = accountDisplayLabel(inventory.accounts, item.account.id);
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
                          aria-label={`${item.account.displayName} 周期用量`}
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
                        <Button variant="outline" disabled={disabled} onClick={() => subscription(item.account.id)}>
                          查看订阅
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
              <p>创建账户后，即可分配入口并查看订阅。</p>
              <Button onClick={onCreate} disabled={disabled}>
                新增账户
              </Button>
            </div>
          ) : null}
        </div>
        <footer className="gl-list-footer">共 {inventory.accounts.length} 个账户</footer>
      </div>
      {current && !closed ? (
        <aside
          className="gl-inspector gl-account-inspector"
          data-account-id={current.account.id}
          data-mobile-open={!!selected}
          aria-label="账户详情"
        >
          <header>
            <div>
              <h2>{accountDisplayLabel(inventory.accounts, current.account.id)}</h2>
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
                  订阅清单读取失败（{currentOrderMatchesAccount.error ?? "请稍后重试"}），暂无法确认可发布节点。
                </p>
              ) : currentOrderMatchesAccount.staleDueToDraft ? (
                <p className="gl-context-copy">
                  当前保留你的排序草稿，下方「订阅排序」仅显示上次读取结果；保存顺序或点击「重新读取并放弃更改」后可确认最新可发布状态。
                </p>
              ) : accountPublishableCount > 0 ? (
                <p className="gl-context-copy">
                  本账户订阅当前有 <strong>{accountPublishableCount}</strong> 个可发布节点
                  {anyTrackedUnpublished ? "（请在下方逐条核对本次线路）" : ""}。
                </p>
              ) : (
                <p className="gl-context-copy">
                  本账户当前<strong>无可发布订阅节点</strong>（可能账户停用、配额受限或节点尚未就绪）。
                </p>
              )}

              {trackedPublishChecks.length > 0 ? (
                <ul className="gl-sub-tracked-list" aria-label="目标线路的订阅发布核对">
                  {trackedPublishChecks.map((check) => (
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
                    </li>
                  ))}
                </ul>
              ) : null}

              {allTrackedPublished ? (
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
                      当前有未保存的排序草稿；如需重新读取最新可发布清单，请先在下方「订阅排序」保存顺序，或显式点击「重新读取并放弃更改」。
                    </p>
                  ) : null
                ) : (
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={disabled || currentOrderMatchesAccount.phase === "loading"}
                      onClick={() => currentOrderMatchesAccount.reload?.()}
                    >
                      <RefreshCw />
                      重新读取订阅清单
                    </Button>
                  </div>
                )
              ) : null}
            </div>

            <p>订阅链接含访问凭据，请私下保存（仅在点击下方按钮后向控制端读取）。</p>
            <Button
              variant="outline"
              className="gl-wide"
              disabled={disabled}
              onClick={() => subscription(current.account.id)}
            >
              <ExternalLink />
              查看订阅链接
            </Button>
            {token && tokenAccountId === current.account.id ? (
              <SubscriptionAccess key={tokenAccountId + token} token={token} />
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
            <label className="gl-readonly-field">
              账户名称
              <Input readOnly value={current.account.displayName} title="当前接口不提供账户改名" />
            </label>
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
            <p>仅重置当前周期，保留原始计数、身份与历史。</p>
            <Button
              className="gl-wide"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                if (window.confirm("只重置此账户当前周期用量？原始计数、身份和历史保留。"))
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
