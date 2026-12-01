import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, CheckCircle2, RefreshCw, Search, Shuffle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SelectControl } from "@/components/SelectControl";
import type { Inventory } from "./control-types";
import { describeNonOwnedState, formatNodeWithFlag, nodeRegionSearchText } from "./control-format";
import { NodeLabel } from "./NodeLabel";
import { usePrivacy } from "./PrivacyContext";
import {
  accountDisplayLabel,
  accountOptionLabel,
  type DeliveredRouteRef,
  type RecentRouteDelivery,
} from "./route-delivery";
import type { RelayHostAddresses } from "./relay-pool-model";
import {
  createIdleSaveSession,
  type IngressFamilyChoice,
  type RouteCanvasPreset,
  type SaveSessionState,
} from "./route-canvas-model";
import {
  createInitialQuickAddDraft,
  defaultPoolExitAddress,
  evaluateQuickAddEntryCandidates,
  executeCorridorQuickAddSave,
  hasQuickAddSavedProgress,
  hasExistingCorridorRoute,
  isValidPoolExitAddress,
  poolExitAccounts,
  poolExitEntryIds,
  validateCorridorQuickAddDraft,
  type CorridorQuickAddDraft,
} from "./corridor-quick-add-model";

export function CorridorQuickAdd({
  inventory,
  names,
  regions,
  relayHostAddresses,
  now,
  busy,
  preset,
  onLockChange,
  executeBatch,
  onRefreshInventory,
  onDeliveryRecorded,
  onViewSavedRoute,
  onViewAccountSubscription,
  onSwitchToFullCanvas,
  onClose,
}: {
  inventory: Inventory;
  names: Map<string, string>;
  regions?: Map<string, string>;
  relayHostAddresses?: ReadonlyMap<string, RelayHostAddresses>;
  now: number;
  busy: boolean;
  preset: RouteCanvasPreset;
  onLockChange?: (locked: boolean) => void;
  executeBatch: (
    runner: (ops: {
      executeOp: <T>(operation: string, body: unknown) => Promise<T>;
      reloadInventory: () => Promise<Inventory>;
    }) => Promise<void>,
  ) => Promise<void>;
  onRefreshInventory: () => Promise<unknown>;
  onDeliveryRecorded?: (delivery: Omit<RecentRouteDelivery, "seq">) => void;
  onViewSavedRoute?: (routeId: string, delivery: Omit<RecentRouteDelivery, "seq">) => void;
  onViewAccountSubscription?: (accountId: string, delivery: Omit<RecentRouteDelivery, "seq">) => void;
  onSwitchToFullCanvas?: () => void;
  onClose: () => void;
}) {
  const privacy = usePrivacy();
  const formId = useId();
  const [draft, setDraft] = useState<CorridorQuickAddDraft>(() => createInitialQuickAddDraft(inventory, preset));
  const [session, setSession] = useState<SaveSessionState>(() => createIdleSaveSession());
  const [search, setSearch] = useState("");
  const [confirmFullCanvasSwitch, setConfirmFullCanvasSwitch] = useState(false);
  const addingExit = draft.exitAddresses !== undefined;

  const inventoryRef = useRef(inventory);
  inventoryRef.current = inventory;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const isOwned = inventory.state === "owned";
  const isSubmitting = session.phase === "saving" || session.phase === "reconciling";
  const partialProgress = hasQuickAddSavedProgress(draft);
  const hasUncertainWrite = Boolean(session.needsReconcile);
  const hasRowConflict = draft.lockedRows.some((row) => row.status === "reconciled-conflict");
  const draftLocked =
    !isOwned || busy || isSubmitting || partialProgress || hasUncertainWrite || hasRowConflict || session.phase === "done";
  const sheetLocked =
    isSubmitting || (session.phase !== "done" && (partialProgress || hasUncertainWrite || hasRowConflict));

  useEffect(() => {
    onLockChange?.(sheetLocked);
  }, [onLockChange, sheetLocked]);

  useEffect(() => {
    return () => {
      onLockChange?.(false);
    };
  }, [onLockChange]);

  // Auto-preselect when a single account arrives after mount (and no writes have begun)
  useEffect(() => {
    if (!addingExit && !draft.accountId && inventory.accounts.length === 1 && !partialProgress && !isSubmitting) {
      setDraft((prev) => (prev.accountId ? prev : { ...prev, accountId: inventory.accounts[0].account.id }));
    }
  }, [addingExit, draft.accountId, inventory.accounts, isSubmitting, partialProgress]);

  const displayInventory = useMemo(() => privacy.displayInventory(inventory), [inventory, privacy]);
  const displayNames = useMemo(() => privacy.displayNames(names), [names, privacy]);
  const nodeName = useCallback(
    (id: string) => displayNames.get(id) ?? (privacy.masked ? privacy.nodeName(id) : id),
    [displayNames, privacy],
  );
  const nodeLabelText = useCallback(
    (id: string) => formatNodeWithFlag(nodeName(id), regions?.get(id)),
    [nodeName, regions],
  );

  const selectedPool = useMemo(
    () =>
      draft.relayMode === "existing-pool"
        ? (inventory.relayPools ?? []).find((pool) => pool.id === draft.existingPoolId)
        : undefined,
    [draft.existingPoolId, draft.relayMode, inventory.relayPools],
  );

  const candidates = useMemo(
    () => addingExit ? [] : evaluateQuickAddEntryCandidates(displayInventory, displayNames, draft, now),
    [addingExit, displayInventory, displayNames, draft, now],
  );
  const accountOptions = useMemo(
    () => addingExit ? poolExitAccounts(inventory, draft.existingPoolId) : inventory.accounts,
    [addingExit, draft.existingPoolId, inventory],
  );
  const displayAccountOptions = useMemo(
    () => addingExit ? poolExitAccounts(displayInventory, draft.existingPoolId) : displayInventory.accounts,
    [addingExit, draft.existingPoolId, displayInventory],
  );
  const exitRuntimes = useMemo(
    () => new Map(inventory.runtimes.map((runtime) => [runtime.id, runtime])),
    [inventory.runtimes],
  );
  const visibleExitIds = useMemo(() => {
    if (!addingExit) return [];
    const query = search.trim().toLowerCase();
    const selected = new Set(draft.selectedExitIds);
    return draft.availableExitIds
      .filter((id) => selected.has(id) || nodeLabelText(id).toLowerCase().includes(query))
      .sort((a, b) => nodeName(a).localeCompare(nodeName(b)));
  }, [addingExit, draft.availableExitIds, draft.selectedExitIds, nodeLabelText, nodeName, search]);

  const validation = useMemo(
    () => validateCorridorQuickAddDraft(displayInventory, displayNames, draft, now, busy || isSubmitting),
    [busy, displayInventory, displayNames, draft, isSubmitting, now],
  );

  const eligibleEntries = useMemo(() => candidates.filter((item) => item.eligible), [candidates]);

  const filteredCandidates = useMemo(() => {
    const q = search.trim().toLocaleLowerCase();
    if (!q) return candidates;
    return candidates.filter(
      (item) =>
        item.name.toLocaleLowerCase().includes(q) ||
        (!privacy.masked && item.id.toLocaleLowerCase().includes(q)) ||
        nodeRegionSearchText(regions?.get(item.id)).toLocaleLowerCase().includes(q) ||
        item.reasons.some((r) => privacy.sanitizeMessage(r).toLocaleLowerCase().includes(q)) ||
        item.notes.some((n) => privacy.sanitizeMessage(n).toLocaleLowerCase().includes(q)),
    );
  }, [candidates, privacy, regions, search]);

  // Never hide a currently-selected entry so the operator can always uncheck it.
  const visibleSelectable = useMemo(
    () => filteredCandidates.filter((item) => item.eligible || item.selected),
    [filteredCandidates],
  );
  const visibleUnavailable = useMemo(
    () => filteredCandidates.filter((item) => !item.eligible && !item.selected),
    [filteredCandidates],
  );

  const updateDraftEditable = (updater: (prev: CorridorQuickAddDraft) => CorridorQuickAddDraft) => {
    if (draftLocked) return;
    setDraft((prev) => {
      const next = updater(prev);
      return next.lockedRows.length > 0 ? { ...next, lockedRows: [] } : next;
    });
    if (sessionRef.current.phase !== "idle") {
      setSession(createIdleSaveSession());
    }
  };

  const toggleEntry = (entryId: string) => {
    updateDraftEditable((prev) => {
      const exists = prev.selectedEntryIds.includes(entryId);
      return {
        ...prev,
        selectedEntryIds: exists
          ? prev.selectedEntryIds.filter((id) => id !== entryId)
          : [...prev.selectedEntryIds, entryId],
      };
    });
  };

  const selectAllEligible = () => {
    const ids = eligibleEntries.map((item) => item.id);
    if (ids.length === 0) return;
    updateDraftEditable((prev) => ({
      ...prev,
      selectedEntryIds: [...new Set([...prev.selectedEntryIds, ...ids])],
    }));
  };

  const clearSelectedEntries = () => {
    updateDraftEditable((prev) => ({
      ...prev,
      selectedEntryIds: [],
    }));
  };

  const toggleExit = (exitId: string) => {
    if (!addingExit && draft.availableExitIds.length <= 1) return;
    updateDraftEditable((prev) => {
      const exists = prev.selectedExitIds.includes(exitId);
      const exitAddresses = prev.exitAddresses;
      const runtime = exitRuntimes.get(exitId);
      return {
        ...prev,
        exitAddresses: exitAddresses && runtime && !exists && !exitAddresses[exitId]
          ? { ...exitAddresses, [exitId]: defaultPoolExitAddress(inventory, prev, runtime, relayHostAddresses?.get(exitId)) }
          : exitAddresses,
        selectedExitIds: exists
          ? prev.selectedExitIds.filter((id) => id !== exitId)
          : prev.availableExitIds.filter((id) => id === exitId || prev.selectedExitIds.includes(id)),
      };
    });
  };

  const buildDeliveryRecord = useCallback(
    (targetDraft: CorridorQuickAddDraft, targetSession: SaveSessionState): Omit<RecentRouteDelivery, "seq"> | null => {
      const savedRows = targetDraft.lockedRows.filter((row) => row.status === "saved");
      if (savedRows.length === 0 || !targetDraft.accountId) return null;
      const resolvedPoolId = targetDraft.relayMode === "existing-pool" ? targetDraft.existingPoolId || undefined : undefined;
      const routes: DeliveredRouteRef[] = savedRows.map((row) => ({
        routeId: row.routeId,
        accountId: targetDraft.accountId,
        entryId: row.entryId,
        egressId: row.egressId,
        relayPoolId: resolvedPoolId,
        label: `${nodeLabelText(row.entryId)} → ${nodeLabelText(row.egressId)}`,
      }));
      const refreshError = targetSession.refreshError || targetSession.reconcileError;
      return {
        source: "quick-add",
        accountId: targetDraft.accountId,
        routes,
        partial: savedRows.length < targetDraft.lockedRows.length,
        totalPlannedCount: targetDraft.lockedRows.length,
        refreshPending: Boolean(refreshError),
        refreshError,
      };
    },
    [nodeLabelText],
  );

  const handleConfirmOrRetrySave = async () => {
    if (isSubmitting || busy || !isOwned) return;
    if (!sessionRef.current.needsReconcile && !validation.valid) return;
    await executeBatch(async ({ executeOp, reloadInventory }) => {
      const outcome = await executeCorridorQuickAddSave({
        draft: draftRef.current,
        session: sessionRef.current,
        inventory: inventoryRef.current,
        names,
        now,
        executeOp,
        reloadInventory,
        onUpdate: (nextDraft, nextSession) => {
          draftRef.current = nextDraft;
          sessionRef.current = nextSession;
          setDraft(nextDraft);
          setSession(nextSession);
        },
      });
      const record = buildDeliveryRecord(outcome.draft, outcome.session);
      if (record) onDeliveryRecorded?.(record);
    });
  };

  const handleManualRefresh = async () => {
    if (isSubmitting || busy) return;
    try {
      await onRefreshInventory();
    } catch {
      // Refresh error is surfaced by Control shell or next retry reconciliation.
    }
  };

  const selectedAccount = accountOptions.find((a) => a.account.id === draft.accountId);
  const singleMatchingAccount =
    accountOptions.length === 1 && draft.accountId === accountOptions[0].account.id;
  const completedEntryIds = useMemo(() => {
    const done = new Set<string>();
    if (session.phase === "done") {
      for (const id of draft.selectedEntryIds) done.add(id);
      for (const row of draft.lockedRows) {
        if (row.status === "saved") done.add(row.entryId);
      }
      return done;
    }
    if (draft.lockedRows.length > 0) {
      const byEntry = new Map<string, boolean>();
      for (const row of draft.lockedRows) {
        const prev = byEntry.get(row.entryId) ?? true;
        byEntry.set(row.entryId, prev && row.status === "saved");
      }
      for (const [entryId, allSaved] of byEntry) {
        if (allSaved) done.add(entryId);
      }
    }
    return done;
  }, [draft.lockedRows, draft.selectedEntryIds, session.phase]);
  const needsExternalAck = Boolean(session.externalRevisionConflict);
  const canSwitchToFullCanvasInPartial = Boolean(
    onSwitchToFullCanvas && !partialProgress && !hasUncertainWrite && !hasRowConflict,
  );
  const hasUnsavedQuickAddDraft =
    !addingExit &&
    session.phase === "idle" &&
    ((accountOptions.length > 1 && draft.accountId !== preset.corridorAccountId && Boolean(draft.accountId)) ||
      draft.selectedEntryIds.length > 0 ||
      draft.advanced.udp ||
      draft.advanced.hideNative ||
      draft.advanced.ingressFamily !== "auto" ||
      (draft.availableExitIds.length > 1 && draft.selectedExitIds.length !== draft.availableExitIds.length));

  const requestSwitchToFullCanvas = () => {
    if (!onSwitchToFullCanvas) return;
    if (hasUnsavedQuickAddDraft) {
      setConfirmFullCanvasSwitch(true);
      return;
    }
    onSwitchToFullCanvas();
  };
  const canRetry =
    session.phase === "partial" &&
    !isSubmitting &&
    !busy &&
    isOwned &&
    (Boolean(session.needsReconcile) || validation.valid) &&
    !hasRowConflict &&
    (!session.externalRevisionConflict ||
      session.acknowledgedExternalRevision === session.externalRevisionConflict.actualRevision);

  const readyPoolMembers = selectedPool
    ? selectedPool.members.filter((m) => !m.drained && !m.nodeSuspended && m.runtimeReady).length
    : 0;
  const allEligibleSelected =
    eligibleEntries.length > 0 && eligibleEntries.every((item) => draft.selectedEntryIds.includes(item.id));
  const showUnavailableExpanded = visibleSelectable.length === 0 || search.trim() !== "";
  const isMultiExit = draft.availableExitIds.length > 1;
  const isPoolCorridor = draft.relayMode === "existing-pool";

  return (
    <div
      className="gl-qa-root"
      data-corridor-quick-add="true"
      data-corridor-id={draft.corridorId || undefined}
      data-corridor-kind={draft.corridorKind}
      data-submitting={isSubmitting || undefined}
    >
      {!isOwned ? (
        <p role="alert" className="gl-inline-error">
          {describeNonOwnedState(inventory.state).shortReason}
        </p>
      ) : null}

      {/* Compact read-only corridor target summary + exit toggle chips when multi-exit */}
      <section className="gl-qa-context" aria-label="目标走廊配置">
        {isPoolCorridor ? (
          <>
            <div className="gl-qa-context-row">
              <span className="gl-qa-context-label">
                <Shuffle aria-hidden="true" />
                三跳代理
              </span>
              <div className="gl-qa-context-value">
                <strong>{selectedPool ? privacy.poolName(selectedPool.id, selectedPool.name) : privacy.poolName(draft.existingPoolId)}</strong>
                <small>入口 → 中转池成员 → 出口</small>
                {selectedPool ? (
                  <small>
                    {readyPoolMembers}/{selectedPool.members.length} 成员就绪 · 复用原池
                  </small>
                ) : null}
              </div>
            </div>
            {!addingExit ? <div className="gl-qa-context-row gl-qa-context-exits">
              <span className="gl-qa-context-label">
                <ArrowRight aria-hidden="true" />
                目标出口{isMultiExit ? `（${draft.selectedExitIds.length}/${draft.availableExitIds.length}）` : ""}
              </span>
              <div className="gl-qa-exit-list" role={isMultiExit ? "group" : undefined} aria-label="走廊目标出口">
                {draft.availableExitIds.map((exitId) => {
                  const checked = draft.selectedExitIds.includes(exitId);
                  if (!isMultiExit) {
                    return (
                      <span key={exitId} className="gl-qa-exit-static">
                        <NodeLabel name={nodeName(exitId)} regionCode={regions?.get(exitId)} />
                      </span>
                    );
                  }
                  return (
                    <button
                      key={exitId}
                      type="button"
                      className="gl-qa-exit-chip"
                      aria-pressed={checked}
                      data-selected={checked || undefined}
                      disabled={draftLocked}
                      onClick={() => toggleExit(exitId)}
                    >
                      <span className="gl-qa-exit-check" aria-hidden="true">
                        {checked ? <Check /> : null}
                      </span>
                      <NodeLabel name={nodeName(exitId)} regionCode={regions?.get(exitId)} />
                    </button>
                  );
                })}
              </div>
              {isMultiExit ? (
                <p className="gl-qa-context-hint">
                  默认全选当前走廊出口，点按可取消不需要的出口；已存在的线路组合会自动跳过。
                </p>
              ) : null}
            </div> : null}
          </>
        ) : (
          <div className="gl-qa-context-row">
            <span className="gl-qa-context-label">
              <ArrowRight aria-hidden="true" />
              双跳代理
            </span>
            <div className="gl-qa-context-value">
              <strong>
                {draft.availableExitIds[0] ? (
                  <NodeLabel
                    name={nodeName(draft.availableExitIds[0])}
                    regionCode={regions?.get(draft.availableExitIds[0])}
                  />
                ) : (
                  "—"
                )}
              </strong>
              <small>入口 → 出口</small>
            </div>
          </div>
        )}

        {singleMatchingAccount ? (
          <div className="gl-qa-account-inline" data-account-id={accountOptions[0].account.id}>
            所属账户：{accountOptionLabel(displayInventory.accounts, displayAccountOptions[0])}
          </div>
        ) : null}
      </section>

      {accountOptions.length === 0 ? (
        <p role="alert" className="gl-status" data-tone="warning">
          {addingExit ? "此池暂无可复用的现有入口。" : "当前暂无可用账户，请先在「账户」页新增账户。"}
        </p>
      ) : !singleMatchingAccount ? (
        <div className="gl-qa-account-select">
          <Field>
            <FieldLabel htmlFor={`${formId}-account`}>所属账户</FieldLabel>
            <SelectControl
              id={`${formId}-account`}
              aria-label="线路所属账户"
              disabled={draftLocked}
              value={selectedAccount ? draft.accountId : ""}
              onValueChange={(value) => {
                const account = accountOptions.find((item) => item.account.id === value);
                updateDraftEditable((prev) => ({
                  ...prev,
                  accountId: value,
                  selectedEntryIds: addingExit
                    ? account ? poolExitEntryIds(inventory, prev.existingPoolId, account) : []
                    : prev.selectedEntryIds,
                }));
              }}
              placeholder="请选择所属账户…"
              options={displayAccountOptions.map((item) => ({
                value: item.account.id,
                label: accountOptionLabel(displayInventory.accounts, item),
              }))}
            />
            {draft.accountId && !selectedAccount ? (
              <FieldDescription>原选账户已不在当前清单中，请重新选择可用账户。</FieldDescription>
            ) : null}
          </Field>
        </div>
      ) : null}

      {addingExit ? (
        <section className="gl-qa-picker" aria-label="选择固定出口">
          {draft.selectedEntryIds.length > 0 ? (
            <p className="gl-qa-context-hint">
              沿用 {draft.selectedEntryIds.length} 个入口 · {draft.selectedEntryIds.map(nodeLabelText).join("、")}
            </p>
          ) : null}
          <div className="gl-qa-picker-title">
            <h3>选择固定出口</h3>
            <span className="gl-rc-count-pill">已选 {draft.selectedExitIds.length} 台</span>
          </div>
          {draft.availableExitIds.length > 5 ? (
            <label className="gl-search gl-qa-search">
              <Search aria-hidden="true" />
              <input
                aria-label="搜索固定出口"
                placeholder="搜索出口名称…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
          ) : null}
          {visibleExitIds.length === 0 ? (
            <p className="gl-qa-empty">{search.trim() ? "未找到匹配的出口。" : "当前暂无可添加的落地节点。"}</p>
          ) : null}
          <ul className="gl-qa-entry-list" aria-label="可添加的固定出口">
            {visibleExitIds.map((id) => {
              const checked = draft.selectedExitIds.includes(id);
              const address = draft.exitAddresses?.[id] ?? "";
              const alreadyConnected = draft.selectedEntryIds.length > 0 && draft.selectedEntryIds.every((entryId) =>
                hasExistingCorridorRoute(inventory.routes, draft.accountId, entryId, draft.relayMode, draft.existingPoolId, id, true),
              );
              const validAddress = isValidPoolExitAddress(address);
              const fieldId = `${formId}-landing-${id}`;
              return (
                <li key={id}>
                  <label className="gl-qa-entry-row" data-selected={checked || undefined}>
                    <input
                      type="checkbox"
                      aria-label={`选择出口 ${nodeName(id)}`}
                      checked={checked}
                      disabled={draftLocked || !selectedAccount || (!checked && alreadyConnected)}
                      onChange={() => toggleExit(id)}
                    />
                    <span className="gl-qa-entry-main">
                      <strong><NodeLabel name={nodeName(id)} regionCode={regions?.get(id)} /></strong>
                      {alreadyConnected ? (
                        <small className="gl-qa-entry-note">已接入全部入口</small>
                      ) : !exitRuntimes.get(id)?.runtimeReady ? (
                        <small className="gl-qa-entry-note">等待节点就绪</small>
                      ) : null}
                    </span>
                  </label>
                  {checked && !alreadyConnected ? (
                    <Field className="mt-2">
                      <FieldLabel htmlFor={fieldId}>落地连接地址</FieldLabel>
                      <Input
                        id={fieldId}
                        type={privacy.masked ? "password" : "text"}
                        aria-label={`${nodeName(id)}的落地连接地址`}
                        aria-invalid={!validAddress}
                        aria-describedby={!validAddress ? `${fieldId}-help` : undefined}
                        autoComplete="off"
                        spellCheck={false}
                        value={address}
                        disabled={draftLocked}
                        onChange={(event) => {
                          const value = event.target.value;
                          updateDraftEditable((prev) => ({
                            ...prev,
                            exitAddresses: { ...prev.exitAddresses, [id]: value },
                          }));
                        }}
                      />
                      {!validAddress ? <FieldDescription id={`${fieldId}-help`}>填写这台落地的公网 IPv4 或 IPv6 地址。</FieldDescription> : null}
                    </Field>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : <section className="gl-qa-picker" aria-label="选择入口节点">
        <header className="gl-qa-picker-head">
          <div className="gl-qa-picker-title">
            <h3>选择入口节点</h3>
            <span className="gl-rc-count-pill">
              {draft.selectedEntryIds.length > 0
                ? `已选 ${draft.selectedEntryIds.length} 台`
                : `可选 ${eligibleEntries.length} 台`}
            </span>
          </div>
          {!draftLocked && (eligibleEntries.length > 1 || draft.selectedEntryIds.length > 0) ? (
            <div className="gl-qa-picker-bulk">
              {eligibleEntries.length > 1 && !allEligibleSelected ? (
                <Button type="button" variant="ghost" onClick={selectAllEligible}>
                  全选（{eligibleEntries.length}）
                </Button>
              ) : null}
              {draft.selectedEntryIds.length > 0 ? (
                <Button type="button" variant="ghost" onClick={clearSelectedEntries}>
                  清空
                </Button>
              ) : null}
            </div>
          ) : null}
        </header>

        {candidates.length > 5 ? (
          <label className="gl-search gl-qa-search">
            <Search />
            <input
              aria-label="搜索入口节点"
              placeholder="搜索入口名称或状态…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        ) : null}

        {visibleSelectable.length === 0 ? (
          <p className="gl-qa-empty">
            {search.trim()
              ? "当前搜索下没有可添加的入口节点。"
              : candidates.length > 0 && candidates.every((c) => c.alreadyCoversAllSelectedExits)
                ? "所有入口均已接入当前所选出口。"
                : "当前暂无可添加到此走廊的合资格入口。"}
          </p>
        ) : (
          <ul className="gl-qa-entry-list" aria-label="可添加的入口节点">
            {visibleSelectable.map((item) => {
              const isCompletedEntry = completedEntryIds.has(item.id);
              const invalidSelected = item.selected && !item.eligible && !isCompletedEntry;
              return (
                <li key={item.id}>
                  <label
                    className="gl-qa-entry-row"
                    data-entry-id={item.id}
                    data-selected={item.selected || undefined}
                    data-invalid={invalidSelected || undefined}
                  >
                    <input
                      type="checkbox"
                      aria-label={`选择入口 ${item.name}`}
                      checked={item.selected}
                      disabled={draftLocked || (!item.eligible && !item.selected)}
                      onChange={() => toggleEntry(item.id)}
                    />
                    <span className="gl-qa-entry-main">
                      <strong>
                        <NodeLabel name={item.name} regionCode={regions?.get(item.id)} />
                      </strong>
                      {isCompletedEntry ? (
                        <small className="gl-qa-entry-note">本次已添加</small>
                      ) : item.reasons.length > 0 ? (
                        <small className="gl-qa-entry-reason">{item.reasons.map((r) => privacy.sanitizeMessage(r)).join("；")}</small>
                      ) : item.notes.length > 0 ? (
                        <small className="gl-qa-entry-note">{item.notes.map((n) => privacy.sanitizeMessage(n)).join(" · ")}</small>
                      ) : null}
                    </span>
                    {isMultiExit && item.newRouteCount > 0 && !invalidSelected && !isCompletedEntry ? (
                      <span className="gl-qa-entry-badge">+{item.newRouteCount} 条</span>
                    ) : null}
                  </label>
                </li>
              );
            })}
          </ul>
        )}

        {visibleUnavailable.length > 0 ? (
          showUnavailableExpanded ? (
            <div className="gl-qa-unavailable-block">
              <p className="gl-qa-unavailable-heading">已接入或暂不可选（{visibleUnavailable.length} 台）</p>
              <ul className="gl-qa-unavailable-list" aria-label="已接入或暂不可选的入口节点">
                {visibleUnavailable.map((item) => (
                  <li
                    key={item.id}
                    className="gl-qa-unavailable-row"
                    data-entry-id={item.id}
                    data-already-covered={item.alreadyCoversAllSelectedExits || undefined}
                  >
                    <span className="gl-qa-unavailable-name">
                      <NodeLabel name={item.name} regionCode={regions?.get(item.id)} />
                    </span>
                    <small className={item.alreadyCoversAllSelectedExits ? "gl-qa-entry-note" : "gl-qa-entry-reason"}>
                      {item.reasons.map((r) => privacy.sanitizeMessage(r)).join("；")}
                    </small>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <details className="gl-qa-unavailable">
              <summary>已接入当前走廊或暂不可选（{visibleUnavailable.length} 台）</summary>
              <ul className="gl-qa-unavailable-list" aria-label="已接入或暂不可选的入口节点">
                {visibleUnavailable.map((item) => (
                  <li
                    key={item.id}
                    className="gl-qa-unavailable-row"
                    data-entry-id={item.id}
                    data-already-covered={item.alreadyCoversAllSelectedExits || undefined}
                  >
                    <span className="gl-qa-unavailable-name">
                      <NodeLabel name={item.name} regionCode={regions?.get(item.id)} />
                    </span>
                    <small className={item.alreadyCoversAllSelectedExits ? "gl-qa-entry-note" : "gl-qa-entry-reason"}>
                      {item.reasons.map((r) => privacy.sanitizeMessage(r)).join("；")}
                    </small>
                  </li>
                ))}
              </ul>
            </details>
          )
        ) : null}
      </section>}

      {!addingExit ? <details className="gl-rc-advanced">
        <summary>
          高级选项（默认：UDP {draft.advanced.udp ? "开启" : "关闭"} · 单跳 VLESS
          {draft.advanced.hideNative ? "隐藏" : "保留"}
          {isPoolCorridor ? ` · 地址族 ${draft.advanced.ingressFamily}` : ""}）
        </summary>
        <div className="gl-rc-advanced-body">
          <div className="gl-rc-advanced-toggles">
            <Field>
              <FieldLabel className="gl-toggle-label" htmlFor={`${formId}-udp`}>
                启用 UDP（XUDP）
                <input
                  id={`${formId}-udp`}
                  className="gl-toggle"
                  type="checkbox"
                  role="switch"
                  disabled={draftLocked}
                  checked={draft.advanced.udp}
                  onChange={(e) =>
                    updateDraftEditable((prev) => ({
                      ...prev,
                      advanced: { ...prev.advanced, udp: e.target.checked },
                    }))
                  }
                />
              </FieldLabel>
              <FieldDescription>在既有 SS2022 TCP 隧道内承载 XUDP；UDP 443 保持阻断。</FieldDescription>
            </Field>
            <Field>
              <FieldLabel className="gl-toggle-label" htmlFor={`${formId}-hide-native`}>
                隐藏单跳 VLESS
                <input
                  id={`${formId}-hide-native`}
                  className="gl-toggle"
                  type="checkbox"
                  role="switch"
                  disabled={draftLocked}
                  checked={draft.advanced.hideNative}
                  onChange={(e) =>
                    updateDraftEditable((prev) => ({
                      ...prev,
                      advanced: { ...prev.advanced, hideNative: e.target.checked },
                    }))
                  }
                />
              </FieldLabel>
              <FieldDescription>仅对当前所选账户与入口生效：在订阅中隐藏该入口的单跳 VLESS 节点，保留转发线路、其他账户与其他入口，不影响原身份与历史流量。</FieldDescription>
            </Field>
          </div>
          {isPoolCorridor ? (
            <Field>
              <FieldLabel htmlFor={`${formId}-ingress-family`}>入口到中转地址族</FieldLabel>
              <SelectControl
                id={`${formId}-ingress-family`}
                aria-label="入口到中转地址族"
                disabled={draftLocked}
                value={draft.advanced.ingressFamily}
                onValueChange={(value) =>
                  updateDraftEditable((prev) => ({
                    ...prev,
                    advanced: { ...prev.advanced, ingressFamily: value as IngressFamilyChoice },
                  }))
                }
                options={[
                  { value: "auto", label: "自动（优先兼容的 IPv6 / IPv4）" },
                  { value: "ipv4", label: "仅 IPv4" },
                  { value: "ipv6", label: "仅 IPv6" },
                ]}
              />
            </Field>
          ) : null}
        </div>
      </details> : null}

      {/* Deduplication note (when partially skipping existing combinations) */}
      {session.phase === "idle" && validation.skippedExistingCount > 0 && validation.plannedCount > 0 ? (
        <p className="gl-qa-skip-note" role="status">
          已自动跳过 {validation.skippedExistingCount} 条已存在的同走廊线路，本次将新增 {validation.plannedCount} 条。
        </p>
      ) : null}

      {/* Blocking Errors (only real blockers; never screamed before the user picks an entry) */}
      {(session.phase === "idle" || (session.phase === "partial" && !session.needsReconcile)) &&
      validation.blockingErrors.length > 0 ? (
        <div className="gl-rc-alerts" role="alert">
          <h4>{session.phase === "partial" ? "当前清单已变化，重试前需先满足以下条件：" : "暂无法提交："}</h4>
          <ul>
            {validation.blockingErrors.map((msg) => (
              <li key={msg}>{privacy.sanitizeMessage(msg)}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Runtime Notices */}
      {validation.runtimeNotices.length > 0 && session.phase !== "done" && (draft.selectedEntryIds.length > 0 || draft.lockedRows.length > 0) ? (
        <div className="gl-rc-notices" role="note">
          <strong>提示（配置符合条件，但运行态尚需节点同步或恢复）：</strong>
          <ul>
            {validation.runtimeNotices.map((msg) => (
              <li key={msg}>{privacy.sanitizeMessage(msg)}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Execution Progress & Per-row Reconciliation Status */}
      {session.phase !== "idle" ? (
        <div className="gl-rc-progress-panel" role="status" aria-live="polite" data-save-phase={session.phase}>
          <p className="gl-rc-progress-summary">
            {session.phase === "done" ? <CheckCircle2 aria-hidden="true" /> : null}
            {privacy.sanitizeMessage(session.summaryMessage)}
          </p>
          {session.reconcileError ? (
            <p className="gl-inline-error">回读状态失败详情：{privacy.sanitizeMessage(session.reconcileError)}</p>
          ) : null}

          {needsExternalAck && session.externalRevisionConflict ? (
            <label className="gl-rc-ack-box">
              <input
                type="checkbox"
                checked={session.acknowledgedExternalRevision === session.externalRevisionConflict.actualRevision}
                onChange={(e) =>
                  setSession((prev) => ({
                    ...prev,
                    acknowledgedExternalRevision: e.target.checked
                      ? prev.externalRevisionConflict?.actualRevision
                      : undefined,
                  }))
                }
              />
              <span>
                我已核对账户「{selectedAccount ? accountDisplayLabel(displayInventory.accounts, selectedAccount.account.id) : privacy.accountName(draft.accountId)}」当前修订 R
                {session.externalRevisionConflict.actualRevision}，确认仅继续提交待保存项（不覆盖他人更改）。
              </span>
            </label>
          ) : null}

          {draft.lockedRows.length > 0 ? (
            <ul className="gl-rc-result-list" aria-label="逐项提交状态">
              {draft.lockedRows.map((row) => (
                <li
                  key={row.routeId}
                  className="gl-rc-result-row"
                  data-row-status={row.status}
                  data-route-id={row.routeId}
                >
                  <span>
                    <NodeLabel name={nodeName(row.entryId)} regionCode={regions?.get(row.entryId)} /> →{" "}
                    <NodeLabel name={nodeName(row.egressId)} regionCode={regions?.get(row.egressId)} />
                  </span>
                  <div className="gl-rc-result-row-right">
                    <span
                      className="gl-status"
                      data-tone={
                        row.status === "saved"
                          ? "good"
                          : row.status === "failed" || row.status === "reconciled-conflict"
                            ? "bad"
                            : "muted"
                      }
                    >
                      {row.status === "saved"
                        ? row.reconciledFromInventory
                          ? "已保存（回读确认）"
                          : "控制端已接受"
                        : row.status === "saving"
                          ? "提交中…"
                          : row.status === "reconciled-conflict"
                            ? `冲突：${privacy.sanitizeMessage(row.error ?? "")}`
                            : row.status === "failed"
                              ? `失败：${privacy.sanitizeMessage(row.error ?? "")}`
                              : "待保存"}
                    </span>
                    {session.phase === "done" && row.status === "saved" && onViewSavedRoute && !isSubmitting ? (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          const rec = buildDeliveryRecord(draft, session);
                          if (rec) onViewSavedRoute(row.routeId, rec);
                        }}
                      >
                        查看线路
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {confirmFullCanvasSwitch && onSwitchToFullCanvas ? (
        <div className="gl-unsaved" role="alert">
          <h3>切换将放弃当前快捷选择草稿</h3>
          <p>当前已勾选 {draft.selectedEntryIds.length} 台入口或修改了选项，改用完整线路画布会重置这些选择，不会发起任何写入。</p>
          <div>
            <Button type="button" variant="outline" onClick={() => setConfirmFullCanvasSwitch(false)}>
              继续当前选择
            </Button>
            <Button
              type="button"
              onClick={() => {
                setConfirmFullCanvasSwitch(false);
                onSwitchToFullCanvas();
              }}
            >
              放弃草稿并切换
            </Button>
          </div>
        </div>
      ) : null}

      {/* Footer Actions */}
      <footer className="gl-qa-footer">
        {session.phase === "done" ? (
          <div className="gl-qa-footer-right">
            {(() => {
              const delivery = buildDeliveryRecord(draft, session);
              const firstSavedId = delivery?.routes[0]?.routeId;
              return (
                <>
                  {delivery && onViewAccountSubscription ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => onViewAccountSubscription(delivery.accountId, delivery)}
                    >
                      查看账户订阅清单
                    </Button>
                  ) : null}
                  {delivery && onViewSavedRoute && firstSavedId ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => onViewSavedRoute(firstSavedId, delivery)}
                    >
                      查看刚保存的线路
                    </Button>
                  ) : null}
                  <Button type="button" onClick={onClose}>
                    完成
                  </Button>
                </>
              );
            })()}
          </div>
        ) : session.phase === "partial" ? (
          <>
            <div className="gl-qa-footer-left">
              {canSwitchToFullCanvasInPartial ? (
                <Button type="button" variant="ghost" disabled={isSubmitting} onClick={onSwitchToFullCanvas}>
                  改用完整线路画布
                </Button>
              ) : null}
            </div>
            <div className="gl-qa-footer-right">
              <Button type="button" variant="outline" disabled={isSubmitting || busy} onClick={() => void handleManualRefresh()}>
                <RefreshCw />
                刷新状态
              </Button>
              <Button type="button" variant="outline" disabled={isSubmitting} onClick={onClose}>
                {partialProgress || hasUncertainWrite ? "关闭（保留已保存项）" : "关闭"}
              </Button>
              <Button type="button" disabled={!canRetry} onClick={() => void handleConfirmOrRetrySave()}>
                仅重试待保存项（剩余 {validation.pendingCount} 条）
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="gl-qa-footer-left">
              {onSwitchToFullCanvas ? (
                <Button type="button" variant="ghost" disabled={isSubmitting} onClick={requestSwitchToFullCanvas}>
                  改用完整线路画布
                </Button>
              ) : null}
            </div>
            <div className="gl-qa-footer-right">
              <Button type="button" variant="outline" disabled={isSubmitting} onClick={onClose}>
                取消
              </Button>
              <Button
                type="button"
                disabled={!validation.valid || isSubmitting || busy || !isOwned}
                onClick={() => void handleConfirmOrRetrySave()}
              >
                {isSubmitting
                  ? "正在提交…"
                  : addingExit && draft.selectedExitIds.length === 0
                    ? "请选择固定出口"
                  : validation.needsEntrySelection
                    ? "请选择入口节点"
                    : validation.plannedCount > 0
                      ? `确认添加（${validation.plannedCount} 条线路）`
                      : "确认添加"}
              </Button>
            </div>
          </>
        )}
      </footer>
    </div>
  );
}
