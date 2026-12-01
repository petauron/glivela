import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Copy,
  GripVertical,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Server,
  Shuffle,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectControl } from "@/components/SelectControl";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import type { Inventory, RelayPoolMember } from "./control-types";
import { NodeLabel } from "./NodeLabel";
import { usePrivacy } from "./PrivacyContext";
import { describeNonOwnedState, formatNodeWithFlag, nodeRegionSearchText } from "./control-format";
import {
  accountDisplayLabel,
  accountOptionLabel,
  type DeliveredRouteRef,
  type RecentRouteDelivery,
} from "./route-delivery";
import { buildDefaultRelayPoolMember, DEFAULT_POOL_STRATEGY, type RelayHostAddresses } from "./relay-pool-model";
import { RelayMemberAddressEditor } from "./RelayMemberAddressEditor";
import {
  createIdleSaveSession,
  createInitialCanvasDraft,
  createInitialDraftPool,
  createPlannedRouteRow,
  evaluateEntryCandidates,
  evaluateExistingPoolCandidates,
  evaluateLandingCandidates,
  evaluateRelayMemberCandidates,
  executeRouteCanvasSave,
  hasSavedProgress,
  resolveInitialCanvasStep,
  suggestDraftPoolId,
  validateRouteCanvasDraft,
  type CandidateCardItem,
  type CanvasStep,
  type IngressFamilyChoice,
  type RelayChoiceMode,
  type RouteCanvasDraft,
  type RouteCanvasPreset,
  type SaveSessionState,
} from "./route-canvas-model";

const DRAG_THRESHOLD_PX = 6;

type DragKind = "entry" | "existing-pool" | "new-pool-member" | "landing";

type SidebarDragState = {
  pointerId: number;
  kind: DragKind;
  itemId: string;
  label: string;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  active: boolean;
  overDropZone: boolean;
};

function targetZoneForKind(kind: DragKind): string {
  switch (kind) {
    case "entry":
      return "entry-group";
    case "existing-pool":
      return "relay-existing";
    case "new-pool-member":
      return "relay-new";
    case "landing":
      return "landing";
  }
}

function isPointInElement(el: HTMLElement | null, clientX: number, clientY: number): boolean {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
}

