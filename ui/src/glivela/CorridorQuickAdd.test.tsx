// @vitest-environment jsdom
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountChangeResult, Inventory, Route } from "./control-types";
import { GlivelaControl } from "./Control";
import { CorridorQuickAdd } from "./CorridorQuickAdd";
import { buildCorridorTopologyLayout } from "./relay-pool-model";
import {
  buildCorridorAddEntryPreset,
  createIdleSaveSession,
  type RouteCanvasPreset,
  type SaveSessionState,
} from "./route-canvas-model";
import {
  buildPoolAddExitPreset,
  canUseCorridorQuickAdd,
  createInitialQuickAddDraft,
  evaluateQuickAddEntryCandidates,
  executeCorridorQuickAddSave,
  validateCorridorQuickAddDraft,
  type CorridorQuickAddDraft,
} from "./corridor-quick-add-model";
import type { RecentRouteDelivery } from "./route-delivery";

vi.mock("@/components/SelectControl", () => ({
  SelectControl: ({
    id,
    value,
    onValueChange,
    options,
    disabled,
    placeholder,
    "aria-label": ariaLabel,
  }: {
    id?: string;
    value: string;
    onValueChange: (value: string) => void;
    options: readonly { value: string; label: ReactNode; disabled?: boolean }[];
    disabled?: boolean;
    placeholder?: ReactNode;
    "aria-label"?: string;
  }) => (
    <select
      id={id}
      aria-label={ariaLabel}
      disabled={disabled}
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    >
      {placeholder ? <option value="">{placeholder}</option> : null}
      {options.map((opt) => (
        <option key={opt.value} value={opt.value} disabled={opt.disabled}>
          {opt.label}
        </option>
      ))}
    </select>
  ),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let activeRoot: Root | null = null;
afterEach(() => {
  if (activeRoot) {
    act(() => activeRoot?.unmount());
    activeRoot = null;
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function mount(node: ReactNode): HTMLDivElement {
  const container = document.createElement("div");
  document.body.append(container);
  activeRoot = createRoot(container);
  act(() => {
    activeRoot?.render(node);
  });
  return container;
}

function makeCert(char: string): string {
  return char.repeat(64);
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function waitForAbort(signal?: AbortSignal | null): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
  });
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement {
  const btn = [...root.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
  if (!btn) throw new Error(`Button not found: ${text}`);
  return btn;
}

function buildSyntheticInventory(overrides?: Partial<Inventory>): Inventory {
  const base: Inventory = {
    state: "owned",
    accounts: [
      {
        account: {
          id: "acct-1",
          displayName: "Synthetic Primary",
          desiredRevision: "10",
          plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
        },
        entryIds: ["entry-existing", "entry-partial", "entry-new-a", "entry-new-b", "entry-legacy"],
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [
      { id: "ep-1", entryId: "entry-existing", nodeId: "entry-existing", name: "Entry Existing", retired: false },
      { id: "ep-2", entryId: "entry-partial", nodeId: "entry-partial", name: "Entry Partial", retired: false },
      { id: "ep-3", entryId: "entry-new-a", nodeId: "entry-new-a", name: "Entry New A", retired: false },
      { id: "ep-4", entryId: "entry-new-b", nodeId: "entry-new-b", name: "Entry New B", retired: false },
      { id: "ep-5", entryId: "entry-legacy", nodeId: "entry-legacy", name: "Entry Legacy", retired: false },
      { id: "ep-6", entryId: "entry-unauth", nodeId: "entry-unauth", name: "Entry Unauth", retired: false },
    ],
    nodes: [
      { id: "entry-existing", name: "Entry Existing" },
      { id: "entry-partial", name: "Entry Partial" },
      { id: "entry-new-a", name: "Entry New A" },
      { id: "entry-new-b", name: "Entry New B" },
      { id: "entry-legacy", name: "Entry Legacy" },
      { id: "entry-unauth", name: "Entry Unauth" },
      { id: "relay-core", name: "Relay Core" },
      { id: "relay-fixed", name: "Relay Fixed" },
      { id: "exit-1", name: "Exit Alpha" },
      { id: "exit-2", name: "Exit Beta" },
      { id: "exit-3", name: "Exit Gamma" },
      { id: "exit-direct", name: "Exit Direct" },
    ],
    runtimes: [
      {
        id: "entry-existing",
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.1",
        publicIpv6: "2001:db8::1",
        reportedAt: "",
        peers: ["exit-direct"],
      },
      {
        id: "entry-partial",
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.2",
        publicIpv6: "2001:db8::2",
        reportedAt: "",
        peers: ["exit-direct"],
      },
      {
        id: "entry-new-a",
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.3",
        publicIpv6: "2001:db8::3",
        reportedAt: "",
        peers: ["exit-direct"],
      },
      {
        id: "entry-new-b",
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.4",
        publicIpv6: "2001:db8::4",
        reportedAt: "",
        peers: [],
      },
      {
        id: "entry-legacy",
        role: "entry",
        revision: "3",
        appliedRevision: "3",
        runtimeReady: true,
        relayPoolCapable: false,
        publicIpv4: "198.51.100.5",
        reportedAt: "",
        peers: ["exit-direct"],
      },
      {
        id: "entry-unauth",
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.6",
        reportedAt: "",
        peers: ["exit-direct"],
      },
      {
        id: "relay-core",
        certificateId: makeCert("a"),
        role: "landing",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        publicIpv4: "198.51.100.21",
        publicIpv6: "2001:db8::21",
        egressIp: "198.51.100.21",
        reportedAt: "",
        peers: [],
      },
      {
        id: "relay-fixed",
        certificateId: makeCert("b"),
        role: "landing",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        publicIpv4: "198.51.100.22",
        egressIp: "198.51.100.22",
        reportedAt: "",
        peers: [],
      },
      {
        id: "exit-1",
        certificateId: makeCert("c"),
        role: "landing",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        publicIpv4: "198.51.100.31",
        publicIpv6: "2001:db8::31",
        egressIp: "198.51.100.31",
        reportedAt: "",
        peers: [],
      },
      {
        id: "exit-2",
        certificateId: makeCert("d"),
        role: "landing",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        publicIpv4: "198.51.100.32",
        publicIpv6: "2001:db8::32",
        egressIp: "198.51.100.32",
        reportedAt: "",
        peers: [],
      },
      {
        id: "exit-3",
        certificateId: makeCert("e"),
        role: "landing",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        publicIpv4: "198.51.100.33",
        publicIpv6: "2001:db8::33",
        egressIp: "198.51.100.33",
        reportedAt: "",
        peers: [],
      },
      {
        id: "exit-direct",
        certificateId: makeCert("f"),
        role: "landing",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        publicIpv4: "198.51.100.34",
        egressIp: "198.51.100.34",
        reportedAt: "",
        peers: [],
      },
    ],
    relayPools: [
      {
        id: "pool-syn-relay",
        name: "Synthetic Pool",
        revision: "2",
        strategy: { expected: 1, maxRttMs: 500, tolerance: 0.05 },
        members: [
          {
            nodeId: "relay-core",
            certificateId: makeCert("a"),
            ingressIpv4: "198.51.100.21",
            ingressIpv6: "2001:db8::21",
            egressIpv4: "198.51.100.21",
            egressIpv6: "2001:db8::21",
            drained: false,
            nodeSuspended: false,
            runtimeReady: true,
          },
        ],
        routeIds: ["rt-pool-e1", "rt-pool-e2", "rt-pool-e3", "rt-pool-p1"],
      },
    ],
    routes: [
      // Pool corridor has 3 exits: entry-existing covers all 3, entry-partial covers exit-1 only
      {
        id: "rt-pool-e1",
        accountId: "acct-1",
        entryId: "entry-existing",
        relayPoolId: "pool-syn-relay",
        egressId: "exit-1",
        activeRelayIds: ["relay-core"],
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      {
        id: "rt-pool-e2",
        accountId: "acct-1",
        entryId: "entry-existing",
        relayPoolId: "pool-syn-relay",
        egressId: "exit-2",
        activeRelayIds: ["relay-core"],
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      {
        id: "rt-pool-e3",
        accountId: "acct-1",
        entryId: "entry-existing",
        relayPoolId: "pool-syn-relay",
        egressId: "exit-3",
        activeRelayIds: ["relay-core"],
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      {
        id: "rt-pool-p1",
        accountId: "acct-1",
        entryId: "entry-partial",
        relayPoolId: "pool-syn-relay",
        egressId: "exit-1",
        activeRelayIds: ["relay-core"],
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      // Direct corridor has 1 exit: exit-direct
      {
        id: "rt-direct-1",
        accountId: "acct-1",
        entryId: "entry-existing",
        egressId: "exit-direct",
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      // Legacy fixed-relay corridor
      {
        id: "rt-fixed-1",
        accountId: "acct-1",
        entryId: "entry-existing",
        relayId: "relay-fixed",
        egressId: "exit-1",
        pendingRelayPoolId: "pool-syn-relay",
        pendingLegacyCutover: true,
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
    ],
  };
  return { ...base, ...overrides };
}

function namesOf(inv: Inventory): Map<string, string> {
  return new Map(inv.nodes.map((n) => [n.id, n.name]));
}

describe("corridor-quick-add-model", () => {
  it("enables quick-add for live direct and multi-exit pool corridors, while keeping fixed-relay and unusable pools on full canvas", () => {
    const now = Date.parse("2026-11-30T00:00:00Z");
    const inv = buildSyntheticInventory();
    const names = namesOf(inv);
    const layout = buildCorridorTopologyLayout({
      inventory: inv,
      names,
      latencies: new Map(),
      now,
      latencyFailed: false,
    });

    const poolCorridor = layout.corridors.find((c) => c.id === "corridor-pool-pool-syn-relay")!;
    const directCorridor = layout.corridors.find((c) => c.id === "corridor-direct-exit-direct")!;
    const fixedCorridor = layout.corridors.find((c) => c.id === "corridor-relay-relay-fixed")!;

    const poolPreset = buildCorridorAddEntryPreset(poolCorridor, inv, names);
    expect(poolPreset.corridorKind).toBe("pool");
    expect(poolPreset.existingPoolId).toBe("pool-syn-relay");
    expect(poolPreset.egressId).toBeUndefined();
    expect(poolPreset.corridorExitIds).toEqual(["exit-1", "exit-2", "exit-3"]);
    expect(poolPreset.corridorAccountId).toBe("acct-1");
    expect(canUseCorridorQuickAdd(poolPreset, inv)).toBe(true);

    const directPreset = buildCorridorAddEntryPreset(directCorridor, inv, names);
    expect(directPreset.corridorExitIds).toEqual(["exit-direct"]);
    expect(directPreset.corridorAccountId).toBe("acct-1");
    expect(canUseCorridorQuickAdd(directPreset, inv)).toBe(true);

    const fixedPreset = buildCorridorAddEntryPreset(fixedCorridor, inv, names);
    expect(fixedPreset.corridorKind).toBe("fixed-relay");
    expect(canUseCorridorQuickAdd(fixedPreset, inv)).toBe(false);

    // Multi-account inventory preselects the corridor's common account automatically
    const multiAccountInv: Inventory = {
      ...inv,
      accounts: [
        {
          account: {
            id: "acct-other",
            displayName: "Secondary",
            desiredRevision: "2",
            plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
          },
          entryIds: ["entry-new-a"],
          usage: [],
          schedule: { nextResetAt: "" },
          traffic: {},
        },
        ...inv.accounts,
      ],
    };
    const multiAccountPreset = buildCorridorAddEntryPreset(poolCorridor, multiAccountInv, names);
    expect(multiAccountPreset.corridorAccountId).toBe("acct-1");
    expect(createInitialQuickAddDraft(multiAccountInv, multiAccountPreset).accountId).toBe("acct-1");

    // Drained pool cannot use quick-add (falls back to full canvas for explicit pool choice)
    const drainedInv: Inventory = {
      ...inv,
      relayPools: inv.relayPools!.map((pool) => ({
        ...pool,
        members: pool.members.map((m) => ({ ...m, drained: true })),
      })),
    };
    expect(canUseCorridorQuickAdd(poolPreset, drainedInv)).toBe(false);
    expect(canUseCorridorQuickAdd(null, inv)).toBe(false);
  });

  it("evaluates multi-exit pool and direct candidates accurately, detects partial coverage, and skips existing combinations", () => {
    const now = Date.parse("2026-11-30T00:00:00Z");
    const inv = buildSyntheticInventory();
    const names = namesOf(inv);
    const layout = buildCorridorTopologyLayout({
      inventory: inv,
      names,
      latencies: new Map(),
      now,
      latencyFailed: false,
    });

    // Multi-exit pool corridor
    const poolCorridor = layout.corridors.find((c) => c.id === "corridor-pool-pool-syn-relay")!;
    const poolPreset = buildCorridorAddEntryPreset(poolCorridor, inv, names);
    const poolDraft = createInitialQuickAddDraft(inv, poolPreset);
    expect(poolDraft.selectedExitIds).toEqual(["exit-1", "exit-2", "exit-3"]);
    expect(poolDraft.accountId).toBe("acct-1");

    const candidates = evaluateQuickAddEntryCandidates(inv, names, poolDraft, now);
    const existing = candidates.find((c) => c.id === "entry-existing")!;
    expect(existing.eligible).toBe(false);
    expect(existing.alreadyCoversAllSelectedExits).toBe(true);
    expect(existing.reasons[0]).toContain("已接入全部 3 个所选出口");

    const partial = candidates.find((c) => c.id === "entry-partial")!;
    expect(partial.eligible).toBe(true);
    expect(partial.existingExitCount).toBe(1);
    expect(partial.newRouteCount).toBe(2);
    expect(partial.notes[0]).toContain("已接入 1/3 个出口 · 本次补齐 2 条");

    const freshA = candidates.find((c) => c.id === "entry-new-a")!;
    expect(freshA.eligible).toBe(true);
    expect(freshA.newRouteCount).toBe(3);

    const legacy = candidates.find((c) => c.id === "entry-legacy")!;
    expect(legacy.eligible).toBe(false);
    expect(legacy.reasons).toContain("不支持中转池");

    const unauth = candidates.find((c) => c.id === "entry-unauth")!;
    expect(unauth.eligible).toBe(false);
    expect(unauth.reasons).toContain("所选账户未授权此入口");

    // Initial validation before entry selection keeps blockingErrors empty so UI stays calm
    const initialVal = validateCorridorQuickAddDraft(inv, names, poolDraft, now);
    expect(initialVal.valid).toBe(false);
    expect(initialVal.needsEntrySelection).toBe(true);
    expect(initialVal.blockingErrors).toEqual([]);

    // Selecting entry-partial plans ONLY the 2 missing exits and reports 1 skipped existing route
    const withPartial: CorridorQuickAddDraft = { ...poolDraft, selectedEntryIds: ["entry-partial"] };
    const partialVal = validateCorridorQuickAddDraft(inv, names, withPartial, now);
    expect(partialVal.valid).toBe(true);
    expect(partialVal.plannedCount).toBe(2);
    expect(partialVal.skippedExistingCount).toBe(1);

    // Direct corridor enforces peer authorization and skips existing direct entry
    const directCorridor = layout.corridors.find((c) => c.id === "corridor-direct-exit-direct")!;
    const directPreset = buildCorridorAddEntryPreset(directCorridor, inv, names);
    const directDraft = createInitialQuickAddDraft(inv, directPreset);
    const directCandidates = evaluateQuickAddEntryCandidates(inv, names, directDraft, now);
    expect(directCandidates.find((c) => c.id === "entry-existing")?.alreadyCoversAllSelectedExits).toBe(true);
    expect(directCandidates.find((c) => c.id === "entry-new-a")?.eligible).toBe(true);
    expect(directCandidates.find((c) => c.id === "entry-new-b")?.eligible).toBe(false);
    expect(directCandidates.find((c) => c.id === "entry-new-b")?.reasons[0]).toContain("尚未授权使用落地");
  });

  it("executes multi-exit saves sequentially with revision chaining, skips existing pairs, reconciles uncertain writes, and guards external revision conflicts", async () => {
    const now = Date.parse("2026-11-30T00:00:00Z");
    const serverInv = buildSyntheticInventory();
    const names = namesOf(serverInv);
    const layout = buildCorridorTopologyLayout({
      inventory: serverInv,
      names,
      latencies: new Map(),
      now,
      latencyFailed: false,
    });
    const poolCorridor = layout.corridors.find((c) => c.id === "corridor-pool-pool-syn-relay")!;
    const poolPreset = buildCorridorAddEntryPreset(poolCorridor, serverInv, names);

    // 1. Entry with 1 existing exit + 2 missing exits -> creates ONLY 2 routes (exit-2, exit-3) and never touches relay-pools
    const draft: CorridorQuickAddDraft = {
      ...createInitialQuickAddDraft(serverInv, poolPreset),
      selectedEntryIds: ["entry-partial"],
    };
    const ops: Array<{ op: string; body: Record<string, unknown> }> = [];
    let latestDraft = draft;
    let latestSession: SaveSessionState = createIdleSaveSession();

    const firstOutcome = await executeCorridorQuickAddSave({
      draft,
      session: createIdleSaveSession(),
      inventory: structuredClone(serverInv),
      names,
      now,
      executeOp: async <T,>(op: string, body: unknown): Promise<T> => {
        const p = body as Record<string, unknown>;
        ops.push({ op, body: p });
        if (op !== "routes") throw new Error(`unexpected op ${op}`);
        const nextRev = (BigInt(serverInv.accounts[0].account.desiredRevision) + 1n).toString();
        serverInv.accounts[0].account.desiredRevision = nextRev;
        serverInv.routes.push({
          id: String(p.id),
          accountId: String(p.accountId),
          entryId: String(p.entryId),
          egressId: String(p.egressId),
          relayPoolId: String(p.relayPoolId),
          port: 24000,
          enabled: true,
          hideNative: Boolean(p.hideNative),
          state: "reconciling",
        });
        return {
          accountId: String(p.accountId),
          desiredRevision: nextRev,
          appliedRevision: "10",
          state: "reconciling",
          pendingEntries: [String(p.entryId)],
        } as AccountChangeResult as T;
      },
      reloadInventory: async () => structuredClone(serverInv),
      onUpdate: (nextDraft, nextSession) => {
        latestDraft = nextDraft;
        latestSession = nextSession;
      },
    });

    expect(firstOutcome.session.phase).toBe("done");
    expect(latestSession.phase).toBe("done");
    expect(ops).toHaveLength(2);
    expect(ops.every((item) => item.op === "routes")).toBe(true);
    expect(ops.map((item) => item.body.egressId)).toEqual(["exit-2", "exit-3"]);
    expect(ops.map((item) => item.body.expectedRevision)).toEqual(["10", "11"]);
    expect(ops.every((item) => item.body.relayPoolId === "pool-syn-relay")).toBe(true);
    expect(latestDraft.lockedRows.every((r) => r.status === "saved")).toBe(true);

    // 2. Uncertain write on row 2 (applied on server despite client timeout) reconciles cleanly to done without duplicate writes
    const serverInv2 = buildSyntheticInventory();
    const draft2: CorridorQuickAddDraft = {
      ...createInitialQuickAddDraft(serverInv2, poolPreset),
      selectedEntryIds: ["entry-partial"],
    };
    let writeCalls = 0;
    const recOutcome = await executeCorridorQuickAddSave({
      draft: draft2,
      session: createIdleSaveSession(),
      inventory: structuredClone(serverInv2),
      names,
      now,
      executeOp: async <T,>(op: string, body: unknown): Promise<T> => {
        writeCalls += 1;
        const p = body as Record<string, unknown>;
        const nextRev = (BigInt(serverInv2.accounts[0].account.desiredRevision) + 1n).toString();
        serverInv2.accounts[0].account.desiredRevision = nextRev;
        serverInv2.routes.push({
          id: String(p.id),
          accountId: String(p.accountId),
          entryId: String(p.entryId),
          egressId: String(p.egressId),
          relayPoolId: String(p.relayPoolId),
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "reconciling",
        });
        if (writeCalls === 2) {
          throw new Error("network timeout after commit");
        }
        return {
          accountId: String(p.accountId),
          desiredRevision: nextRev,
          appliedRevision: "10",
          state: "reconciling",
          pendingEntries: [String(p.entryId)],
        } as AccountChangeResult as T;
      },
      reloadInventory: async () => structuredClone(serverInv2),
      onUpdate: () => {},
    });
    expect(writeCalls).toBe(2);
    expect(recOutcome.session.phase).toBe("done");
    expect(recOutcome.draft.lockedRows[0].status).toBe("saved");
    expect(recOutcome.draft.lockedRows[1].status).toBe("saved");
    expect(recOutcome.draft.lockedRows[1].reconciledFromInventory).toBe(true);

    // 3. External account revision bump before write stops safely with zero writes until acknowledged
    const serverInv3 = buildSyntheticInventory();
    const staleSnapshot = structuredClone(serverInv3);
    serverInv3.accounts[0].account.desiredRevision = "15";
    const draft3: CorridorQuickAddDraft = {
      ...createInitialQuickAddDraft(staleSnapshot, poolPreset),
      selectedEntryIds: ["entry-new-a"],
    };
    let opCalls = 0;
    const conflictOutcome = await executeCorridorQuickAddSave({
      draft: draft3,
      session: createIdleSaveSession(),
      inventory: staleSnapshot,
      names,
      now,
      executeOp: async <T,>() => {
        opCalls += 1;
        return {} as T;
      },
      reloadInventory: async () => structuredClone(serverInv3),
      onUpdate: () => {},
    });
    expect(opCalls).toBe(0);
    expect(conflictOutcome.session.phase).toBe("partial");
    expect(conflictOutcome.session.externalRevisionConflict).toEqual({
      expectedRevision: "10",
      actualRevision: "15",
    });
  });
});

describe("CorridorQuickAdd UI and GlivelaControl topology routing", () => {
  it("adds fixed exits for the pool's existing account entries and reconciles a lost save response", async () => {
    const server = buildSyntheticInventory();
    const unrelated = structuredClone(server.accounts[0]);
    unrelated.account.id = "acct-unrelated";
    unrelated.entryIds = ["entry-new-a"];
    server.accounts.unshift(unrelated);
    const account = server.accounts[1].account;
    const pool = server.relayPools![0];
    const poolOnlyExit = server.runtimes.find((rt) => rt.id === "exit-direct")!;
    poolOnlyExit.publicIpv4 = undefined;
    const writes: Record<string, unknown>[] = [];
    const container = mount(
      <CorridorQuickAdd
        inventory={structuredClone(server)}
        names={namesOf(server)}
        relayHostAddresses={new Map([[poolOnlyExit.id, { ipv4: [], ipv6: ["2001:db8::34"] }]])}
        now={Date.parse("2026-11-30T00:00:00Z")}
        busy={false}
        preset={buildPoolAddExitPreset(pool)}
        executeBatch={async (runner) => {
          await runner({
            executeOp: async <T,>(operation: string, body: unknown): Promise<T> => {
              expect(operation).toBe("routes");
              const payload = body as Record<string, unknown>;
              expect(payload.expectedRevision).toBe(account.desiredRevision);
              writes.push(payload);
              account.desiredRevision = (BigInt(account.desiredRevision) + 1n).toString();
              server.routes.push({
                id: String(payload.id),
                accountId: String(payload.accountId),
                entryId: String(payload.entryId),
                egressId: String(payload.egressId),
                relayPoolId: String(payload.relayPoolId),
                landingAddress: String(payload.landingAddress),
                port: 24000,
                enabled: true,
                hideNative: false,
                state: "reconciling",
              });
              if (writes.length === 1) throw new Error("save response lost");
              return { desiredRevision: account.desiredRevision, state: "reconciling" } as T;
            },
            reloadInventory: async () => structuredClone(server),
          });
        }}
        onRefreshInventory={async () => structuredClone(server)}
        onClose={() => {}}
      />,
    );
    expect(container.textContent).toContain("沿用 2 个入口");
    expect(container.querySelector('[aria-label="线路所属账户"]')).toBeNull();
    expect(container.querySelector('[aria-label="选择入口节点"]')).toBeNull();
    expect(container.querySelector('[aria-label="选择出口 Relay Core"]')).toBeNull();
    const alpha = container.querySelector<HTMLInputElement>('[aria-label="选择出口 Exit Alpha"]')!;
    expect(alpha.disabled).toBe(true);
    expect(findButtonByText(container, "请选择固定出口").disabled).toBe(true);

    const beta = container.querySelector<HTMLInputElement>('[aria-label="选择出口 Exit Beta"]')!;
    const direct = container.querySelector<HTMLInputElement>('[aria-label="选择出口 Exit Direct"]')!;
    await act(async () => beta.click());
    await act(async () => direct.click());
    const address = container.querySelector<HTMLInputElement>('[aria-label="Exit Direct的落地连接地址"]')!;
    expect(address.value).toBe("2001:db8::34");
    expect(writes).toHaveLength(0);

    await act(async () => findButtonByText(container, "确认添加（3 条线路）").click());
    expect(writes).toHaveLength(1);
    expect(container.querySelector('[data-save-phase="partial"]')).not.toBeNull();
    expect(container.querySelector('[data-row-status="saved"]')).not.toBeNull();
    await act(async () => findButtonByText(container, "仅重试待保存项（剩余 2 条）").click());
    expect(container.querySelector('[data-save-phase="done"]')).not.toBeNull();
    expect(writes.map((payload) => [payload.entryId, payload.egressId, payload.landingAddress])).toEqual([
      ["entry-existing", "exit-direct", "2001:db8::34"],
      ["entry-partial", "exit-2", "2001:db8::32"],
      ["entry-partial", "exit-direct", "2001:db8::34"],
    ]);
    expect(writes.every((payload) => payload.accountId === account.id && payload.relayPoolId === pool.id)).toBe(true);
  });

  it("renders a clean entry picker for a multi-exit pool corridor, supports unchecking exits, submits in one confirm, and switches to full canvas without writes", async () => {
    const now = Date.parse("2026-11-30T00:00:00Z");
    const serverInv = buildSyntheticInventory();
    const names = namesOf(serverInv);
    const layout = buildCorridorTopologyLayout({
      inventory: serverInv,
      names,
      latencies: new Map(),
      now,
      latencyFailed: false,
    });
    const poolCorridor = layout.corridors.find((c) => c.id === "corridor-pool-pool-syn-relay")!;
    const poolPreset: RouteCanvasPreset = buildCorridorAddEntryPreset(poolCorridor, serverInv, names);

    const routePayloads: Record<string, unknown>[] = [];
    const deliveries: Omit<RecentRouteDelivery, "seq">[] = [];
    const onSwitchToFullCanvas = vi.fn();
    const onClose = vi.fn();

    const container = mount(
      <CorridorQuickAdd
        inventory={structuredClone(serverInv)}
        names={names}
        now={now}
        busy={false}
        preset={poolPreset}
        executeBatch={async (runner) => {
          await runner({
            executeOp: async <T,>(op: string, body: unknown): Promise<T> => {
              if (op !== "routes") throw new Error(`unexpected op ${op}`);
              const p = body as Record<string, unknown>;
              routePayloads.push(p);
              const nextRev = (BigInt(serverInv.accounts[0].account.desiredRevision) + 1n).toString();
              serverInv.accounts[0].account.desiredRevision = nextRev;
              serverInv.routes.push({
                id: String(p.id),
                accountId: String(p.accountId),
                entryId: String(p.entryId),
                egressId: String(p.egressId),
                relayPoolId: String(p.relayPoolId),
                port: 24000,
                enabled: true,
                hideNative: false,
                state: "reconciling",
              } as Route);
              return {
                accountId: String(p.accountId),
                desiredRevision: nextRev,
                appliedRevision: "10",
                state: "reconciling",
                pendingEntries: [String(p.entryId)],
              } as AccountChangeResult as T;
            },
            reloadInventory: async () => structuredClone(serverInv),
          });
        }}
        onRefreshInventory={async () => structuredClone(serverInv)}
        onDeliveryRecorded={(rec) => deliveries.push(rec)}
        onSwitchToFullCanvas={onSwitchToFullCanvas}
        onClose={onClose}
      />,
    );

    // Calm initial state: no red alert box, single account hides dropdown, 3 exit chips all pressed
    expect(container.querySelector(".gl-rc-alerts")).toBeNull();
    expect(container.querySelector('select[aria-label="线路所属账户"]')).toBeNull();
    const exitChips = [...container.querySelectorAll<HTMLButtonElement>(".gl-qa-exit-chip")];
    expect(exitChips).toHaveLength(3);
    expect(exitChips.every((chip) => chip.getAttribute("aria-pressed") === "true")).toBe(true);
    expect(findButtonByText(container, "请选择入口节点").disabled).toBe(true);

    // Clicking "改用完整线路画布" triggers callback with zero writes
    await act(async () => findButtonByText(container, "改用完整线路画布").click());
    expect(onSwitchToFullCanvas).toHaveBeenCalledTimes(1);
    expect(routePayloads).toHaveLength(0);

    // Uncheck Exit Gamma so only 2 exits remain selected, then check Entry New A
    const exit3Chip = exitChips.find((chip) => chip.textContent?.includes("Exit Gamma"))!;
    await act(async () => exit3Chip.click());
    expect(exit3Chip.getAttribute("aria-pressed")).toBe("false");

    const entryCheckbox = container.querySelector<HTMLInputElement>('input[aria-label="选择入口 Entry New A"]')!;
    expect(entryCheckbox).not.toBeNull();
    await act(async () => entryCheckbox.click());

    const confirmBtn = findButtonByText(container, "确认添加（2 条线路）");
    expect(confirmBtn.disabled).toBe(false);
    await act(async () => confirmBtn.click());
    await flushMicrotasks();

    expect(container.querySelector('[data-save-phase="done"]')).not.toBeNull();
    expect(routePayloads).toHaveLength(2);
    expect(routePayloads.map((p) => p.egressId)).toEqual(["exit-1", "exit-2"]);
    expect(routePayloads.every((p) => p.entryId === "entry-new-a" && p.relayPoolId === "pool-syn-relay")).toBe(true);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].source).toBe("quick-add");
    expect(deliveries[0].routes).toHaveLength(2);
  });

  it("routes pool/direct corridor add-entry to compact quick-add sheet and keeps fixed-relay and top-bar new route on full canvas", async () => {
    const server = buildSyntheticInventory();
    const writes: Array<{ op: string; body: Record<string, unknown> }> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") return jsonRes(structuredClone(server));
        if (op === "routes") {
          writes.push({ op, body });
          const nextRev = (BigInt(server.accounts[0].account.desiredRevision) + 1n).toString();
          server.accounts[0].account.desiredRevision = nextRev;
          server.routes.push({
            id: String(body.id),
            accountId: String(body.accountId),
            entryId: String(body.entryId),
            egressId: String(body.egressId),
            relayPoolId: typeof body.relayPoolId === "string" ? body.relayPoolId : undefined,
            port: 24000,
            enabled: true,
            hideNative: false,
            state: "reconciling",
          });
          return jsonRes({ accountId: String(body.accountId), desiredRevision: nextRev, state: "reconciling", pendingEntries: [String(body.entryId)] });
        }
        if (op === "route-latencies") return jsonRes({ latencies: [] });
        if (op === "link-speeds") {
          if (typeof body.afterRevision === "string" && body.afterRevision.length > 0) {
            return waitForAbort(init?.signal);
          }
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const container = mount(<GlivelaControl standalone initialPage="routes" initialRoutesView="topology" />);
    await flushMicrotasks();

    // 1. Clicking "+ 添加入口" on pool corridor opens compact quick-add sheet (NOT full canvas)
    const poolAddBtn = container.querySelector<SVGGElement>(
      '[data-corridor-action="add-entry"][data-corridor-id="corridor-pool-pool-syn-relay"]',
    )!;
    expect(poolAddBtn).not.toBeNull();
    const poolNode = container.querySelector<SVGGElement>(
      '[role="button"][aria-label^="中转池 Synthetic Pool ·"]',
    )!;
    expect(poolNode).not.toBeNull();
    await act(async () => poolNode.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await act(async () => findButtonByText(container, "添加出口").click());
    expect(document.body.querySelector('[aria-label="选择固定出口"]')).not.toBeNull();
    expect(writes).toHaveLength(0);
    await act(async () => findButtonByText(document.body, "取消").click());
    await act(async () => poolAddBtn.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    expect(document.body.querySelector(".gl-corridor-quick-add-sheet")).not.toBeNull();
    expect(document.body.querySelector(".gl-route-canvas-sheet")).toBeNull();
    expect(document.body.querySelector('[data-corridor-quick-add="true"]')).not.toBeNull();

    // Selecting 1 new entry adds all 3 exits in one confirmation
    const entryCheckbox = document.body.querySelector<HTMLInputElement>('input[aria-label="选择入口 Entry New A"]')!;
    await act(async () => entryCheckbox.click());
    await act(async () => findButtonByText(document.body, "确认添加（3 条线路）").click());
    await flushMicrotasks();
    expect(writes).toHaveLength(3);
    expect(writes.map((w) => w.body.egressId)).toEqual(["exit-1", "exit-2", "exit-3"]);
    await act(async () => findButtonByText(document.body, "完成").click());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // 2. Clicking "+ 添加入口" on direct corridor opens quick-add and can switch to full canvas cleanly
    const directAddBtn = container.querySelector<SVGGElement>(
      '[data-corridor-action="add-entry"][data-corridor-id="corridor-direct-exit-direct"]',
    )!;
    await act(async () => directAddBtn.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(document.body.querySelector(".gl-corridor-quick-add-sheet")).not.toBeNull();
    await act(async () => findButtonByText(document.body, "改用完整线路画布").click());
    expect(document.body.querySelector(".gl-route-canvas-sheet")).not.toBeNull();
    expect(document.body.querySelector(".gl-rc-preset-banner")?.textContent).toContain("Exit Direct");
    await act(async () => findButtonByText(document.body, "取消").click());

    // 3. Clicking "+ 添加入口" on fixed-relay corridor stays on full canvas directly
    const fixedAddBtn = container.querySelector<SVGGElement>(
      '[data-corridor-action="add-entry"][data-corridor-id="corridor-relay-relay-fixed"]',
    )!;
    await act(async () => fixedAddBtn.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(document.body.querySelector(".gl-route-canvas-sheet")).not.toBeNull();
    expect(document.body.querySelector('[data-preset-kind="fixed-relay"]')).not.toBeNull();
    await act(async () => findButtonByText(document.body, "取消").click());

    // 4. Top-bar "新增线路" stays on blank full canvas
    await act(async () => findButtonByText(container, "新增线路").click());
    expect(document.body.querySelector(".gl-route-canvas-sheet")).not.toBeNull();
    expect(document.body.querySelector('[data-canvas-empty="true"]')).not.toBeNull();
  });

  it("completes cleanly when all locked rows reconcile alongside an external revision bump, and blocks unacknowledged external conflict retries", async () => {
    const now = Date.parse("2026-11-30T00:00:00Z");
    const baseInv = buildSyntheticInventory();
    const names = namesOf(baseInv);
    const layout = buildCorridorTopologyLayout({
      inventory: baseInv,
      names,
      latencies: new Map(),
      now,
      latencyFailed: false,
    });
    const poolCorridor = layout.corridors.find((c) => c.id === "corridor-pool-pool-syn-relay")!;
    const poolPreset = buildCorridorAddEntryPreset(poolCorridor, baseInv, names);

    // 1. P1 regression: needsReconcile retry where all rows already succeeded on server AND another operator bumped revision -> done (zero deadlock)
    const serverAfterBoth = buildSyntheticInventory();
    serverAfterBoth.accounts[0].account.desiredRevision = "14"; // +1 our row, +3 external
    serverAfterBoth.routes.push({
      id: "rt-reconcile-only",
      accountId: "acct-1",
      entryId: "entry-new-a",
      egressId: "exit-1",
      relayPoolId: "pool-syn-relay",
      port: 24000,
      enabled: true,
      hideNative: false,
      state: "reconciling",
    });
    const pendingDraft: CorridorQuickAddDraft = {
      ...createInitialQuickAddDraft(baseInv, poolPreset),
      selectedExitIds: ["exit-1"],
      selectedEntryIds: ["entry-new-a"],
      lockedRows: [
        { routeId: "rt-reconcile-only", entryId: "entry-new-a", egressId: "exit-1", status: "failed", error: "timeout" },
      ],
    };
    let extraOps = 0;
    const doneOutcome = await executeCorridorQuickAddSave({
      draft: pendingDraft,
      session: {
        phase: "partial",
        needsReconcile: true,
        lastKnownAccountRevision: "10",
        summaryMessage: "uncertain",
      },
      inventory: baseInv,
      names,
      now,
      executeOp: async <T,>() => {
        extraOps += 1;
        return {} as T;
      },
      reloadInventory: async () => structuredClone(serverAfterBoth),
      onUpdate: () => {},
    });
    expect(extraOps).toBe(0);
    expect(doneOutcome.session.phase).toBe("done");
    expect(doneOutcome.draft.lockedRows[0].status).toBe("saved");
    expect(doneOutcome.draft.lockedRows[0].reconciledFromInventory).toBe(true);

    // 2. P2 regression: pre-write external revision conflict MUST stay blocked on unacknowledged retry even after inventory refreshes
    const serverBumped = buildSyntheticInventory();
    const staleSnap = structuredClone(serverBumped);
    serverBumped.accounts[0].account.desiredRevision = "15";
    const preWriteDraft: CorridorQuickAddDraft = {
      ...createInitialQuickAddDraft(staleSnap, poolPreset),
      selectedExitIds: ["exit-1"],
      selectedEntryIds: ["entry-new-a"],
    };
    let preWriteOps = 0;
    const firstConflict = await executeCorridorQuickAddSave({
      draft: preWriteDraft,
      session: createIdleSaveSession(),
      inventory: staleSnap,
      names,
      now,
      executeOp: async <T,>() => {
        preWriteOps += 1;
        return {} as T;
      },
      reloadInventory: async () => structuredClone(serverBumped),
      onUpdate: () => {},
    });
    expect(preWriteOps).toBe(0);
    expect(firstConflict.session.phase).toBe("partial");
    expect(firstConflict.session.lastKnownAccountRevision).toBe("10");
    expect(firstConflict.session.externalRevisionConflict).toEqual({ expectedRevision: "10", actualRevision: "15" });

    // Retrying with refreshed inventory (R15) but WITHOUT acknowledging must STILL block with zero writes
    const unackedRetry = await executeCorridorQuickAddSave({
      draft: firstConflict.draft,
      session: firstConflict.session,
      inventory: structuredClone(serverBumped),
      names,
      now,
      executeOp: async <T,>() => {
        preWriteOps += 1;
        return {} as T;
      },
      reloadInventory: async () => structuredClone(serverBumped),
      onUpdate: () => {},
    });
    expect(preWriteOps).toBe(0);
    expect(unackedRetry.session.phase).toBe("partial");
    expect(unackedRetry.session.externalRevisionConflict).toEqual({ expectedRevision: "10", actualRevision: "15" });

    // Retrying AFTER explicit acknowledgement succeeds with expectedRevision "15"
    const ackedPayloads: Record<string, unknown>[] = [];
    const ackedRetry = await executeCorridorQuickAddSave({
      draft: unackedRetry.draft,
      session: { ...unackedRetry.session, acknowledgedExternalRevision: "15" },
      inventory: structuredClone(serverBumped),
      names,
      now,
      executeOp: async <T,>(_op: string, body: unknown) => {
        const p = body as Record<string, unknown>;
        ackedPayloads.push(p);
        serverBumped.accounts[0].account.desiredRevision = "16";
        return { accountId: "acct-1", desiredRevision: "16", appliedRevision: "15", state: "reconciling", pendingEntries: ["entry-new-a"] } as AccountChangeResult as T;
      },
      reloadInventory: async () => structuredClone(serverBumped),
      onUpdate: () => {},
    });
    expect(ackedRetry.session.phase).toBe("done");
    expect(ackedPayloads).toHaveLength(1);
    expect(ackedPayloads[0].expectedRevision).toBe("15");

    // 3. P2 regression: post-write partial failure + external revision bump preserves expectedAfterReconcile and blocks unacked retry
    const serverPartial = buildSyntheticInventory();
    const partialDraft: CorridorQuickAddDraft = {
      ...createInitialQuickAddDraft(serverPartial, poolPreset),
      selectedExitIds: ["exit-1", "exit-2"],
      selectedEntryIds: ["entry-new-a"],
    };
    let attempt = 0;
    const partialFail = await executeCorridorQuickAddSave({
      draft: partialDraft,
      session: createIdleSaveSession(),
      inventory: structuredClone(serverPartial),
      names,
      now,
      executeOp: async <T,>(_op: string, body: unknown) => {
        attempt += 1;
        const p = body as Record<string, unknown>;
        if (attempt === 1) {
          serverPartial.accounts[0].account.desiredRevision = "11";
          serverPartial.routes.push({
            id: String(p.id),
            accountId: "acct-1",
            entryId: "entry-new-a",
            egressId: "exit-1",
            relayPoolId: "pool-syn-relay",
            port: 24000,
            enabled: true,
            hideNative: false,
            state: "reconciling",
          });
          return { accountId: "acct-1", desiredRevision: "11", appliedRevision: "10", state: "reconciling", pendingEntries: ["entry-new-a"] } as AccountChangeResult as T;
        }
        // Concurrent external edit bumps revision to 13 before row 2 fails
        serverPartial.accounts[0].account.desiredRevision = "13";
        throw new Error("409 revision mismatch");
      },
      reloadInventory: async () => structuredClone(serverPartial),
      onUpdate: () => {},
    });
    expect(partialFail.session.phase).toBe("partial");
    expect(partialFail.session.lastKnownAccountRevision).toBe("11");
    expect(partialFail.session.externalRevisionConflict).toEqual({ expectedRevision: "11", actualRevision: "13" });

    let unackedPostWrites = 0;
    const unackedPostRetry = await executeCorridorQuickAddSave({
      draft: partialFail.draft,
      session: partialFail.session,
      inventory: structuredClone(serverPartial),
      names,
      now,
      executeOp: async <T,>() => {
        unackedPostWrites += 1;
        return {} as T;
      },
      reloadInventory: async () => structuredClone(serverPartial),
      onUpdate: () => {},
    });
    expect(unackedPostWrites).toBe(0);
    expect(unackedPostRetry.session.phase).toBe("partial");
    expect(unackedPostRetry.session.externalRevisionConflict).toEqual({ expectedRevision: "11", actualRevision: "13" });
  });

  it("handles live deleted-account fallback, unchecking all exits, non-invalid completed rows, advanced options, sheet locking, and zero-write fallback to full canvas", async () => {
    const now = Date.parse("2026-11-30T00:00:00Z");
    const baseInv = buildSyntheticInventory();
    const multiAccInv: Inventory = {
      ...baseInv,
      accounts: [
        ...baseInv.accounts,
        {
          account: {
            id: "acct-2",
            displayName: "Backup Account",
            desiredRevision: "4",
            plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
          },
          entryIds: ["entry-new-a", "entry-new-b"],
          usage: [],
          schedule: { nextResetAt: "" },
          traffic: {},
        },
      ],
    };
    const names = namesOf(multiAccInv);
    const layout = buildCorridorTopologyLayout({
      inventory: multiAccInv,
      names,
      latencies: new Map(),
      now,
      latencyFailed: false,
    });
    const poolCorridor = layout.corridors.find((c) => c.id === "corridor-pool-pool-syn-relay")!;
    const poolPreset = buildCorridorAddEntryPreset(poolCorridor, multiAccInv, names);

    // 1. P2 UI regression: deleting selected acct-1 leaving only acct-2 reveals selector instead of contradictory inline label
    let serverInv = structuredClone(multiAccInv);
    let pushInventory!: (next: Inventory) => void;
    const routeWrites: Record<string, unknown>[] = [];
    const lockStates: boolean[] = [];

    function LiveHarness() {
      const [inv, setInv] = useState<Inventory>(() => structuredClone(serverInv));
      pushInventory = (next: Inventory) => {
        serverInv = structuredClone(next);
        setInv(structuredClone(next));
      };
      return (
        <CorridorQuickAdd
          inventory={inv}
          names={names}
          now={now}
          busy={false}
          preset={poolPreset}
          onLockChange={(locked) => lockStates.push(locked)}
          executeBatch={async (runner) => {
            await runner({
              executeOp: async <T,>(_op: string, body: unknown) => {
                const p = body as Record<string, unknown>;
                routeWrites.push(p);
                const acc = serverInv.accounts.find((a) => a.account.id === p.accountId)!;
                const nextRev = (BigInt(acc.account.desiredRevision) + 1n).toString();
                acc.account.desiredRevision = nextRev;
                serverInv.routes.push({
                  id: String(p.id),
                  accountId: String(p.accountId),
                  entryId: String(p.entryId),
                  egressId: String(p.egressId),
                  relayPoolId: String(p.relayPoolId),
                  udp: Boolean(p.udp),
                  hideNative: Boolean(p.hideNative),
                  ingressFamily: typeof p.ingressFamily === "string" ? p.ingressFamily : undefined,
                  port: 24000,
                  enabled: true,
                  state: "reconciling",
                });
                setInv(structuredClone(serverInv));
                return {
                  accountId: String(p.accountId),
                  desiredRevision: nextRev,
                  appliedRevision: "4",
                  state: "reconciling",
                  pendingEntries: [String(p.entryId)],
                } as AccountChangeResult as T;
              },
              reloadInventory: async () => {
                const snap = structuredClone(serverInv);
                setInv(snap);
                return snap;
              },
            });
          }}
          onRefreshInventory={async () => {
            const snap = structuredClone(serverInv);
            setInv(snap);
            return snap;
          }}
          onClose={() => {}}
        />
      );
    }

    const container = mount(<LiveHarness />);
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="线路所属账户"]')?.value).toBe("acct-1");

    // Live refresh removes acct-1 leaving only acct-2
    const onlyAcct2: Inventory = {
      ...structuredClone(multiAccInv),
      accounts: [structuredClone(multiAccInv.accounts[1])],
    };
    await act(async () => pushInventory(onlyAcct2));
    expect(container.querySelector(".gl-qa-account-inline")).toBeNull();
    const accountSelect = container.querySelector<HTMLSelectElement>('select[aria-label="线路所属账户"]')!;
    expect(accountSelect).not.toBeNull();
    expect(container.textContent).toContain("原选账户已不在当前清单中");

    // Re-selecting acct-2 restores single-matching inline label cleanly
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(accountSelect, "acct-2");
      accountSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector(".gl-qa-account-inline")?.textContent).toContain("Backup Account");

    // 2. P3 regression: unchecking all exits marks every entry ineligible (no false eligible flip)
    const exitChips = [...container.querySelectorAll<HTMLButtonElement>(".gl-qa-exit-chip")];
    for (const chip of exitChips) {
      await act(async () => chip.click());
    }
    expect(container.querySelectorAll(".gl-qa-entry-list li")).toHaveLength(0);
    expect(container.textContent).toContain("请至少保留 1 个目标固定出口");

    // Re-enable Exit Alpha only, set advanced options (udp + hideNative + ipv4), select Entry New A, save
    await act(async () => exitChips[0].click());
    const udpToggle = container.querySelector<HTMLInputElement>('input[role="switch"][id$="-udp"]')!;
    const hideNativeToggle = container.querySelector<HTMLInputElement>('input[role="switch"][id$="-hide-native"]')!;
    const familySelect = container.querySelector<HTMLSelectElement>('select[aria-label="入口到中转地址族"]')!;
    await act(async () => {
      udpToggle.click();
      hideNativeToggle.click();
      setter?.call(familySelect, "ipv4");
      familySelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const entryA = container.querySelector<HTMLInputElement>('input[aria-label="选择入口 Entry New A"]')!;
    await act(async () => entryA.click());
    await act(async () => findButtonByText(container, "确认添加（1 条线路）").click());
    await flushMicrotasks();

    // 3. P3 regression: completed row has NO data-invalid="true" and shows "本次已添加", advanced fields forwarded
    expect(routeWrites).toHaveLength(1);
    expect(routeWrites[0]).toMatchObject({
      accountId: "acct-2",
      entryId: "entry-new-a",
      egressId: "exit-1",
      relayPoolId: "pool-syn-relay",
      udp: true,
      hideNative: true,
      ingressFamily: "ipv4",
    });
    const completedRow = container.querySelector<HTMLLabelElement>('label[data-entry-id="entry-new-a"]')!;
    expect(completedRow.getAttribute("data-invalid")).toBeNull();
    expect(completedRow.textContent).toContain("本次已添加");
    expect(lockStates.at(-1)).toBe(false);
  });

  it("keeps full-canvas fallback available after zero-write live validation failure and locks sheet during partial progress", async () => {
    const now = Date.parse("2026-11-30T00:00:00Z");
    const baseInv = buildSyntheticInventory();
    const names = namesOf(baseInv);
    const layout = buildCorridorTopologyLayout({
      inventory: baseInv,
      names,
      latencies: new Map(),
      now,
      latencyFailed: false,
    });
    const poolCorridor = layout.corridors.find((c) => c.id === "corridor-pool-pool-syn-relay")!;
    const poolPreset = buildCorridorAddEntryPreset(poolCorridor, baseInv, names);

    // Zero-write live-validation failure (pool drained right before save) keeps "改用完整线路画布" available in partial
    const drainedServer = buildSyntheticInventory({
      relayPools: baseInv.relayPools!.map((p) => ({
        ...p,
        members: p.members.map((m) => ({ ...m, drained: true })),
      })),
    });
    const switchFn = vi.fn();
    const lockStates: boolean[] = [];
    const partialContainer = mount(
      <CorridorQuickAdd
        inventory={structuredClone(baseInv)}
        names={names}
        now={now}
        busy={false}
        preset={poolPreset}
        onLockChange={(locked) => lockStates.push(locked)}
        executeBatch={async (runner) => {
          await runner({
            executeOp: async <T,>() => {
              throw new Error("should not write when pool drained");
            },
            reloadInventory: async () => structuredClone(drainedServer),
          });
        }}
        onRefreshInventory={async () => structuredClone(drainedServer)}
        onSwitchToFullCanvas={switchFn}
        onClose={() => {}}
      />,
    );
    await act(async () =>
      partialContainer.querySelector<HTMLInputElement>('input[aria-label="选择入口 Entry New A"]')!.click(),
    );
    await act(async () => findButtonByText(partialContainer, "确认添加（3 条线路）").click());
    await flushMicrotasks();

    expect(partialContainer.querySelector('[data-save-phase="partial"]')).not.toBeNull();
    expect(lockStates.at(-1)).toBe(false);
    const switchBtn = findButtonByText(partialContainer, "改用完整线路画布");
    expect(switchBtn.disabled).toBe(false);
    await act(async () => switchBtn.click());
    expect(switchFn).toHaveBeenCalledTimes(1);
  });
});