export function RouteCanvas({
  inventory,
  names,
  regions,
  relayHostAddresses,
  now,
  busy,
  initialPreset,
  onLockChange,
  executeBatch,
  onRefreshInventory,
  onDeliveryRecorded,
  onViewSavedRoute,
  onViewAccountSubscription,
  onCreateAccount,
  onOpenSingleHop,
  onClose,
  onFinish = onClose,
  onSwitchToClassicForm,
}: {
  inventory: Inventory;
  names: Map<string, string>;
  regions?: Map<string, string>;
  relayHostAddresses?: ReadonlyMap<string, RelayHostAddresses>;
  now: number;
  busy: boolean;
  initialPreset?: RouteCanvasPreset;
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
  onCreateAccount?: () => void;
  onOpenSingleHop?: () => void;
  onClose: () => void;
  onFinish?: () => void;
  onSwitchToClassicForm?: () => void;
}) {
  const privacy = usePrivacy();
  const formId = useId();
  const [draft, setDraft] = useState<RouteCanvasDraft>(() =>
    createInitialCanvasDraft(inventory, initialPreset ? { preset: initialPreset } : undefined),
  );
  const [session, setSession] = useState<SaveSessionState>(() => createIdleSaveSession());
  const [activeStep, setActiveStep] = useState<CanvasStep>(() => resolveInitialCanvasStep(initialPreset));
  const [corridorPresetCleared, setCorridorPresetCleared] = useState(false);
  const corridorPreset = corridorPresetCleared ? undefined : initialPreset;
  const [search, setSearch] = useState("");
  const [dragState, setDragState] = useState<SidebarDragState | null>(null);
  const [confirmClassicSwitch, setConfirmClassicSwitch] = useState(false);

  const inventoryRef = useRef(inventory);
  inventoryRef.current = inventory;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const dropZoneRefs = useRef<Record<string, HTMLElement | null>>({
    "entry-group": null,
    "relay-existing": null,
    "relay-new": null,
    landing: null,
  });
  const dragRef = useRef<SidebarDragState | null>(null);
  const captureElRef = useRef<HTMLElement | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);

  const isOwned = inventory.state === "owned";
  const isSubmitting = session.phase === "saving" || session.phase === "reconciling";
  const partialProgress = hasSavedProgress(draft);
  // Only genuinely uncertain writes (reconcile failed) keep the draft locked when nothing of ours was saved.
  // Confirmed external new-pool ID collisions with zero own writes remain editable so the user can change ID or reuse an existing pool.
  const hasUncertainWrite = Boolean(session.needsReconcile);
  const draftLocked = !isOwned || busy || isSubmitting || partialProgress || hasUncertainWrite || session.phase === "done";
  const draftLockedRef = useRef(draftLocked);
  draftLockedRef.current = draftLocked;

  const sheetLocked =
    isSubmitting ||
    dragState !== null ||
    (session.phase !== "done" && (partialProgress || hasUncertainWrite));

  useEffect(() => {
    onLockChange?.(sheetLocked);
  }, [onLockChange, sheetLocked]);

  useEffect(() => {
    return () => {
      onLockChange?.(false);
    };
  }, [onLockChange]);

  // Auto-preselect when a single account arrives after mount (and no edits have begun)
  useEffect(() => {
    if (!draft.accountId && inventory.accounts.length === 1 && !partialProgress && !isSubmitting) {
      setDraft((prev) => (prev.accountId ? prev : { ...prev, accountId: inventory.accounts[0].account.id }));
    }
  }, [draft.accountId, inventory.accounts, isSubmitting, partialProgress]);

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
  const maskNewPoolText = useCallback(
    (value: string): string => {
      if (!privacy.masked || !value) return value;
      let out = privacy.sanitizeMessage(value);
      if (draft.relayMode !== "new-pool") return out;
      const customName = draft.newPool.name.trim();
      if (customName && customName !== "新建中转池") {
        const maskedName = privacy.text(customName);
        out = out.split(`「${customName}」`).join(`「${maskedName}」`);
      }
      const maskPoolId = (poolId: string) => {
        if (!poolId) return;
        const maskedId = privacy.identifier(poolId);
        out = out.split(`「${poolId}」`).join(`「${maskedId}」`);
        out = out.split(`（${poolId}）`).join(`（${maskedId}）`);
        if (poolId.length >= 3) {
          const escaped = poolId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          out = out.replace(new RegExp(`(?<![a-zA-Z0-9_-])${escaped}(?![a-zA-Z0-9_-])`, "gi"), maskedId);
        }
      };
      maskPoolId(draft.newPool.id.trim());
      if (draft.newPool.createdPoolId) {
        maskPoolId(draft.newPool.createdPoolId);
      }
      return out;
    },
    [draft.newPool.createdPoolId, draft.newPool.id, draft.newPool.name, draft.relayMode, privacy],
  );
  const runtimesById = useMemo(() => new Map(inventory.runtimes.map((rt) => [rt.id, rt])), [inventory.runtimes]);
  const poolsById = useMemo(() => new Map((inventory.relayPools ?? []).map((p) => [p.id, p])), [inventory.relayPools]);

  const validation = useMemo(
    () => validateRouteCanvasDraft(displayInventory, displayNames, draft, now, busy || isSubmitting),
    [busy, displayInventory, displayNames, draft, isSubmitting, now],
  );

  const entryCandidates = useMemo(
    () => evaluateEntryCandidates(displayInventory, displayNames, draft, now),
    [displayInventory, displayNames, draft, now],
  );
  const existingPoolCandidates = useMemo(
    () => evaluateExistingPoolCandidates(displayInventory, displayNames, draft),
    [displayInventory, displayNames, draft],
  );
  const relayMemberCandidates = useMemo(
    () => evaluateRelayMemberCandidates(displayInventory, displayNames, draft, now, relayHostAddresses),
    [displayInventory, displayNames, draft, now, relayHostAddresses],
  );
  const landingCandidates = useMemo(
    () => evaluateLandingCandidates(displayInventory, displayNames, draft, now),
    [displayInventory, displayNames, draft, now],
  );

  const addEntry = useCallback((entryId: string) => {
    if (draftLockedRef.current) return;
    setDraft((prev) => {
      if (prev.rows.some((row) => row.entryId === entryId)) return prev;
      return {
        ...prev,
        started: true,
        rows: [...prev.rows, createPlannedRouteRow(entryId)],
      };
    });
  }, []);

  const removeEntry = (entryId: string) => {
    if (draftLocked) return;
    setDraft((prev) => ({
      ...prev,
      rows: prev.rows.filter((row) => row.entryId !== entryId),
    }));
  };

  const setRelayMode = (mode: RelayChoiceMode) => {
    if (draftLocked) return;
    setDraft((prev) => {
      const existingPools = inventory.relayPools ?? [];
      const clearUncreatedNewPoolState =
        !prev.newPool.createdPoolId && (prev.newPool.status === "conflict" || prev.newPool.status === "failed");
      const nextNewPool = clearUncreatedNewPoolState
        ? {
            ...prev.newPool,
            status: "draft" as const,
            attemptedCreate: false,
            error: undefined,
          }
        : prev.newPool;
      const next: RouteCanvasDraft = {
        ...prev,
        relayMode: mode,
        newPool: nextNewPool,
      };
      if (mode === "new-pool") {
        const trimmed = next.newPool.id.trim();
        if (!trimmed) {
          next.newPool = createInitialDraftPool(existingPools);
        } else if (!next.newPool.createdPoolId && existingPools.some((p) => p.id === trimmed)) {
          next.newPool = {
            ...next.newPool,
            id: suggestDraftPoolId(existingPools),
            status: "draft",
            attemptedCreate: false,
            error: undefined,
          };
        }
      }
      return next;
    });
    if (mode !== "direct") {
      setActiveStep("relay");
    }
  };

  const selectExistingPool = useCallback((poolId: string) => {
    if (draftLockedRef.current) return;
    setDraft((prev) => ({
      ...prev,
      relayMode: "existing-pool",
      existingPoolId: poolId,
    }));
  }, []);

  const addDraftPoolMember = useCallback((nodeId: string) => {
    if (draftLockedRef.current) return;
    const rt = inventoryRef.current.runtimes.find((item) => item.id === nodeId);
    const member = buildDefaultRelayPoolMember(rt, relayHostAddresses?.get(nodeId));
    if (!member) return;
    setDraft((prev) => {
      if (prev.newPool.members.some((m) => m.nodeId === nodeId)) return prev;
      return {
        ...prev,
        relayMode: "new-pool",
        newPool: {
          ...prev.newPool,
          members: [...prev.newPool.members, member],
        },
      };
    });
  }, [relayHostAddresses]);

  const updateDraftPoolMember = (index: number, patch: Partial<RelayPoolMember>) => {
    if (draftLocked) return;
    setDraft((prev) => ({
      ...prev,
      newPool: {
        ...prev.newPool,
        members: prev.newPool.members.map((m, idx) => (idx === index ? { ...m, ...patch } : m)),
      },
    }));
  };

  const moveDraftPoolMember = (index: number, delta: -1 | 1) => {
    if (draftLocked) return;
    setDraft((prev) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.newPool.members.length) return prev;
      const copy = [...prev.newPool.members];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIndex, 0, moved);
      return { ...prev, newPool: { ...prev.newPool, members: copy } };
    });
  };

  const removeDraftPoolMember = (index: number) => {
    if (draftLocked) return;
    setDraft((prev) => ({
      ...prev,
      newPool: {
        ...prev.newPool,
        members: prev.newPool.members.filter((_, idx) => idx !== index),
      },
    }));
  };

  const selectLanding = useCallback((landingId: string) => {
    if (draftLockedRef.current) return;
    setDraft((prev) => ({
      ...prev,
      egressId: landingId,
      advanced: {
        ...prev.advanced,
        landingAddress: "",
        expectedExit: "",
      },
    }));
  }, []);

  const clearLanding = () => {
    if (draftLocked) return;
    setDraft((prev) => ({
      ...prev,
      egressId: "",
      advanced: {
        ...prev.advanced,
        landingAddress: "",
        expectedExit: "",
      },
    }));
  };

  const reuseEntryGroupForNewPath = () => {
    if (isSubmitting) return;
    const entryIds = draft.rows.map((row) => row.entryId);
    const nextDraft = createInitialCanvasDraft(inventory, {
      reuseEntryIds: entryIds,
      accountId: draft.accountId,
    });
    setDraft(nextDraft);
    setSession(createIdleSaveSession());
    setCorridorPresetCleared(true);
    setActiveStep("landing");
  };

  const applyCandidate = useCallback(
    (kind: DragKind, id: string) => {
      if (kind === "entry") addEntry(id);
      else if (kind === "existing-pool") selectExistingPool(id);
      else if (kind === "new-pool-member") addDraftPoolMember(id);
      else if (kind === "landing") selectLanding(id);
    },
    [addDraftPoolMember, addEntry, selectExistingPool, selectLanding],
  );

  const cancelDrag = useCallback(() => {
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
    const current = dragRef.current;
    if (current && captureElRef.current) {
      try {
        captureElRef.current.releasePointerCapture?.(current.pointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }
    captureElRef.current = null;
    dragRef.current = null;
    setDragState(null);
  }, []);

  useEffect(() => {
    if (draftLocked && dragRef.current) cancelDrag();
  }, [cancelDrag, draftLocked]);

  useEffect(() => () => cancelDrag(), [cancelDrag]);

  const startCandidateDrag = (
    event: ReactPointerEvent<HTMLElement>,
    kind: DragKind,
    item: CandidateCardItem,
  ) => {
    if (draftLocked || !item.eligible || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    // Do not hijack clicks on the explicit "加入 / 选用" button inside the card
    if (target?.closest("button")) return;
    // Preserve native vertical scrolling on touch screens unless dragging from the dedicated small grip handle.
    if (event.pointerType === "touch" && !target?.closest('[data-drag-grip="true"]')) return;
    event.preventDefault();
    captureElRef.current = event.currentTarget;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic events or unsupported environments fall back to window listeners.
    }
    const initial: SidebarDragState = {
      pointerId: event.pointerId,
      kind,
      itemId: item.id,
      label: item.name,
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      active: false,
      overDropZone: false,
    };
    dragRef.current = initial;
    setDragState(initial);

    const zoneKey = targetZoneForKind(kind);

    const handleMove = (ev: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur || ev.pointerId !== cur.pointerId) return;
      const dist = Math.hypot(ev.clientX - cur.startX, ev.clientY - cur.startY);
      if (!cur.active && dist < DRAG_THRESHOLD_PX) return;
      const over = isPointInElement(dropZoneRefs.current[zoneKey], ev.clientX, ev.clientY);
      const next: SidebarDragState = {
        ...cur,
        active: true,
        clientX: ev.clientX,
        clientY: ev.clientY,
        overDropZone: over,
      };
      dragRef.current = next;
      setDragState(next);
    };

    const handleUp = (ev: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur || ev.pointerId !== cur.pointerId) return;
      const wasActive = cur.active;
      const droppedOnZone =
        wasActive &&
        Number.isFinite(ev.clientX) &&
        Number.isFinite(ev.clientY) &&
        isPointInElement(dropZoneRefs.current[zoneKey], ev.clientX, ev.clientY);
      cancelDrag();
      if (droppedOnZone && !draftLockedRef.current) {
        applyCandidate(cur.kind, cur.itemId);
      }
    };

    const handleCancel = (ev: PointerEvent) => {
      if (dragRef.current?.pointerId === ev.pointerId) cancelDrag();
    };

    const handleEsc = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === "Escape" && dragRef.current) {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation?.();
        cancelDrag();
      }
    };

    const handleBlur = () => cancelDrag();

    cleanupListenersRef.current?.();
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
    window.addEventListener("keydown", handleEsc, true);
    window.addEventListener("blur", handleBlur);
    cleanupListenersRef.current = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
      window.removeEventListener("keydown", handleEsc, true);
      window.removeEventListener("blur", handleBlur);
    };
  };

  const buildDeliveryRecord = useCallback(
    (targetDraft: RouteCanvasDraft, targetSession: SaveSessionState): Omit<RecentRouteDelivery, "seq"> | null => {
      const savedRows = targetDraft.rows.filter((row) => row.status === "saved");
      if (savedRows.length === 0 || !targetDraft.accountId) return null;
      const resolvedPoolId =
        targetDraft.relayMode === "existing-pool"
          ? targetDraft.existingPoolId || undefined
          : targetDraft.relayMode === "new-pool"
            ? targetDraft.newPool.createdPoolId || undefined
            : undefined;
      const routes: DeliveredRouteRef[] = savedRows.map((row) => ({
        routeId: row.routeId,
        accountId: targetDraft.accountId,
        entryId: row.entryId,
        egressId: targetDraft.egressId,
        relayPoolId: resolvedPoolId,
        label: `${nodeLabelText(row.entryId)} → ${targetDraft.egressId ? nodeLabelText(targetDraft.egressId) : "—"}`,
      }));
      const refreshError = targetSession.refreshError || targetSession.reconcileError;
      return {
        source: "canvas",
        accountId: targetDraft.accountId,
        routes,
        partial: savedRows.length < targetDraft.rows.length,
        totalPlannedCount: targetDraft.rows.length,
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
      const outcome = await executeRouteCanvasSave({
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

  // Current candidate list for the right sidebar based on active step
  const sidebarContext = useMemo<{
    title: string;
    subtitle: string;
    kind: DragKind;
    actionLabel: string;
    items: CandidateCardItem[];
  }>(() => {
    if (activeStep === "relay") {
      if (draft.relayMode === "new-pool") {
        return {
          title: "可作为中转的节点",
          subtitle: "拖动或点击「加入」把已登记证书的落地节点加入新建中转池草稿。",
          kind: "new-pool-member",
          actionLabel: "加入池草稿",
          items: relayMemberCandidates,
        };
      }
      if (draft.relayMode === "existing-pool") {
        return {
          title: "可复用的已有中转池",
          subtitle: "拖动或点击「选用」绑定已有中转池（不会修改原池成员）。",
          kind: "existing-pool",
          actionLabel: "选用此池",
          items: existingPoolCandidates,
        };
      }
    }
    if (activeStep === "landing") {
      return {
        title: "可选固定出口（单选 1 个）",
        subtitle:
          draft.relayMode === "direct"
            ? "请选择所有已选入口均有权使用的固定出口。"
            : "选择 1 个已登记固定落地，与当前中转池组成三跳代理。",
        kind: "landing",
        actionLabel: "选为出口",
        items: landingCandidates,
      };
    }
    return {
      title: "可选入口（可多选）",
      subtitle: "拖动或点击「加入」将已授权入口加入当前入口组。",
      kind: "entry",
      actionLabel: "加入入口组",
      items: entryCandidates,
    };
  }, [activeStep, draft.relayMode, entryCandidates, existingPoolCandidates, landingCandidates, relayMemberCandidates]);

  const filteredCandidates = useMemo(() => {
    const q = search.trim().toLocaleLowerCase();
    if (!q) return sidebarContext.items;
    return sidebarContext.items.filter(
      (item) =>
        item.name.toLocaleLowerCase().includes(q) ||
        (!privacy.masked && item.id.toLocaleLowerCase().includes(q)) ||
        (sidebarContext.kind !== "existing-pool" &&
          nodeRegionSearchText(regions?.get(item.id)).toLocaleLowerCase().includes(q)) ||
        item.reasons.some((r) => maskNewPoolText(r).toLocaleLowerCase().includes(q)),
    );
  }, [maskNewPoolText, privacy.masked, regions, search, sidebarContext.items, sidebarContext.kind]);

  const selectedLandingRuntime = draft.egressId ? runtimesById.get(draft.egressId) : undefined;
  const selectedExistingPool = draft.existingPoolId ? poolsById.get(draft.existingPoolId) : undefined;
  const relayIncomplete =
    (draft.relayMode === "existing-pool" && (!selectedExistingPool || selectedExistingPool.members.length === 0)) ||
    (draft.relayMode === "new-pool" && draft.newPool.members.length === 0);

  const activeDrag = dragState?.active ? dragState : null;
  const dropHighlight = (zoneKey: string) =>
    activeDrag && targetZoneForKind(activeDrag.kind) === zoneKey
      ? activeDrag.overDropZone
        ? "active"
        : "eligible"
      : undefined;

  const canRetry =
    session.phase === "partial" &&
    !isSubmitting &&
    !busy &&
    isOwned &&
    (Boolean(session.needsReconcile) || validation.valid) &&
    !(draft.relayMode === "new-pool" && draft.newPool.status === "conflict") &&
    !draft.rows.some((r) => r.status === "reconciled-conflict") &&
    (!session.externalRevisionConflict ||
      session.acknowledgedExternalRevision === session.externalRevisionConflict.actualRevision);

  const selectedAccount = inventory.accounts.find((a) => a.account.id === draft.accountId);
  const needsExternalAck = Boolean(session.externalRevisionConflict);
  const hasUnsavedDraft =
    (inventory.accounts.length > 1 && Boolean(draft.accountId)) ||
    draft.rows.length > 0 ||
    Boolean(draft.egressId) ||
    draft.relayMode !== "direct" ||
    Boolean(draft.existingPoolId) ||
    draft.newPool.members.length > 0 ||
    draft.advanced.udp ||
    draft.advanced.hideNative ||
    Boolean(draft.advanced.routeName.trim()) ||
    Boolean(draft.advanced.landingAddress.trim()) ||
    Boolean(draft.advanced.expectedExit.trim()) ||
    Boolean(draft.advanced.egressIp.trim()) ||
    draft.advanced.ingressFamily !== "auto";

  const requestSwitchToClassic = () => {
    if (!onSwitchToClassicForm) return;
    if (hasUnsavedDraft) {
      setConfirmClassicSwitch(true);
      return;
    }
    onSwitchToClassicForm();
  };

  return (
    <div className="gl-rc-root" data-submitting={isSubmitting || undefined}>
      {/* Top account bar & classic form switch */}
      <div className="gl-rc-topbar">
        <div className="gl-rc-account-bar">
          {inventory.accounts.length === 0 ? (
            <div className="gl-rc-account-empty">
              <span className="gl-status" data-tone="warning">
                当前暂无可用账户，请先在「账户与订阅」页新增账户。
              </span>
              {onCreateAccount ? (
                <Button type="button" variant="outline" onClick={onCreateAccount}>
                  前往新增账户
                </Button>
              ) : null}
            </div>
          ) : inventory.accounts.length === 1 ? (
            <span className="gl-rc-account-pill" data-account-id={inventory.accounts[0].account.id}>
              所属账户：<strong>{accountDisplayLabel(displayInventory.accounts, inventory.accounts[0].account.id)}</strong>
              <small>（单一账户已自动预选{inventory.accounts[0].account.plan.enabled ? "" : " · 已停用"}）</small>
            </span>
          ) : (
            <div className="gl-rc-account-select-wrap">
              <label htmlFor={`${formId}-account`}>所属账户</label>
              <SelectControl
                id={`${formId}-account`}
                aria-label="线路所属账户"
                className="gl-rc-account-select"
                disabled={draftLocked}
                value={draft.accountId}
                onValueChange={(value) => {
                  setDraft((prev) => ({ ...prev, accountId: value }));
                }}
                placeholder="请选择此批线路所属账户…"
                options={displayInventory.accounts.map((item) => ({
                  value: item.account.id,
                  label: accountOptionLabel(displayInventory.accounts, item),
                }))}
              />
            </div>
          )}
        </div>
        <div className="gl-rc-topbar-actions">
          {onSwitchToClassicForm && draft.started && !partialProgress && !hasUncertainWrite && session.phase !== "done" ? (
            <Button type="button" variant="ghost" disabled={isSubmitting} onClick={requestSwitchToClassic}>
              切换到单条转发表单
            </Button>
          ) : null}
        </div>
      </div>

      {confirmClassicSwitch && onSwitchToClassicForm ? (
        <div className="gl-unsaved" role="alert">
          <h3>切换将放弃当前画布草稿</h3>
          <p>
            当前画布已有未保存的线路草稿（已选 {draft.rows.length} 台入口{draft.egressId ? "、已选固定出口" : ""}）。切换到单条转发表单会清空此草稿。
          </p>
          <div>
            <Button type="button" variant="outline" onClick={() => setConfirmClassicSwitch(false)}>
              继续编辑画布
            </Button>
            <Button
              type="button"
              onClick={() => {
                setConfirmClassicSwitch(false);
                onSwitchToClassicForm();
              }}
            >
              放弃草稿并切换
            </Button>
          </div>
        </div>
      ) : null}

      {!isOwned ? (
        <p role="alert" className="gl-inline-error">
          {describeNonOwnedState(inventory.state).shortReason}
        </p>
      ) : null}

      {corridorPreset ? (
        <div
          className="gl-rc-preset-banner"
          role="status"
          data-preset-corridor={corridorPreset.corridorId}
          data-preset-kind={corridorPreset.corridorKind}
        >
          <strong>{privacy.sanitizeMessage(corridorPreset.contextTitle)}</strong>
          <span>{privacy.sanitizeMessage(corridorPreset.contextNote)}</span>
        </div>
      ) : null}

      <div className="gl-rc-workspace">
        {/* Left: Visual Guided Canvas */}
        <section className="gl-rc-canvas-pane" aria-label="新建线路画布">
          {!draft.started ? (
            <div className="gl-rc-blank" data-canvas-empty="true">
              <div className="gl-rc-blank-card">
                <Layers className="gl-rc-blank-icon" aria-hidden="true" />
                <h3>选择代理方式</h3>
                <p className="gl-context-copy">
                  {inventory.accounts.length === 0
                    ? "选择入口创建账户后，就可以验证单跳订阅。需要独立出口时再添加转发线路。"
                    : "单跳用同一台节点接入和出网。双跳从入口连接指定出口，三跳还会经过中转池。"}
                </p>
                <div className="gl-rc-blank-actions">
                  {onOpenSingleHop ? (
                    <Button type="button" variant="outline" disabled={!isOwned || busy} onClick={onOpenSingleHop}>
                      单跳 · 一台节点
                    </Button>
                  ) : null}
                  {inventory.accounts.length === 0 ? (
                    onCreateAccount && !onOpenSingleHop ? (
                      <Button type="button" onClick={onCreateAccount}>
                        先前往新增账户
                      </Button>
                    ) : null
                  ) : (
                    <>
                      <Button
                        type="button"
                        disabled={!isOwned || busy || inventory.accounts.length === 0}
                        onClick={() => {
                          setDraft((prev) => ({ ...prev, started: true }));
                          setActiveStep("entry-group");
                        }}
                      >
                        <Plus />
                        批量转发 · 双跳或三跳
                      </Button>
                      {onSwitchToClassicForm ? (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={!isOwned || busy || inventory.accounts.length === 0}
                          onClick={requestSwitchToClassic}
                        >
                          单条转发 · 指定出口
                        </Button>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Step progress bar */}
              <div className="gl-rc-stepper" role="tablist" aria-label="新建线路步骤">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeStep === "entry-group"}
                  onClick={() => setActiveStep("entry-group")}
                >
                  <span>1</span> 入口组（{draft.rows.length}）
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeStep === "relay"}
                  onClick={() => setActiveStep("relay")}
                >
                  <span>2</span> {draft.relayMode === "direct" ? "双跳代理" : draft.relayMode === "existing-pool" ? "已有中转池" : "新建中转池"}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeStep === "landing"}
                  onClick={() => setActiveStep("landing")}
                >
                  <span>3</span> 固定出口（{draft.egressId ? 1 : 0}/1）
                </button>
              </div>

              {/* Automatic 3-column flow board with SVG connectors */}
              <div className="gl-rc-flow-board" data-relay-mode={draft.relayMode}>
                {/* Column 1: Entry Group */}
                <div
                  ref={(el) => {
                    dropZoneRefs.current["entry-group"] = el;
                  }}
                  className="gl-rc-stage-card"
                  data-drop-zone="entry-group"
                  data-drop-state={dropHighlight("entry-group")}
                  data-active-step={activeStep === "entry-group" || undefined}
                  onClick={() => setActiveStep("entry-group")}
                >
                  <header className="gl-rc-stage-head">
                    <div>
                      <h3>
                        <Server aria-hidden="true" />
                        入口组
                      </h3>
                      <small>可添加多台入口，每台入口各生成 1 条线路</small>
                    </div>
                    <span className="gl-rc-count-pill">{draft.rows.length} 台</span>
                  </header>
                  {draft.rows.length === 0 ? (
                    <p className="gl-rc-drop-placeholder">
                      从右侧「可选入口」拖动节点到此处，或点击卡片上的「加入入口组」。
                    </p>
                  ) : (
                    <ul className="gl-rc-chip-list" aria-label="已选入口组节点">
                      {draft.rows.map((row) => {
                        const rt = runtimesById.get(row.entryId);
                        const incapable = draft.relayMode !== "direct" && !rt?.relayPoolCapable;
                        return (
                          <li key={row.routeId} className="gl-rc-node-chip" data-invalid={incapable || undefined}>
                            <div className="gl-rc-node-chip-main">
                              <strong><NodeLabel name={nodeName(row.entryId)} regionCode={regions?.get(row.entryId)} /></strong>
                              {incapable ? (
                                <small className="gl-rc-chip-error">不支持中转池</small>
                              ) : !rt?.runtimeReady ? (
                                <small>未就绪（待回执）</small>
                              ) : null}
                            </div>
                            {!draftLocked ? (
                              <button
                                type="button"
                                className="gl-icon-button"
                                aria-label={`移出入口 ${nodeName(row.entryId)}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  removeEntry(row.entryId);
                                }}
                              >
                                <X />
                              </button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {/* Auto SVG Connector 1 */}
                <div className="gl-rc-connector" aria-hidden="true">
                  <svg viewBox="0 0 72 64" className="gl-rc-connector-svg">
                    <path
                      d="M 2 32 C 24 32, 48 32, 66 32"
                      className="gl-rc-conn-line"
                      data-tone={
                        draft.rows.length === 0
                          ? "muted"
                          : draft.relayMode === "direct"
                            ? draft.egressId
                              ? "good"
                              : "accent"
                            : relayIncomplete
                              ? "warning"
                              : "accent"
                      }
                      strokeDasharray={draft.rows.length === 0 || relayIncomplete ? "5 4" : undefined}
                    />
                    <polygon
                      points="64,27 72,32 64,37"
                      className="gl-rc-conn-arrow"
                      data-tone={
                        draft.rows.length === 0
                          ? "muted"
                          : draft.relayMode === "direct"
                            ? draft.egressId
                              ? "good"
                              : "accent"
                            : relayIncomplete
                              ? "warning"
                              : "accent"
                      }
                    />
                  </svg>
                  <span className="gl-rc-conn-label">
                    {draft.relayMode === "direct" ? "双跳代理" : relayIncomplete ? "待完成中转" : "经中转"}
                  </span>
                </div>

                {/* Column 2: Direct Bridge OR Relay Pool */}
                <div
                  ref={(el) => {
                    dropZoneRefs.current["relay-existing"] = draft.relayMode === "existing-pool" ? el : null;
                    dropZoneRefs.current["relay-new"] = draft.relayMode === "new-pool" ? el : null;
                  }}
                  className="gl-rc-stage-card"
                  data-drop-zone={
                    draft.relayMode === "existing-pool"
                      ? "relay-existing"
                      : draft.relayMode === "new-pool"
                        ? "relay-new"
                        : "relay-direct"
                  }
                  data-drop-state={
                    draft.relayMode === "existing-pool"
                      ? dropHighlight("relay-existing")
                      : draft.relayMode === "new-pool"
                        ? dropHighlight("relay-new")
                        : undefined
                  }
                  data-active-step={activeStep === "relay" || undefined}
                  data-incomplete={relayIncomplete || undefined}
                  onClick={() => setActiveStep("relay")}
                >
                  <header className="gl-rc-stage-head">
                    <div>
                      <h3>
                        <Shuffle aria-hidden="true" />
                        {draft.relayMode === "direct" ? "双跳代理（默认）" : "三跳代理 · 中转池"}
                      </h3>
                      <small>
                        {draft.relayMode === "direct"
                          ? "入口组 → 出口"
                          : "入口组 → 中转池成员 → 出口"}
                      </small>
                    </div>
                  </header>

                  {draft.relayMode === "direct" ? (
                    <div className="gl-rc-direct-box">
                      <p className="gl-context-copy">
                        添加中转池可切换到三跳代理。
                      </p>
                      <div className="gl-rc-relay-actions">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={draftLocked}
                          onClick={(e) => {
                            e.stopPropagation();
                            setRelayMode((inventory.relayPools?.length ?? 0) > 0 ? "existing-pool" : "new-pool");
                          }}
                        >
                          <Plus />
                          添加中转（可选）
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="gl-rc-relay-body">
                      <div className="gl-segment gl-rc-relay-tabs" role="group" aria-label="中转方式">
                        <button
                          type="button"
                          disabled={draftLocked}
                          aria-pressed={draft.relayMode === "existing-pool"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setRelayMode("existing-pool");
                          }}
                        >
                          已有中转池
                        </button>
                        <button
                          type="button"
                          disabled={draftLocked}
                          aria-pressed={draft.relayMode === "new-pool"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setRelayMode("new-pool");
                          }}
                        >
                          新建中转池
                        </button>
                        <button
                          type="button"
                          disabled={draftLocked}
                          onClick={(e) => {
                            e.stopPropagation();
                            setRelayMode("direct");
                          }}
                        >
                          改为双跳代理
                        </button>
                      </div>

                      {draft.relayMode === "existing-pool" ? (
                        selectedExistingPool ? (
                          <div className="gl-rc-selected-box">
                            <div className="gl-rc-selected-head">
                              <strong>{privacy.poolName(selectedExistingPool.id, selectedExistingPool.name)}</strong>
                              {!draftLocked ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setDraft((prev) => ({ ...prev, existingPoolId: "" }));
                                  }}
                                >
                                  更换
                                </Button>
                              ) : null}
                            </div>
                            <small>
                              成员：{selectedExistingPool.members.map((m) => nodeLabelText(m.nodeId)).join(" / ") || "无"} · 复用现有池，不改动其成员
                            </small>
                          </div>
                        ) : (
                          <p className="gl-rc-drop-placeholder">
                            从右侧「可复用的已有中转池」拖入或点击「选用此池」，或切到「新建中转池」。
                          </p>
                        )
                      ) : (
                        <div className="gl-rc-new-pool-box" onClick={(e) => e.stopPropagation()}>
                          {draft.newPool.createdPoolId ? (
                            <p className="gl-status" data-tone="good">
                              新中转池「{privacy.masked ? privacy.poolName(draft.newPool.createdPoolId, draft.newPool.name) : draft.newPool.name}」已由控制端创建（rev {draft.newPool.createdRevision ?? "1"}），重试时不会重复建池。
                            </p>
                          ) : null}
                          <div className="gl-rc-new-pool-fields">
                            <label>
                              新中转池名称
                              <Input
                                type={privacy.masked ? "password" : "text"}
                                aria-label="新中转池名称"
                                disabled={draftLocked}
                                value={draft.newPool.name}
                                placeholder="例如：东亚中转池"
                                onChange={(e) =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    newPool: { ...prev.newPool, name: e.target.value },
                                  }))
                                }
                              />
                            </label>
                            <label>
                              中转池 ID（自动生成随机唯一标识）
                              <Input
                                type={privacy.masked ? "password" : "text"}
                                aria-label="新中转池 ID"
                                disabled={draftLocked}
                                value={draft.newPool.id}
                                onChange={(e) => {
                                  const nextId = e.target.value;
                                  setDraft((prev) => ({
                                    ...prev,
                                    newPool: {
                                      ...prev.newPool,
                                      id: nextId,
                                      ...(prev.newPool.createdPoolId
                                        ? {}
                                        : {
                                            status: "draft" as const,
                                            attemptedCreate: false,
                                            error: undefined,
                                          }),
                                    },
                                  }));
                                }}
                              />
                            </label>
                            {!draftLocked && draft.newPool.status === "conflict" ? (
                              <div className="gl-rc-relay-actions">
                                <Button
                                  type="button"
                                  variant="outline"
                                  onClick={() =>
                                    setDraft((prev) => ({
                                      ...prev,
                                      newPool: {
                                        ...prev.newPool,
                                        id: suggestDraftPoolId(inventory.relayPools ?? []),
                                        status: "draft",
                                        attemptedCreate: false,
                                        error: undefined,
                                      },
                                    }))
                                  }
                                >
                                  换一个新 ID
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  onClick={() => setRelayMode("existing-pool")}
                                >
                                  改选复用已有池
                                </Button>
                              </div>
                            ) : null}
                          </div>
                          {draft.newPool.members.length === 0 ? (
                            <p className="gl-rc-drop-placeholder">
                              从右侧「可作为中转的节点」拖入或点击「加入池草稿」（至少 1 个，仅最终确认保存时创建）。
                            </p>
                          ) : (
                            <ol className="gl-rc-pool-members" aria-label="新建中转池成员草稿">
                              {draft.newPool.members.map((member, index) => (
                                <li key={member.nodeId} className="gl-rc-pool-member-item">
                                  <div className="gl-rc-pool-member-head">
                                    <strong>
                                      #{index + 1} <NodeLabel name={nodeName(member.nodeId)} regionCode={regions?.get(member.nodeId)} />
                                    </strong>
                                    {!draftLocked ? (
                                      <div className="gl-rc-pool-member-ops">
                                        <button
                                          type="button"
                                          className="gl-icon-button"
                                          disabled={index === 0}
                                          aria-label={`上移中转成员 ${nodeName(member.nodeId)}`}
                                          onClick={() => moveDraftPoolMember(index, -1)}
                                        >
                                          <ArrowUp />
                                        </button>
                                        <button
                                          type="button"
                                          className="gl-icon-button"
                                          disabled={index === draft.newPool.members.length - 1}
                                          aria-label={`下移中转成员 ${nodeName(member.nodeId)}`}
                                          onClick={() => moveDraftPoolMember(index, 1)}
                                        >
                                          <ArrowDown />
                                        </button>
                                        <button
                                          type="button"
                                          className="gl-icon-button"
                                          aria-label={`移除中转成员 ${nodeName(member.nodeId)}`}
                                          onClick={() => removeDraftPoolMember(index)}
                                        >
                                          <X />
                                        </button>
                                      </div>
                                    ) : null}
                                  </div>
                                  <small className="gl-rc-member-addr">
                                    入站 {[member.ingressIpv4, member.ingressIpv6].filter(Boolean).map((addr) => privacy.ip(addr)).join(" / ") || "需补全"} · 出站{" "}
                                    {[member.egressIpv4, member.egressIpv6].filter(Boolean).map((addr) => privacy.ip(addr)).join(" / ") || "需补全"}
                                  </small>
                                  <RelayMemberAddressEditor
                                    member={member}
                                    addresses={relayHostAddresses?.get(member.nodeId)}
                                    disabled={draftLocked}
                                    onChange={(patch) => updateDraftPoolMember(index, patch)}
                                  />
                                </li>
                              ))}
                            </ol>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Auto SVG Connector 2 */}
                <div className="gl-rc-connector" aria-hidden="true">
                  <svg viewBox="0 0 72 64" className="gl-rc-connector-svg">
                    <path
                      d="M 2 32 C 24 32, 48 32, 66 32"
                      className="gl-rc-conn-line"
                      data-tone={
                        !draft.egressId
                          ? "muted"
                          : relayIncomplete
                            ? "warning"
                            : "good"
                      }
                      strokeDasharray={!draft.egressId || relayIncomplete ? "5 4" : undefined}
                    />
                    <polygon
                      points="64,27 72,32 64,37"
                      className="gl-rc-conn-arrow"
                      data-tone={
                        !draft.egressId
                          ? "muted"
                          : relayIncomplete
                            ? "warning"
                            : "good"
                      }
                    />
                  </svg>
                  <span className="gl-rc-conn-label">{draft.egressId ? "固定出口" : "待选出口"}</span>
                </div>

                {/* Column 3: Single Fixed Landing */}
                <div
                  ref={(el) => {
                    dropZoneRefs.current.landing = el;
                  }}
                  className="gl-rc-stage-card"
                  data-drop-zone="landing"
                  data-drop-state={dropHighlight("landing")}
                  data-active-step={activeStep === "landing" || undefined}
                  onClick={() => setActiveStep("landing")}
                >
                  <header className="gl-rc-stage-head">
                    <div>
                      <h3>
                        <ArrowRight aria-hidden="true" />
                        固定出口
                      </h3>
                      <small>本条走法只选择 1 台固定出口落地</small>
                    </div>
                    <span className="gl-rc-count-pill">{draft.egressId ? "1/1" : "0/1"}</span>
                  </header>
                  {draft.egressId ? (
                    <div className="gl-rc-selected-box">
                      <div className="gl-rc-selected-head">
                        <strong><NodeLabel name={nodeName(draft.egressId)} regionCode={regions?.get(draft.egressId)} /></strong>
                        {!draftLocked ? (
                          <Button
                            type="button"
                            variant="ghost"
                            aria-label={`清除固定出口 ${nodeName(draft.egressId)}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              clearLanding();
                            }}
                          >
                            更换
                          </Button>
                        ) : null}
                      </div>
                      <small>
                        {selectedLandingRuntime?.egressIp ? `默认出口 ${privacy.ip(selectedLandingRuntime.egressIp)}` : "已登记固定落地"}
                        {selectedLandingRuntime && !selectedLandingRuntime.runtimeReady ? " · 当前未就绪（待回执）" : ""}
                      </small>
                    </div>
                  ) : (
                    <p className="gl-rc-drop-placeholder">
                      点击此区域或右侧切到「3. 出口」，拖入或点击「选为出口」选定 1 台固定出口。
                    </p>
                  )}
                </div>
              </div>

              {/* Collapsible Advanced Options (defaults match CreateRoute) */}
              <details className="gl-rc-advanced">
                <summary>
                  高级选项（默认：UDP {draft.advanced.udp ? "开启" : "关闭"} · 单跳 VLESS{draft.advanced.hideNative ? "隐藏" : "保留"}
                  {draft.relayMode !== "direct" ? ` · 地址族 ${draft.advanced.ingressFamily}` : ""}）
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
                            setDraft((prev) => ({ ...prev, advanced: { ...prev.advanced, udp: e.target.checked } }))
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
                            setDraft((prev) => ({
                              ...prev,
                              advanced: { ...prev.advanced, hideNative: e.target.checked },
                            }))
                          }
                        />
                      </FieldLabel>
                      <FieldDescription>仅对当前所选账户与入口生效：在订阅中隐藏该入口的单跳 VLESS 节点，保留转发线路、其他账户与其他入口，不影响原身份与历史流量。</FieldDescription>
                    </Field>
                  </div>

                  {draft.relayMode !== "direct" ? (
                    <div className="gl-rc-advanced-pooled">
                      <Field>
                        <FieldLabel htmlFor={`${formId}-route-name`}>
                          线路备注名（可选）
                          <Input
                            id={`${formId}-route-name`}
                            type={privacy.masked ? "password" : "text"}
                            disabled={draftLocked}
                            placeholder="例如：日本固定出口（池化）"
                            value={draft.advanced.routeName}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                advanced: { ...prev.advanced, routeName: e.target.value },
                              }))
                            }
                          />
                        </FieldLabel>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`${formId}-landing-addr`}>
                          落地连接地址（留空使用控制端默认）
                          <Input
                            id={`${formId}-landing-addr`}
                            type={privacy.masked ? "password" : "text"}
                            disabled={draftLocked}
                            placeholder="留空由控制端按默认传输地址选择"
                            value={draft.advanced.landingAddress}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                advanced: { ...prev.advanced, landingAddress: e.target.value },
                              }))
                            }
                          />
                        </FieldLabel>
                        {selectedLandingRuntime && (selectedLandingRuntime.publicIpv4 || selectedLandingRuntime.publicIpv6) ? (
                          <div className="gl-address-hints">
                            <Button
                              type="button"
                              variant="outline"
                              disabled={draftLocked || draft.advanced.landingAddress === ""}
                              onClick={() =>
                                setDraft((prev) => ({ ...prev, advanced: { ...prev.advanced, landingAddress: "" } }))
                              }
                            >
                              使用控制端默认
                            </Button>
                            {selectedLandingRuntime.publicIpv4 ? (
                              <Button
                                type="button"
                                variant="outline"
                                disabled={draftLocked}
                                onClick={() =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    advanced: { ...prev.advanced, landingAddress: selectedLandingRuntime.publicIpv4! },
                                  }))
                                }
                              >
                                指定 IPv4：{privacy.ip(selectedLandingRuntime.publicIpv4)}
                              </Button>
                            ) : null}
                            {selectedLandingRuntime.publicIpv6 ? (
                              <Button
                                type="button"
                                variant="outline"
                                disabled={draftLocked}
                                onClick={() =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    advanced: { ...prev.advanced, landingAddress: selectedLandingRuntime.publicIpv6! },
                                  }))
                                }
                              >
                                指定 IPv6：{privacy.ip(selectedLandingRuntime.publicIpv6)}
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                      </Field>
                      <div className="gl-pool-member-ip-grid">
                        <Field>
                          <FieldLabel htmlFor={`${formId}-egress-ip`}>
                            指定出口源 IP（可选）
                            <Input
                              id={`${formId}-egress-ip`}
                              type={privacy.masked ? "password" : "text"}
                              disabled={draftLocked}
                              placeholder="留空沿用落地默认出口"
                              value={draft.advanced.egressIp}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  advanced: { ...prev.advanced, egressIp: e.target.value },
                                }))
                              }
                            />
                          </FieldLabel>
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`${formId}-expected-exit`}>
                            期望出口 IP（可选）
                            <Input
                              id={`${formId}-expected-exit`}
                              type={privacy.masked ? "password" : "text"}
                              disabled={draftLocked}
                              placeholder={selectedLandingRuntime?.egressIp ? `默认：${privacy.ip(selectedLandingRuntime.egressIp)}` : "留空沿用默认"}
                              value={draft.advanced.expectedExit}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  advanced: { ...prev.advanced, expectedExit: e.target.value },
                                }))
                              }
                            />
                          </FieldLabel>
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`${formId}-ingress-family`}>入口到中转地址族</FieldLabel>
                          <SelectControl
                            id={`${formId}-ingress-family`}
                            aria-label="入口到中转地址族"
                            disabled={draftLocked}
                            value={draft.advanced.ingressFamily}
                            onValueChange={(value) =>
                              setDraft((prev) => ({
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
                      </div>
                      {draft.relayMode === "new-pool" ? (
                        <div className="gl-pool-strategy-grid">
                          <Field>
                            <FieldLabel htmlFor={`${formId}-pool-expected`}>
                              参与分流的路径数
                              <Input
                                id={`${formId}-pool-expected`}
                                type="number"
                                min={1}
                                max={64}
                                step={1}
                                disabled={draftLocked}
                                value={String(draft.newPool.expected)}
                                onChange={(e) =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    newPool: {
                                      ...prev.newPool,
                                      expected: Number(e.target.value) || DEFAULT_POOL_STRATEGY.expected,
                                    },
                                  }))
                                }
                              />
                            </FieldLabel>
                          </Field>
                          <Field>
                            <FieldLabel htmlFor={`${formId}-pool-maxrtt`}>
                              探测延迟上限（毫秒）
                              <Input
                                id={`${formId}-pool-maxrtt`}
                                type="number"
                                min={50}
                                max={30000}
                                step={1}
                                disabled={draftLocked}
                                value={String(draft.newPool.maxRttMs)}
                                onChange={(e) =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    newPool: {
                                      ...prev.newPool,
                                      maxRttMs: Number(e.target.value) || DEFAULT_POOL_STRATEGY.maxRttMs,
                                    },
                                  }))
                                }
                              />
                            </FieldLabel>
                          </Field>
                          <Field>
                            <FieldLabel htmlFor={`${formId}-pool-tol`}>
                              探测失败率上限（0.05 即 5%）
                              <Input
                                id={`${formId}-pool-tol`}
                                type="number"
                                min={0}
                                max={1}
                                step="any"
                                disabled={draftLocked}
                                value={String(draft.newPool.tolerance)}
                                onChange={(e) =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    newPool: {
                                      ...prev.newPool,
                                      tolerance: e.target.value.trim() === "" ? 0 : Number(e.target.value),
                                    },
                                  }))
                                }
                              />
                            </FieldLabel>
                          </Field>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </details>

              {/* Pre-save Confirmation Summary + Validation + Per-row Save/Retry Status */}
              <section className="gl-rc-summary-box" aria-label="保存前确认与执行进度">
                <div className="gl-rc-summary-grid">
                  <div>
                    <span>所属账户</span>
                    <strong>{validation.summary.accountName}</strong>
                  </div>
                  <div>
                    <span>入口组（{validation.summary.entryNames.length} 台）</span>
                    <strong>{draft.rows.length > 0 ? draft.rows.map((r) => nodeLabelText(r.entryId)).join("、") : "尚未添加"}</strong>
                  </div>
                  <div>
                    <span>线路类型</span>
                    <strong>{maskNewPoolText(validation.summary.relayLabel)}</strong>
                  </div>
                  <div>
                    <span>固定出口</span>
                    <strong>{draft.egressId ? nodeLabelText(draft.egressId) : validation.summary.landingName}</strong>
                  </div>
                  <div>
                    <span>将新增线路</span>
                    <strong>
                      {validation.summary.totalRouteCount} 条
                      {validation.summary.willCreateNewPool ? "（先新建 1 个中转池）" : ""}
                    </strong>
                  </div>
                </div>

                {(session.phase === "idle" || (session.phase === "partial" && !session.needsReconcile)) &&
                validation.blockingErrors.length > 0 ? (
                  <div className="gl-rc-alerts" role="alert">
                    <h4>{session.phase === "partial" ? "当前清单已变化，重试待保存项前需先满足以下条件：" : "还需完成以下确认项才能保存："}</h4>
                    <ul>
                      {validation.blockingErrors.map((msg) => (
                        <li key={msg}>{maskNewPoolText(msg)}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {validation.runtimeNotices.length > 0 && session.phase !== "done" ? (
                  <div className="gl-rc-notices" role="note">
                    <strong>配置预检提示（配置符合条件，但运行态尚需节点同步或恢复）：</strong>
                    <ul>
                      {validation.runtimeNotices.map((msg) => (
                        <li key={msg}>{maskNewPoolText(msg)}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {session.phase !== "idle" ? (
                  <div className="gl-rc-progress-panel" role="status" aria-live="polite" data-save-phase={session.phase}>
                    <p className="gl-rc-progress-summary">
                      {session.phase === "done" ? <CheckCircle2 aria-hidden="true" /> : null}
                      {maskNewPoolText(session.summaryMessage)}
                    </p>
                    {session.reconcileError ? (
                      <p className="gl-inline-error">回读状态失败详情：{maskNewPoolText(session.reconcileError)}</p>
                    ) : null}

                    {needsExternalAck && session.externalRevisionConflict ? (
                      <label className="gl-rc-ack-box">
                        <input
                          type="checkbox"
                          checked={
                            session.acknowledgedExternalRevision === session.externalRevisionConflict.actualRevision
                          }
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

                    <ul className="gl-rc-result-list" aria-label="逐项提交状态">
                      {draft.relayMode === "new-pool" ? (
                        <li className="gl-rc-result-row" data-row-status={draft.newPool.status}>
                          <span>
                            前置步骤 · 新建中转池「{privacy.masked ? (draft.newPool.createdPoolId ? privacy.poolName(draft.newPool.createdPoolId, draft.newPool.name) : privacy.text(draft.newPool.name)) : draft.newPool.name}」（{privacy.identifier(draft.newPool.id)}）
                          </span>
                          <span
                            className="gl-status"
                            data-tone={
                              draft.newPool.status === "created"
                                ? "good"
                                : draft.newPool.status === "failed" || draft.newPool.status === "conflict"
                                  ? "bad"
                                  : "warning"
                            }
                          >
                            {draft.newPool.status === "created"
                              ? `控制端已创建（rev ${draft.newPool.createdRevision ?? "1"}）`
                              : draft.newPool.status === "saving"
                                ? "创建中…"
                                : draft.newPool.status === "conflict"
                                  ? `ID 冲突：${maskNewPoolText(draft.newPool.error ?? "")}`
                                  : draft.newPool.status === "failed"
                                    ? `失败：${maskNewPoolText(draft.newPool.error ?? "")}`
                                    : "待创建"}
                          </span>
                        </li>
                      ) : null}
                      {draft.rows.map((row) => (
                        <li key={row.routeId} className="gl-rc-result-row" data-row-status={row.status} data-route-id={row.routeId}>
                          <span>
                            <NodeLabel name={nodeName(row.entryId)} regionCode={regions?.get(row.entryId)} /> →{" "}
                            {draft.egressId ? <NodeLabel name={nodeName(draft.egressId)} regionCode={regions?.get(draft.egressId)} /> : "—"}
                            <small className="gl-route-meta">（{privacy.masked ? privacy.identifier(row.routeId) : row.routeId.slice(0, 8)}）</small>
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
                                  ? "已保存（回读确认 · 待节点生效）"
                                  : "控制端已接受（待节点应用核验）"
                                : row.status === "saving"
                                  ? "顺序提交中…"
                                  : row.status === "reconciled-conflict"
                                    ? `冲突：${maskNewPoolText(row.error ?? "")}`
                                    : row.status === "failed"
                                      ? `失败：${maskNewPoolText(row.error ?? "")}`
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
                  </div>
                ) : null}

                <div className="gl-rc-footer-actions">
                  {session.phase === "done" ? (
                    <>
                      <Button type="button" variant="outline" onClick={reuseEntryGroupForNewPath}>
                        <Copy />
                        复用此入口组新建另一条走法
                      </Button>
                      {(() => {
                        const delivery = buildDeliveryRecord(draft, session);
                        const firstSavedId = delivery?.routes[0]?.routeId;
                        return delivery ? (
                          <>
                            {onViewAccountSubscription ? (
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() => onViewAccountSubscription(delivery.accountId, delivery)}
                              >
                                查看账户订阅清单
                              </Button>
                            ) : null}
                            {onViewSavedRoute && firstSavedId ? (
                              <Button
                                type="button"
                                onClick={() => onViewSavedRoute(firstSavedId, delivery)}
                              >
                                {delivery.routes.length > 1
                                  ? `查看刚保存的线路（${delivery.routes.length} 条）`
                                  : "查看这条线路"}
                              </Button>
                            ) : (
                              <Button type="button" onClick={onFinish}>
                                完成并返回线路列表
                              </Button>
                            )}
                          </>
                        ) : (
                          <Button type="button" onClick={onFinish}>
                            完成并返回线路列表
                          </Button>
                        );
                      })()}
                    </>
                  ) : session.phase === "partial" ? (
                    <>
                      <Button type="button" variant="outline" disabled={isSubmitting || busy} onClick={() => void handleManualRefresh()}>
                        <RefreshCw />
                        刷新状态
                      </Button>
                      <Button type="button" variant="outline" disabled={isSubmitting} onClick={onClose}>
                        {partialProgress || hasUncertainWrite
                          ? "关闭（保留已保存项，放弃待保存草稿）"
                          : "放弃草稿并关闭"}
                      </Button>
                      <Button type="button" disabled={!canRetry} onClick={() => void handleConfirmOrRetrySave()}>
                        仅重试待保存项（剩余 {validation.summary.pendingRouteCount} 条）
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button type="button" variant="outline" disabled={isSubmitting} onClick={onClose}>
                        取消
                      </Button>
                      <Button
                        type="button"
                        disabled={!validation.valid || isSubmitting || busy || !isOwned}
                        onClick={() => void handleConfirmOrRetrySave()}
                      >
                        {isSubmitting
                          ? "正在顺序提交…"
                          : `确认保存（新增 ${validation.summary.totalRouteCount} 条线路${validation.summary.willCreateNewPool ? " + 1 个新池" : ""}）`}
                      </Button>
                    </>
                  )}
                </div>
              </section>
            </>
          )}
        </section>

        {/* Right: Contextual Candidate Sidebar (Drag + Click / Keyboard "加入") */}
        <aside className="gl-rc-sidebar" aria-label="候选节点与中转池">
          {!draft.started ? (
            <div className="gl-rc-sidebar-idle">
              <h3>候选节点侧栏</h3>
              <p className="gl-context-copy">
                点击「批量转发 · 双跳或三跳」后，这里会按当前步骤自动筛出可选入口、中转池/中转节点和固定出口；支持拖动到画布，也支持直接点击或键盘操作「加入」。
              </p>
            </div>
          ) : (
            <>
              <header className="gl-rc-sidebar-head">
                <div>
                  <h3>{sidebarContext.title}</h3>
                  <p className="gl-context-copy">{sidebarContext.subtitle}</p>
                </div>
                <label className="gl-search gl-rc-sidebar-search">
                  <Search />
                  <input
                    aria-label="筛选候选节点"
                    placeholder="搜索名称或原因…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
              </header>

              {activeStep === "landing" && draft.rows.length === 0 ? (
                <div className="gl-rc-sidebar-next">
                  <Button type="button" variant="outline" onClick={() => setActiveStep("entry-group")}>
                    先回到第 1 步选入口
                  </Button>
                </div>
              ) : activeStep === "landing" && draft.relayMode === "direct" && draft.rows.length > 0 && landingCandidates.length > 0 && landingCandidates.every((c) => !c.eligible) ? (
                <div className="gl-rc-sidebar-next">
                  <p className="gl-context-copy">所选入口暂未共同获得任意固定落地的授权，可移出部分入口或添加中转池改建三跳代理。</p>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={draftLocked}
                    onClick={() => setRelayMode((inventory.relayPools?.length ?? 0) > 0 ? "existing-pool" : "new-pool")}
                  >
                    添加中转改走三跳
                  </Button>
                </div>
              ) : activeStep === "entry-group" && inventory.accounts.length === 0 && onCreateAccount ? (
                <div className="gl-rc-sidebar-next">
                  <Button type="button" variant="outline" onClick={onCreateAccount}>
                    前往「账户与订阅」新增账户
                  </Button>
                </div>
              ) : null}

              {filteredCandidates.length === 0 ? (
                <p className="gl-context-copy gl-rc-sidebar-empty">当前筛选下没有候选节点或中转池。</p>
              ) : (
                <ul className="gl-rc-candidate-list">
                  {filteredCandidates.map((item) => (
                    <li
                      key={item.id}
                      className="gl-rc-candidate-card"
                      data-eligible={item.eligible || undefined}
                      data-already-added={item.alreadyAdded || undefined}
                      data-candidate-id={item.id}
                      onPointerDown={(e) => startCandidateDrag(e, sidebarContext.kind, item)}
                    >
                      <div className="gl-rc-candidate-top">
                        <div className="gl-rc-candidate-title">
                          {item.eligible && !draftLocked ? (
                            <span
                              className="gl-rc-grip-handle"
                              data-drag-grip="true"
                              title="拖动到画布对应区域（触屏也可直接点右侧按钮加入）"
                            >
                              <GripVertical className="gl-rc-grip" aria-hidden="true" />
                            </span>
                          ) : null}
                          <strong>
                            <NodeLabel
                              name={item.name}
                              regionCode={sidebarContext.kind === "existing-pool" ? undefined : regions?.get(item.id)}
                            />
                          </strong>
                        </div>
                        <Button
                          type="button"
                          variant={item.eligible ? "outline" : "ghost"}
                          disabled={draftLocked || !item.eligible}
                          aria-label={`${sidebarContext.actionLabel} ${item.name}`}
                          onClick={() => applyCandidate(sidebarContext.kind, item.id)}
                        >
                          {item.alreadyAdded ? "已加入" : sidebarContext.actionLabel}
                        </Button>
                      </div>
                      {item.reasons.length > 0 ? (
                        <p className="gl-rc-candidate-reason">{item.reasons.map((r) => maskNewPoolText(r)).join("；")}</p>
                      ) : null}
                      {item.notes.length > 0 ? (
                        <p className="gl-rc-candidate-note">{item.notes.map((n) => maskNewPoolText(n)).join(" · ")}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </aside>
      </div>

      {/* Floating pointer drag preview (purely visual, pointer-events: none) */}
      {activeDrag ? (
        <div
          className="gl-rc-drag-ghost"
          data-over={activeDrag.overDropZone || undefined}
          style={{ left: activeDrag.clientX + 12, top: activeDrag.clientY - 18 }}
          aria-hidden="true"
        >
          {activeDrag.overDropZone ? `松手加入：${activeDrag.label}` : `拖动：${activeDrag.label}`}
        </div>
      ) : null}
    </div>
  );
}
