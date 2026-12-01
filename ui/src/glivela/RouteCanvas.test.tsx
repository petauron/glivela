// @vitest-environment jsdom
import { act, useState, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { AccountChangeResult, Inventory, RelayPoolView, Route } from "./control-types";
import { RouteCanvas } from "./RouteCanvas";
import { buildCorridorTopologyLayout } from "./relay-pool-model";
import {
  buildCorridorAddEntryPreset,
  createIdleSaveSession,
  createInitialCanvasDraft,
  createInitialDraftPool,
  createPlannedRouteRow,
  evaluateEntryCandidates,
  evaluateLandingCandidates,
  executeRouteCanvasSave,
  resolveInitialCanvasStep,
  suggestDraftPoolId,
  validateRouteCanvasDraft,
  type RouteCanvasDraft,
  type RouteCanvasPreset,
} from "./route-canvas-model";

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
    <select id={id} aria-label={ariaLabel} disabled={disabled} value={value} onChange={(e) => onValueChange(e.target.value)}>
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
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function makeCert(char: string): string {
  return char.repeat(64);
}

function baseInventory(overrides?: Partial<Inventory>): Inventory {
  const inv: Inventory = {
    state: "owned",
    accounts: [
      {
        account: {
          id: "acct-1",
          displayName: "Primary",
          desiredRevision: "10",
          plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
        },
        entryIds: ["entry-a", "entry-b", "entry-legacy", "entry-offline"],
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [
      { id: "ep-a", entryId: "entry-a", nodeId: "entry-a", name: "Entry A", retired: false },
      { id: "ep-b", entryId: "entry-b", nodeId: "entry-b", name: "Entry B", retired: false },
      { id: "ep-legacy", entryId: "entry-legacy", nodeId: "entry-legacy", name: "Entry Legacy", retired: false },
      { id: "ep-offline", entryId: "entry-offline", nodeId: "entry-offline", name: "Entry Offline", retired: false },
      { id: "ep-unauth", entryId: "entry-unauth", nodeId: "entry-unauth", name: "Entry Unauth", retired: false },
    ],
    nodes: [
      { id: "entry-a", name: "Entry A" },
      { id: "entry-b", name: "Entry B" },
      { id: "entry-legacy", name: "Entry Legacy" },
      { id: "entry-offline", name: "Entry Offline" },
      { id: "entry-unauth", name: "Entry Unauth" },
      { id: "landing-shared", name: "Landing Shared" },
      { id: "landing-only-a", name: "Landing Only A" },
      { id: "landing-v4", name: "Landing IPv4 Only" },
      { id: "relay-1", name: "Relay 1" },
      { id: "relay-v6", name: "Relay IPv6 Only" },
    ],
    runtimes: [
      {
        id: "entry-a",
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.1",
        publicIpv6: "2001:db8::1",
        reportedAt: "",
        peers: ["landing-shared", "landing-only-a", "landing-v4"],
      },
      {
        id: "entry-b",
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.2",
        publicIpv6: "2001:db8::2",
        reportedAt: "",
        peers: ["landing-shared"],
      },
      {
        id: "entry-legacy",
        role: "entry",
        revision: "3",
        appliedRevision: "3",
        runtimeReady: true,
        relayPoolCapable: false,
        publicIpv4: "198.51.100.3",
        reportedAt: "",
        peers: ["landing-shared"],
      },
      {
        id: "entry-offline",
        role: "entry",
        revision: "4",
        appliedRevision: "3",
        runtimeReady: false,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.4",
        reportedAt: "",
        peers: ["landing-shared"],
      },
      {
        id: "entry-unauth",
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.5",
        reportedAt: "",
        peers: ["landing-shared"],
      },
      {
        id: "landing-shared",
        certificateId: makeCert("a"),
        role: "landing",
        revision: "6",
        appliedRevision: "6",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "203.0.113.10",
        publicIpv6: "2001:db8::10",
        egressIp: "203.0.113.10",
        reportedAt: "",
        peers: [],
      },
      {
        id: "landing-only-a",
        certificateId: makeCert("b"),
        role: "landing",
        revision: "6",
        appliedRevision: "6",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "203.0.113.11",
        egressIp: "203.0.113.11",
        reportedAt: "",
        peers: [],
      },
      {
        id: "landing-v4",
        certificateId: makeCert("c"),
        role: "landing",
        revision: "6",
        appliedRevision: "6",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "203.0.113.12",
        egressIp: "203.0.113.12",
        reportedAt: "",
        peers: [],
      },
      {
        id: "relay-1",
        certificateId: makeCert("d"),
        role: "landing",
        revision: "6",
        appliedRevision: "6",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.41",
        publicIpv6: "2001:db8::41",
        egressIp: "198.51.100.41",
        reportedAt: "",
        peers: [],
      },
      {
        id: "relay-v6",
        certificateId: makeCert("e"),
        role: "landing",
        revision: "6",
        appliedRevision: "6",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv6: "2001:db8::61",
        reportedAt: "",
        peers: [],
      },
    ],
    relayPools: [
      {
        id: "pool-shared",
        name: "Shared HK Pool",
        revision: "2",
        strategy: { expected: 1, maxRttMs: 500, tolerance: 0 },
        members: [
          {
            nodeId: "relay-1",
            certificateId: makeCert("d"),
            ingressIpv4: "198.51.100.41",
            ingressIpv6: "2001:db8::41",
            egressIpv4: "198.51.100.41",
            egressIpv6: "2001:db8::41",
            drained: false,
            nodeSuspended: false,
            runtimeReady: true,
          },
        ],
        routeIds: [],
      },
      {
        id: "pool-v6",
        name: "IPv6 Only Pool",
        revision: "1",
        strategy: { expected: 1, maxRttMs: 500, tolerance: 0 },
        members: [
          {
            nodeId: "relay-v6",
            certificateId: makeCert("e"),
            ingressIpv6: "2001:db8::61",
            egressIpv6: "2001:db8::61",
            drained: false,
            nodeSuspended: false,
            runtimeReady: true,
          },
        ],
        routeIds: [],
      },
    ],
    routes: [],
  };
  return { ...inv, ...overrides };
}

function namesOf(inv: Inventory): Map<string, string> {
  return new Map(inv.nodes.map((n) => [n.id, n.name]));
}

describe("route-canvas-model validation and save reconciliation", () => {
  it("generates randomized pool IDs and validates authorization, direct peer intersection, no silent downgrade, and pooled preflight", () => {
    const inv = baseInventory();
    const names = namesOf(inv);
    const poolId = suggestDraftPoolId(inv.relayPools ?? []);
    expect(poolId).toMatch(/^pool-[a-f0-9]{8}$/);
    expect(poolId).not.toBe("relay-pool-1");

    const draft = createInitialCanvasDraft(inv);
    expect(draft.accountId).toBe("acct-1");

    // Account entryIds authorization blocks entry-unauth
    const entryCards = evaluateEntryCandidates(inv, names, draft, Date.now());
    const unauth = entryCards.find((c) => c.id === "entry-unauth");
    expect(unauth?.eligible).toBe(false);
    expect(unauth?.reasons.join(" ")).toContain("未授权此入口");

    // Runtime-only !runtimeReady entry remains eligible with non-blocking notice
    const offline = entryCards.find((c) => c.id === "entry-offline");
    expect(offline?.eligible).toBe(true);
    expect(offline?.notes.join(" ")).toContain("配置可选");

    // Direct mode with entry-a + entry-b intersects peers -> landing-only-a ineligible
    const directDraft: RouteCanvasDraft = {
      ...draft,
      started: true,
      rows: [createPlannedRouteRow("entry-a", "rt-a"), createPlannedRouteRow("entry-b", "rt-b")],
      egressId: "landing-only-a",
    };
    const landingCards = evaluateLandingCandidates(inv, names, directDraft, Date.now());
    expect(landingCards.find((c) => c.id === "landing-shared")?.eligible).toBe(true);
    const onlyA = landingCards.find((c) => c.id === "landing-only-a");
    expect(onlyA?.eligible).toBe(false);
    expect(onlyA?.reasons.join(" ")).toContain("Entry B");
    expect(validateRouteCanvasDraft(inv, names, directDraft, Date.now()).valid).toBe(false);

    // Incomplete relay mode NEVER silently downgrades to direct
    const incompleteRelay: RouteCanvasDraft = {
      ...directDraft,
      relayMode: "existing-pool",
      existingPoolId: "",
      egressId: "landing-shared",
    };
    const incompleteCheck = validateRouteCanvasDraft(inv, names, incompleteRelay, Date.now());
    expect(incompleteCheck.valid).toBe(false);
    expect(incompleteCheck.blockingErrors.join(" ")).toContain("改为双跳代理");

    // Definite pooled address-family mismatch (IPv6-only pool -> IPv4-only landing) is blocked
    const familyMismatch: RouteCanvasDraft = {
      ...directDraft,
      relayMode: "existing-pool",
      existingPoolId: "pool-v6",
      egressId: "landing-v4",
    };
    const mismatchCheck = validateRouteCanvasDraft(inv, names, familyMismatch, Date.now());
    expect(mismatchCheck.valid).toBe(false);
    expect(mismatchCheck.blockingErrors.join(" ")).toContain("缺少 IPv4 出站地址");

    // Non-relayPoolCapable entry is blocked when relayed
    const legacyRelayed: RouteCanvasDraft = {
      ...draft,
      started: true,
      rows: [createPlannedRouteRow("entry-legacy", "rt-legacy")],
      relayMode: "existing-pool",
      existingPoolId: "pool-shared",
      egressId: "landing-shared",
    };
    expect(validateRouteCanvasDraft(inv, names, legacyRelayed, Date.now()).valid).toBe(false);
  });

  it("chains AccountChangeResult.desiredRevision sequentially, stops on partial failure, and retries only pending rows", async () => {
    const serverInv = baseInventory();
    const draft: RouteCanvasDraft = {
      ...createInitialCanvasDraft(serverInv),
      started: true,
      rows: [
        createPlannedRouteRow("entry-a", "rt-1"),
        createPlannedRouteRow("entry-b", "rt-2"),
        createPlannedRouteRow("entry-offline", "rt-3"),
      ],
      egressId: "landing-shared",
    };
    const calls: Array<{ op: string; body: Record<string, unknown> }> = [];
    let failSecond = true;

    const executeOp = async <T,>(op: string, body: unknown): Promise<T> => {
      const payload = body as Record<string, unknown>;
      calls.push({ op, body: payload });
      if (op === "routes") {
        if (payload.id === "rt-2" && failSecond) {
          failSecond = false;
          throw new Error("transient failure on rt-2");
        }
        const acc = serverInv.accounts[0].account;
        expect(payload.expectedRevision).toBe(acc.desiredRevision);
        const nextRev = (BigInt(acc.desiredRevision) + 1n).toString();
        acc.desiredRevision = nextRev;
        serverInv.routes.push({
          id: String(payload.id),
          accountId: acc.id,
          entryId: String(payload.entryId),
          egressId: String(payload.egressId),
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "reconciling",
        });
        return { accountId: acc.id, desiredRevision: nextRev, appliedRevision: "10", state: "reconciling" } as T;
      }
      throw new Error(`unexpected op ${op}`);
    };
    const reloadInventory = async () => structuredClone(serverInv);

    let currentDraft = draft;
    let currentSession = createIdleSaveSession();
    const first = await executeRouteCanvasSave({
      draft: currentDraft,
      session: currentSession,
      inventory: structuredClone(serverInv),
      names: namesOf(serverInv),
      executeOp,
      reloadInventory,
      onUpdate: (d, s) => {
        currentDraft = d;
        currentSession = s;
      },
    });

    // Stopped immediately after rt-2 failed (rt-3 was NOT called)
    expect(calls.map((c) => c.body.id)).toEqual(["rt-1", "rt-2"]);
    expect(first.session.phase).toBe("partial");
    expect(first.draft.rows.map((r) => r.status)).toEqual(["saved", "failed", "pending"]);

    // Retry sends ONLY rt-2 (R11) and rt-3 (R12) with same stable routeIds — never duplicates rt-1
    calls.length = 0;
    const second = await executeRouteCanvasSave({
      draft: currentDraft,
      session: currentSession,
      inventory: structuredClone(serverInv),
      names: namesOf(serverInv),
      executeOp,
      reloadInventory,
      onUpdate: (d, s) => {
        currentDraft = d;
        currentSession = s;
      },
    });

    expect(calls.map((c) => [c.body.id, c.body.expectedRevision])).toEqual([
      ["rt-2", "11"],
      ["rt-3", "12"],
    ]);
    expect(second.session.phase).toBe("done");
    expect(serverInv.routes.map((r) => r.id)).toEqual(["rt-1", "rt-2", "rt-3"]);
  });

  it("recovers cleanly when pool creation response and initial reconcile both fail, recognizing own pool by normalized fields on next retry", async () => {
    const serverInv = baseInventory();
    const newPool = createInitialDraftPool(serverInv.relayPools ?? []);
    newPool.name = "Fresh Pool";
    newPool.tolerance = 0.15;
    newPool.members = [
      {
        nodeId: "relay-1",
        certificateId: makeCert("d"),
        ingressIpv4: "198.51.100.41",
        ingressIpv6: "2001:db8::41",
        egressIpv4: "198.51.100.41",
        egressIpv6: "2001:db8::41",
        drained: false,
      },
    ];
    const draft: RouteCanvasDraft = {
      ...createInitialCanvasDraft(serverInv),
      started: true,
      relayMode: "new-pool",
      newPool,
      rows: [createPlannedRouteRow("entry-a", "rt-pool-1")],
      egressId: "landing-shared",
    };

    let poolCreateCalls = 0;
    let routeCalls = 0;
    let failPostPoolReconcile = false;

    const executeOp = async <T,>(op: string, body: unknown): Promise<T> => {
      const payload = body as Record<string, unknown>;
      if (op === "relay-pools") {
        poolCreateCalls++;
        failPostPoolReconcile = true;
        // Control plane actually persisted the pool, then network dropped before response arrived
        const created: RelayPoolView = {
          id: newPool.id,
          name: newPool.name,
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500, tolerance: 0.15 },
          members: [{ ...newPool.members[0], drained: false, nodeSuspended: false, runtimeReady: true }],
          routeIds: [],
        };
        serverInv.relayPools = [...(serverInv.relayPools ?? []), created];
        throw new Error("network timeout after pool write");
      }
      if (op === "routes") {
        routeCalls++;
        expect(payload.relayPoolId).toBe(newPool.id);
        serverInv.accounts[0].account.desiredRevision = "11";
        serverInv.routes.push({
          id: "rt-pool-1",
          accountId: "acct-1",
          entryId: "entry-a",
          egressId: "landing-shared",
          relayPoolId: newPool.id,
          port: 24001,
          enabled: true,
          hideNative: false,
          state: "reconciling",
        });
        return { accountId: "acct-1", desiredRevision: "11", state: "reconciling" } as T;
      }
      throw new Error(`unexpected ${op}`);
    };

    const reloadInventory = async () => {
      if (failPostPoolReconcile) {
        failPostPoolReconcile = false;
        throw new Error("reconcile network error");
      }
      return structuredClone(serverInv);
    };

    let curDraft = draft;
    let curSession = createIdleSaveSession();
    const first = await executeRouteCanvasSave({
      draft: curDraft,
      session: curSession,
      inventory: structuredClone(serverInv),
      names: namesOf(serverInv),
      executeOp,
      reloadInventory,
      onUpdate: (d, s) => {
        curDraft = d;
        curSession = s;
      },
    });
    expect(first.session.phase).toBe("partial");
    expect(first.session.needsReconcile).toBe(true);
    expect(poolCreateCalls).toBe(1);
    expect(routeCalls).toBe(0);

    // Retry MUST re-read business FIRST, recognize our own pool (no false conflict, no duplicate relay-pools POST), then create route
    const second = await executeRouteCanvasSave({
      draft: curDraft,
      session: curSession,
      inventory: baseInventory(), // even with stale UI snapshot!
      names: namesOf(serverInv),
      executeOp,
      reloadInventory,
      onUpdate: (d, s) => {
        curDraft = d;
        curSession = s;
      },
    });
    expect(second.session.phase).toBe("done");
    expect(poolCreateCalls).toBe(1);
    expect(routeCalls).toBe(1);
    expect(second.draft.newPool.status).toBe("created");
  });

  it("flags concurrent different-content pool or route as conflict without overwriting, and never fabricates desiredRevision + 1", async () => {
    const serverInv = baseInventory();
    const draftPool = createInitialDraftPool(serverInv.relayPools ?? []);
    draftPool.name = "My Pool";
    draftPool.tolerance = 0.05;
    draftPool.members = [
      {
        nodeId: "relay-1",
        certificateId: makeCert("d"),
        ingressIpv4: "198.51.100.41",
        egressIpv4: "198.51.100.41",
        drained: false,
      },
    ];
    const poolConflictDraft: RouteCanvasDraft = {
      ...createInitialCanvasDraft(serverInv),
      started: true,
      relayMode: "new-pool",
      newPool: draftPool,
      rows: [createPlannedRouteRow("entry-a", "rt-c1")],
      egressId: "landing-shared",
    };

    // Another operator created a pool with the same ID but different tolerance (0.3 vs 0.05)
    serverInv.relayPools?.push({
      id: draftPool.id,
      name: "My Pool",
      revision: "1",
      strategy: { expected: 1, maxRttMs: 500, tolerance: 0.3 },
      members: [{ ...draftPool.members[0], drained: false, nodeSuspended: false, runtimeReady: true }],
      routeIds: [],
    });

    const poolRes = await executeRouteCanvasSave({
      draft: poolConflictDraft,
      session: createIdleSaveSession(),
      inventory: baseInventory(), // UI did not know yet
      names: namesOf(serverInv),
      executeOp: async () => {
        throw new Error("already exists");
      },
      reloadInventory: async () => structuredClone(serverInv),
      onUpdate: () => {},
    });
    expect(poolRes.draft.newPool.status).toBe("conflict");
    expect(poolRes.session.phase).toBe("partial");

    // Missing desiredRevision MUST NOT fabricate +1; must stop and reconcile
    const inv2 = baseInventory();
    const twoRowDraft: RouteCanvasDraft = {
      ...createInitialCanvasDraft(inv2),
      started: true,
      rows: [createPlannedRouteRow("entry-a", "rt-m1"), createPlannedRouteRow("entry-b", "rt-m2")],
      egressId: "landing-shared",
    };
    const sentIds: string[] = [];
    const missingRevRes = await executeRouteCanvasSave({
      draft: twoRowDraft,
      session: createIdleSaveSession(),
      inventory: structuredClone(inv2),
      names: namesOf(inv2),
      executeOp: async <T,>(_op: string, body: unknown): Promise<T> => {
        const p = body as Record<string, unknown>;
        sentIds.push(String(p.id));
        // Server saved rt-m1 with DIFFERENT udp flag (simulating concurrent modification) and omitted desiredRevision
        inv2.accounts[0].account.desiredRevision = "11";
        inv2.routes.push({
          id: "rt-m1",
          accountId: "acct-1",
          entryId: "entry-a",
          egressId: "landing-shared",
          port: 24000,
          enabled: true,
          udp: true, // draft wanted udp: false!
          hideNative: false,
          state: "verified",
        } satisfies Route);
        return { accountId: "acct-1", desiredRevision: "" } as unknown as T;
      },
      reloadInventory: async () => structuredClone(inv2),
      onUpdate: () => {},
    });
    expect(sentIds).toEqual(["rt-m1"]); // MUST NOT have continued to rt-m2 with fabricated R11
    expect(missingRevRes.draft.rows[0].status).toBe("reconciled-conflict");
    expect(missingRevRes.session.phase).toBe("partial");
  });

  it("re-validates live pool/authorization/landing before partial retry and blocks when pool is emptied or drained", async () => {
    const serverInv = baseInventory();
    const draft: RouteCanvasDraft = {
      ...createInitialCanvasDraft(serverInv),
      started: true,
      relayMode: "existing-pool",
      existingPoolId: "pool-shared",
      rows: [
        { ...createPlannedRouteRow("entry-a", "rt-ok"), status: "saved" },
        { ...createPlannedRouteRow("entry-b", "rt-pending"), status: "failed", error: "transient" },
      ],
      egressId: "landing-shared",
    };

    // Even if already-saved entry-a were removed from entryIds, only pending entry-b is validated;
    // when pool-shared is emptied before retry, validation MUST block retry (never silently submit blocked route)
    const emptiedInv = baseInventory();
    emptiedInv.relayPools = emptiedInv.relayPools?.map((p) =>
      p.id === "pool-shared" ? { ...p, members: [] } : p,
    );
    const valEmptied = validateRouteCanvasDraft(emptiedInv, namesOf(emptiedInv), draft, Date.now());
    expect(valEmptied.valid).toBe(false);
    expect(valEmptied.blockingErrors.join(" ")).toContain("暂无候选成员");

    // All members drained or replaced with same node as landing -> also blocked
    const sameNodeInv = baseInventory();
    sameNodeInv.relayPools = sameNodeInv.relayPools?.map((p) =>
      p.id === "pool-shared"
        ? {
            ...p,
            members: [
              {
                ...p.members[0],
                nodeId: "landing-shared",
              },
            ],
          }
        : p,
    );
    const valSameNode = validateRouteCanvasDraft(sameNodeInv, namesOf(sameNodeInv), draft, Date.now());
    expect(valSameNode.valid).toBe(false);
    expect(valSameNode.blockingErrors.join(" ")).toContain("与所选固定出口同身份");

    // executeRouteCanvasSave also enforces live validation and issues 0 writes
    const executeOp = vi.fn();
    const blockedRun = await executeRouteCanvasSave({
      draft,
      session: { phase: "partial", summaryMessage: "retry" },
      inventory: emptiedInv,
      names: namesOf(emptiedInv),
      executeOp,
      reloadInventory: async () => emptiedInv,
      onUpdate: () => {},
    });
    expect(executeOp).not.toHaveBeenCalled();
    expect(blockedRun.session.phase).toBe("partial");
  });

  it("re-reads business before retry and blocks when pool was healthy during first reconcile but emptied before clicking retry (with unchanged account revision)", async () => {
    const serverInv = baseInventory();
    const draft: RouteCanvasDraft = {
      ...createInitialCanvasDraft(serverInv),
      started: true,
      relayMode: "existing-pool",
      existingPoolId: "pool-shared",
      rows: [createPlannedRouteRow("entry-a", "rt-fresh-1"), createPlannedRouteRow("entry-b", "rt-fresh-2")],
      egressId: "landing-shared",
    };

    const writeCalls: string[] = [];
    let failSecondOnce = true;
    const executeOp = async <T,>(op: string, body: unknown): Promise<T> => {
      const p = body as Record<string, unknown>;
      writeCalls.push(`${op}:${String(p.id)}`);
      if (op === "routes") {
        if (p.id === "rt-fresh-2" && failSecondOnce) {
          failSecondOnce = false;
          throw new Error("transient failure on rt-fresh-2");
        }
        const acc = serverInv.accounts[0].account;
        const nextRev = (BigInt(acc.desiredRevision) + 1n).toString();
        acc.desiredRevision = nextRev;
        serverInv.routes.push({
          id: String(p.id),
          accountId: acc.id,
          entryId: String(p.entryId),
          egressId: String(p.egressId),
          relayPoolId: "pool-shared",
          port: 24001,
          enabled: true,
          hideNative: false,
          state: "reconciling",
        });
        return { accountId: acc.id, desiredRevision: nextRev, state: "reconciling" } as T;
      }
      throw new Error(`unexpected op ${op}`);
    };

    let uiSnapshot = structuredClone(serverInv);
    const reloadInventory = async () => {
      uiSnapshot = structuredClone(serverInv);
      return uiSnapshot;
    };

    // 1. First run: rt-fresh-1 succeeds (R10->R11), rt-fresh-2 fails, reconcile succeeds while pool-shared is STILL healthy!
    let curDraft = draft;
    let curSession = createIdleSaveSession();
    const first = await executeRouteCanvasSave({
      draft: curDraft,
      session: curSession,
      inventory: uiSnapshot,
      names: namesOf(serverInv),
      executeOp,
      reloadInventory,
      onUpdate: (d, s) => {
        curDraft = d;
        curSession = s;
      },
    });
    expect(first.session.phase).toBe("partial");
    expect(first.session.needsReconcile).toBe(false);
    expect(uiSnapshot.relayPools?.find((p) => p.id === "pool-shared")?.members.length).toBe(1);
    expect(writeCalls).toEqual(["routes:rt-fresh-1", "routes:rt-fresh-2"]);

    // 2. BEFORE operator clicks retry, another operator empties pool-shared on the control plane WITHOUT changing account revision (still R11!)
    serverInv.relayPools = serverInv.relayPools?.map((p) =>
      p.id === "pool-shared" ? { ...p, members: [] } : p,
    );
    expect(serverInv.accounts[0].account.desiredRevision).toBe("11");

    // 3. Operator clicks retry while UI still holds the stale uiSnapshot where pool-shared had 1 member:
    //    Step 0 MUST fetch fresh business FIRST, detect pool-shared is now empty, and issue ZERO route writes!
    writeCalls.length = 0;
    const retry = await executeRouteCanvasSave({
      draft: curDraft,
      session: curSession,
      inventory: uiSnapshot, // stale snapshot where pool still had 1 member!
      names: namesOf(serverInv),
      executeOp,
      reloadInventory,
      onUpdate: (d, s) => {
        curDraft = d;
        curSession = s;
      },
    });
    expect(writeCalls).toEqual([]);
    expect(retry.session.phase).toBe("partial");
    expect(retry.session.summaryMessage).toContain("暂无候选成员");
    expect(serverInv.routes.map((r) => r.id)).toEqual(["rt-fresh-1"]);

    // 4. Also verify pre-write business read failure aborts with 0 writes
    const failReadCalls = vi.fn();
    const readFailed = await executeRouteCanvasSave({
      draft: curDraft,
      session: curSession,
      inventory: uiSnapshot,
      names: namesOf(serverInv),
      executeOp: failReadCalls,
      reloadInventory: async () => {
        throw new Error("business read unreachable");
      },
      onUpdate: () => {},
    });
    expect(failReadCalls).not.toHaveBeenCalled();
    expect(readFailed.session.phase).toBe("partial");
    expect(readFailed.session.reconcileError).toContain("business read unreachable");
  });
});

describe("RouteCanvas UI & Sheet interactions", () => {
  it("starts blank with only 批量转发 · 双跳或三跳, keeps Esc during drag from closing Sheet, preserves touch scroll on card body, and shows reuse only after done", async () => {
    const inv = baseInventory();
    const names = namesOf(inv);
    const writes: unknown[] = [];

    function Harness() {
      const [open, setOpen] = useState(true);
      const [locked, setLocked] = useState(false);
      const [liveInv, setLiveInv] = useState<Inventory>(structuredClone(inv));
      const [mode, setMode] = useState<"canvas" | "classic">("canvas");

      return (
        <div>
          <span data-testid="sheet-state">{open ? "open" : "closed"}</span>
          <span data-testid="mode-state">{mode}</span>
          {open ? (
            <Sheet
              open
              onOpenChange={(next) => {
                if (!next && !locked) setOpen(false);
              }}
            >
              <SheetContent>
                <SheetHeader>
                  <SheetTitle>新建线路画布</SheetTitle>
                </SheetHeader>
                {mode === "canvas" ? (
                  <RouteCanvas
                    inventory={liveInv}
                    names={names}
                    now={Date.now()}
                    busy={false}
                    onLockChange={setLocked}
                    executeBatch={async (runner) => {
                      await runner({
                        executeOp: async <T,>(op: string, body: unknown): Promise<T> => {
                          writes.push({ op, body });
                          const p = body as Record<string, unknown>;
                          const nextRev = (BigInt(liveInv.accounts[0].account.desiredRevision) + 1n).toString();
                          liveInv.accounts[0].account.desiredRevision = nextRev;
                          liveInv.routes.push({
                            id: String(p.id),
                            accountId: String(p.accountId),
                            entryId: String(p.entryId),
                            egressId: String(p.egressId),
                            port: 24000,
                            enabled: true,
                            hideNative: false,
                            state: "reconciling",
                          });
                          return {
                            accountId: "acct-1",
                            desiredRevision: nextRev,
                            appliedRevision: "10",
                            state: "reconciling",
                            pendingEntries: [String(p.entryId)],
                          } as AccountChangeResult as T;
                        },
                        reloadInventory: async () => {
                          const snap = structuredClone(liveInv);
                          setLiveInv(snap);
                          return snap;
                        },
                      });
                    }}
                    onRefreshInventory={async () => liveInv}
                    onClose={() => setOpen(false)}
                    onSwitchToClassicForm={() => setMode("classic")}
                  />
                ) : (
                  <div data-testid="classic-mode">classic</div>
                )}
              </SheetContent>
            </Sheet>
          ) : null}
        </div>
      );
    }

    const div = document.createElement("div");
    document.body.append(div);
    const root = createRoot(div);

    try {
      await act(async () => {
        root.render(<Harness />);
      });

      // Blank canvas starts with ONLY 批量转发 · 双跳或三跳 and zero writes
      expect(document.body.querySelector('[data-canvas-empty="true"]')).not.toBeNull();
      expect(writes).toHaveLength(0);
      expect(document.body.textContent).not.toContain("复用此入口组新建另一条走法");

      const startBtn = [...document.body.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("批量转发 · 双跳或三跳"),
      ) as HTMLButtonElement;
      await act(async () => startBtn.click());

      // Touch pointerdown on candidate card body MUST NOT preventDefault (keeps vertical mobile scrolling intact)
      const entryCard = document.body.querySelector('[data-candidate-id="entry-a"]') as HTMLElement;
      expect(entryCard).not.toBeNull();
      const touchDown = new Event("pointerdown", { bubbles: true, cancelable: true }) as PointerEvent;
      Object.defineProperties(touchDown, {
        button: { value: 0 },
        pointerId: { value: 11 },
        pointerType: { value: "touch" },
        clientX: { value: 10 },
        clientY: { value: 10 },
      });
      await act(async () => {
        entryCard.dispatchEvent(touchDown);
      });
      expect(touchDown.defaultPrevented).toBe(false);

      // Mouse drag + Escape cancels ONLY drag and MUST keep the outer Sheet open
      const mouseDown = new Event("pointerdown", { bubbles: true, cancelable: true }) as PointerEvent;
      Object.defineProperties(mouseDown, {
        button: { value: 0 },
        pointerId: { value: 12 },
        pointerType: { value: "mouse" },
        clientX: { value: 20 },
        clientY: { value: 20 },
      });
      await act(async () => {
        entryCard.dispatchEvent(mouseDown);
      });
      expect(mouseDown.defaultPrevented).toBe(true);

      const moveEv = new Event("pointermove", { bubbles: true }) as PointerEvent;
      Object.defineProperties(moveEv, {
        pointerId: { value: 12 },
        clientX: { value: 80 },
        clientY: { value: 80 },
      });
      await act(async () => {
        window.dispatchEvent(moveEv);
      });
      expect(document.body.querySelector(".gl-rc-drag-ghost")).not.toBeNull();

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      // Drag canceled, outer Sheet STILL OPEN!
      expect(document.body.querySelector(".gl-rc-drag-ghost")).toBeNull();
      expect(div.querySelector('[data-testid="sheet-state"]')?.textContent).toBe("open");

      // Click "加入入口组" + switch to step 3 + select fixed landing -> still no reuse button before save
      const addEntryBtn = document.body.querySelector('button[aria-label="加入入口组 Entry A"]') as HTMLButtonElement;
      await act(async () => addEntryBtn.click());
      expect(document.body.textContent).not.toContain("复用此入口组新建另一条走法");

      const step3Tab = [...document.body.querySelectorAll('button[role="tab"]')].find((b) =>
        b.textContent?.includes("固定出口"),
      ) as HTMLButtonElement;
      await act(async () => step3Tab.click());

      const pickLandingBtn = document.body.querySelector('button[aria-label="选为出口 Landing Shared"]') as HTMLButtonElement;
      await act(async () => pickLandingBtn.click());
      expect(writes).toHaveLength(0);

      // Confirm save -> writes 1 route, THEN displays "复用此入口组新建另一条走法"
      const confirmBtn = [...document.body.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("确认保存（新增 1 条线路）"),
      ) as HTMLButtonElement;
      expect(confirmBtn.disabled).toBe(false);
      await act(async () => confirmBtn.click());
      expect(writes).toHaveLength(1);

      const reuseBtn = [...document.body.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("复用此入口组新建另一条走法"),
      ) as HTMLButtonElement;
      expect(reuseBtn).toBeDefined();

      // Clicking reuse keeps Entry A and resets landing for a second path
      await act(async () => reuseBtn.click());
      expect(document.body.textContent).toContain("Entry A");
      expect(document.body.textContent).not.toContain("复用此入口组新建另一条走法");

      // Classic form switch guards non-empty canvas draft before discarding
      const classicBtn = [...document.body.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("切换到单条转发表单"),
      ) as HTMLButtonElement;
      await act(async () => classicBtn.click());
      expect(div.querySelector('[data-testid="mode-state"]')?.textContent).toBe("canvas");
      expect(document.body.textContent).toContain("切换将放弃当前画布草稿");

      const keepEditingBtn = [...document.body.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("继续编辑画布"),
      ) as HTMLButtonElement;
      await act(async () => keepEditingBtn.click());
      expect(document.body.textContent).not.toContain("切换将放弃当前画布草稿");

      await act(async () => classicBtn.click());
      const discardAndSwitchBtn = [...document.body.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("放弃草稿并切换"),
      ) as HTMLButtonElement;
      await act(async () => discardAndSwitchBtn.click());
      expect(div.querySelector('[data-testid="mode-state"]')?.textContent).toBe("classic");
    } finally {
      await act(async () => root.unmount());
      div.remove();
    }
  });

  it("handles mid-draft cancel with zero writes and partial-save close preserving already-saved routes without rollback claims", async () => {
    const serverInv = baseInventory();
    const names = namesOf(serverInv);
    const writes: string[] = [];

    function PartialHarness({ failSecond }: { failSecond: boolean }) {
      const [open, setOpen] = useState(true);
      const [locked, setLocked] = useState(false);
      const [liveInv, setLiveInv] = useState<Inventory>(structuredClone(serverInv));
      let routeCount = 0;

      return (
        <div>
          <span data-testid="sheet-open">{open ? "open" : "closed"}</span>
          <span data-testid="saved-routes">{liveInv.routes.map((r) => r.entryId).join(",")}</span>
          {open ? (
            <Sheet
              open
              onOpenChange={(next) => {
                if (!next && !locked) setOpen(false);
              }}
            >
              <SheetContent>
                <SheetHeader>
                  <SheetTitle>新建线路画布</SheetTitle>
                </SheetHeader>
                <RouteCanvas
                  inventory={liveInv}
                  names={names}
                  now={Date.now()}
                  busy={false}
                  onLockChange={setLocked}
                  executeBatch={async (runner) => {
                    await runner({
                      executeOp: async <T,>(_op: string, body: unknown): Promise<T> => {
                        routeCount += 1;
                        const p = body as Record<string, unknown>;
                        writes.push(String(p.entryId));
                        if (failSecond && routeCount === 2) {
                          throw new Error("second route failed");
                        }
                        const nextRev = (BigInt(serverInv.accounts[0].account.desiredRevision) + 1n).toString();
                        serverInv.accounts[0].account.desiredRevision = nextRev;
                        serverInv.routes.push({
                          id: String(p.id),
                          accountId: String(p.accountId),
                          entryId: String(p.entryId),
                          egressId: String(p.egressId),
                          port: 24000,
                          enabled: true,
                          hideNative: false,
                          state: "reconciling",
                        });
                        return {
                          accountId: "acct-1",
                          desiredRevision: nextRev,
                          appliedRevision: "10",
                          state: "reconciling",
                          pendingEntries: [String(p.entryId)],
                        } as AccountChangeResult as T;
                      },
                      reloadInventory: async () => {
                        const snap = structuredClone(serverInv);
                        setLiveInv(snap);
                        return snap;
                      },
                    });
                  }}
                  onRefreshInventory={async () => liveInv}
                  onClose={() => setOpen(false)}
                />
              </SheetContent>
            </Sheet>
          ) : null}
        </div>
      );
    }

    // 1. Mid-draft cancel closes Sheet with 0 writes
    const div1 = document.createElement("div");
    document.body.append(div1);
    const root1 = createRoot(div1);
    try {
      await act(async () => root1.render(<PartialHarness failSecond={false} />));
      const startBtn = [...document.body.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("批量转发 · 双跳或三跳"),
      ) as HTMLButtonElement;
      await act(async () => startBtn.click());
      const addA = document.body.querySelector('button[aria-label="加入入口组 Entry A"]') as HTMLButtonElement;
      await act(async () => addA.click());
      const cancelBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "取消") as HTMLButtonElement;
      await act(async () => cancelBtn.click());
      expect(div1.querySelector('[data-testid="sheet-open"]')?.textContent).toBe("closed");
      expect(writes).toHaveLength(0);
    } finally {
      await act(async () => root1.unmount());
      div1.remove();
    }

    // 2. Partial-save close discards pending draft while keeping already-saved entry-a in inventory
    const div2 = document.createElement("div");
    document.body.append(div2);
    const root2 = createRoot(div2);
    try {
      await act(async () => root2.render(<PartialHarness failSecond={true} />));
      const startBtn = [...document.body.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("批量转发 · 双跳或三跳"),
      ) as HTMLButtonElement;
      await act(async () => startBtn.click());
      await act(async () => (document.body.querySelector('button[aria-label="加入入口组 Entry A"]') as HTMLButtonElement).click());
      await act(async () => (document.body.querySelector('button[aria-label="加入入口组 Entry B"]') as HTMLButtonElement).click());
      const step3Tab = [...document.body.querySelectorAll('button[role="tab"]')].find((b) =>
        b.textContent?.includes("固定出口"),
      ) as HTMLButtonElement;
      await act(async () => step3Tab.click());
      await act(async () => (document.body.querySelector('button[aria-label="选为出口 Landing Shared"]') as HTMLButtonElement).click());
      const confirmBtn = [...document.body.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("确认保存（新增 2 条线路）"),
      ) as HTMLButtonElement;
      await act(async () => confirmBtn.click());

      // Partial state hides reuse button and explains already-saved items remain on control plane
      expect(document.body.textContent).not.toContain("复用此入口组新建另一条走法");
      const closePartialBtn = [...document.body.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("关闭（保留已保存项，放弃待保存草稿）"),
      ) as HTMLButtonElement;
      expect(closePartialBtn).toBeDefined();
      await act(async () => closePartialBtn.click());
      expect(div2.querySelector('[data-testid="sheet-open"]')?.textContent).toBe("closed");
      expect(div2.querySelector('[data-testid="saved-routes"]')?.textContent).toBe("entry-a");
    } finally {
      await act(async () => root2.unmount());
      div2.remove();
    }
  });

  it("allows recovering from a confirmed post-POST new-pool ID collision by changing ID or reusing the existing pool without overwriting it", async () => {
    const runRecovery = async (strategy: "rename-id" | "reuse-existing") => {
      const serverInv = baseInventory();
      const names = namesOf(serverInv);
      const poolWrites: Array<Record<string, unknown>> = [];
      const routeWrites: Array<Record<string, unknown>> = [];
      let collidedPoolId = "";

      function RecoveryHarness() {
        const [liveInv, setLiveInv] = useState<Inventory>(structuredClone(serverInv));
        return (
          <RouteCanvas
            inventory={liveInv}
            names={names}
            now={Date.now()}
            busy={false}
            executeBatch={async (runner) => {
              await runner({
                executeOp: async <T,>(op: string, body: unknown): Promise<T> => {
                  const p = body as Record<string, unknown>;
                  if (op === "relay-pools") {
                    const poolInput = p.pool as { id: string; name: string; strategy: RelayPoolView["strategy"]; members: RelayPoolView["members"] };
                    poolWrites.push(p);
                    // Simulate concurrent operator creating a DIFFERENT pool with the exact same ID right as our first POST lands
                    if (!collidedPoolId) {
                      collidedPoolId = poolInput.id;
                      serverInv.relayPools?.push({
                        id: collidedPoolId,
                        name: "External Concurrent Pool",
                        revision: "1",
                        strategy: { expected: 1, maxRttMs: 500, tolerance: 0.45 },
                        members: [
                          {
                            nodeId: "relay-1",
                            certificateId: makeCert("d"),
                            ingressIpv4: "198.51.100.41",
                            ingressIpv6: "2001:db8::41",
                            egressIpv4: "198.51.100.41",
                            egressIpv6: "2001:db8::41",
                            drained: false,
                            nodeSuspended: false,
                            runtimeReady: true,
                          },
                        ],
                        routeIds: [],
                      });
                      throw new Error("relay pool already exists");
                    }
                    // Second attempt with fresh ID must NOT target the collided ID
                    expect(poolInput.id).not.toBe(collidedPoolId);
                    serverInv.relayPools?.push({
                      id: poolInput.id,
                      name: poolInput.name,
                      revision: "1",
                      strategy: poolInput.strategy,
                      members: poolInput.members.map((m) => ({ ...m, drained: false, nodeSuspended: false, runtimeReady: true })),
                      routeIds: [],
                    });
                    return { poolId: poolInput.id, revision: "1" } as T;
                  }
                  if (op === "routes") {
                    routeWrites.push(p);
                    const nextRev = (BigInt(serverInv.accounts[0].account.desiredRevision) + 1n).toString();
                    serverInv.accounts[0].account.desiredRevision = nextRev;
                    serverInv.routes.push({
                      id: String(p.id),
                      accountId: String(p.accountId),
                      entryId: String(p.entryId),
                      egressId: String(p.egressId),
                      relayPoolId: String(p.relayPoolId),
                      port: 24001,
                      enabled: true,
                      hideNative: false,
                      state: "reconciling",
                    });
                    return {
                      accountId: "acct-1",
                      desiredRevision: nextRev,
                      appliedRevision: "10",
                      state: "reconciling",
                      pendingEntries: [String(p.entryId)],
                    } as AccountChangeResult as T;
                  }
                  throw new Error(`unexpected ${op}`);
                },
                reloadInventory: async () => {
                  const snap = structuredClone(serverInv);
                  setLiveInv(snap);
                  return snap;
                },
              });
            }}
            onRefreshInventory={async () => liveInv}
            onClose={() => {}}
          />
        );
      }

      const div = document.createElement("div");
      document.body.append(div);
      const root = createRoot(div);
      try {
        await act(async () => root.render(<RecoveryHarness />));
        await act(async () =>
          ([...div.querySelectorAll("button")].find((b) => b.textContent?.includes("批量转发 · 双跳或三跳")) as HTMLButtonElement).click(),
        );
        await act(async () => (div.querySelector('button[aria-label="加入入口组 Entry A"]') as HTMLButtonElement).click());
        await act(async () =>
          ([...div.querySelectorAll("button")].find((b) => b.textContent?.includes("添加中转（可选）")) as HTMLButtonElement).click(),
        );
        await act(async () =>
          ([...div.querySelectorAll(".gl-rc-relay-tabs button")].find((b) => b.textContent === "新建中转池") as HTMLButtonElement).click(),
        );
        await act(async () => (div.querySelector('button[aria-label="加入池草稿 Relay 1"]') as HTMLButtonElement).click());
        await act(async () =>
          ([...div.querySelectorAll('button[role="tab"]')].find((b) => b.textContent?.includes("固定出口")) as HTMLButtonElement).click(),
        );
        await act(async () => (div.querySelector('button[aria-label="选为出口 Landing Shared"]') as HTMLButtonElement).click());

        // First save hits POST-attempted external collision and reconciles cleanly
        await act(async () =>
          ([...div.querySelectorAll("button")].find((b) => b.textContent?.includes("确认保存（新增 1 条线路 + 1 个新池）")) as HTMLButtonElement).click(),
        );
        expect(div.querySelector('[data-row-status="conflict"]')).not.toBeNull();
        expect(poolWrites).toHaveLength(1);
        expect(routeWrites).toHaveLength(0);

        // Draft MUST NOT be locked because reconcile confirmed external conflict with zero own writes
        const idInput = div.querySelector('input[aria-label="新中转池 ID"]') as HTMLInputElement;
        expect(idInput.disabled).toBe(false);
        const retryBtn = () =>
          [...div.querySelectorAll("button")].find((b) => b.textContent?.includes("仅重试待保存项")) as HTMLButtonElement;
        expect(retryBtn().disabled).toBe(true);

        if (strategy === "rename-id") {
          // Clicking "换一个新 ID" generates a fresh stable ID and clears conflict state
          const regenBtn = [...div.querySelectorAll("button")].find((b) => b.textContent === "换一个新 ID") as HTMLButtonElement;
          expect(regenBtn).toBeDefined();
          await act(async () => regenBtn.click());
          const freshPoolId = idInput.value;
          expect(freshPoolId).not.toBe(collidedPoolId);
          expect(retryBtn().disabled).toBe(false);

          await act(async () => retryBtn().click());
          expect(div.querySelector('[data-save-phase="done"]')).not.toBeNull();
          expect(poolWrites).toHaveLength(2);
          expect(routeWrites).toHaveLength(1);
          expect(routeWrites[0].entryId).toBe("entry-a");
          expect(routeWrites[0].egressId).toBe("landing-shared");
          expect(routeWrites[0].relayPoolId).toBe(freshPoolId);
        } else {
          // Switching to reuse existing pool clears the new-pool conflict gate and skips relay-pools POST
          const reusePoolBtn = [...div.querySelectorAll("button")].find((b) => b.textContent === "改选复用已有池") as HTMLButtonElement;
          expect(reusePoolBtn).toBeDefined();
          await act(async () => reusePoolBtn.click());
          const pickExternal = div.querySelector('button[aria-label="选用此池 External Concurrent Pool"]') as HTMLButtonElement;
          expect(pickExternal).not.toBeNull();
          await act(async () => pickExternal.click());
          expect(retryBtn().disabled).toBe(false);

          await act(async () => retryBtn().click());
          expect(div.querySelector('[data-save-phase="done"]')).not.toBeNull();
          expect(poolWrites).toHaveLength(1); // NEVER re-posted or overwrote the colliding pool!
          expect(routeWrites).toHaveLength(1);
          expect(routeWrites[0].entryId).toBe("entry-a");
          expect(routeWrites[0].egressId).toBe("landing-shared");
          expect(routeWrites[0].relayPoolId).toBe(collidedPoolId);
        }

        // In BOTH recovery paths, the colliding external pool remains completely unmodified
        const externalPool = serverInv.relayPools?.find((p) => p.id === collidedPoolId);
        expect(externalPool?.name).toBe("External Concurrent Pool");
        expect(externalPool?.strategy.tolerance).toBe(0.45);
      } finally {
        await act(async () => root.unmount());
        div.remove();
      }
    };

    await runRecovery("rename-id");
    await runRecovery("reuse-existing");
  });

  it("opens corridor drafts without writes and clears the original preset when reusing the entry group", async () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv = baseInventory({
      routes: [
        {
          id: "rt-existing-direct",
          accountId: "acct-1",
          entryId: "entry-a",
          egressId: "landing-shared",
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
        {
          id: "rt-existing-relay",
          accountId: "acct-1",
          entryId: "entry-a",
          relayId: "relay-1",
          egressId: "landing-shared",
          pendingRelayPoolId: "pool-shared",
          pendingLegacyCutover: true,
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
      ],
    });
    const names = namesOf(inv);
    const layout = buildCorridorTopologyLayout({ inventory: inv, names, latencies: new Map(), now, latencyFailed: false });
    const directCorridor = layout.corridors.find((c) => c.id === "corridor-direct-landing-shared")!;
    const relayCorridor = layout.corridors.find((c) => c.id === "corridor-relay-relay-1")!;
    const directPreset: RouteCanvasPreset = buildCorridorAddEntryPreset(directCorridor, inv, names);
    const relayPreset: RouteCanvasPreset = buildCorridorAddEntryPreset(relayCorridor, inv, names);

    const executeBatch = vi.fn<ComponentProps<typeof RouteCanvas>["executeBatch"]>(async (run) => {
      await run({
        executeOp: async <T,>() => ({
          accountId: "acct-1",
          desiredRevision: "11",
          appliedRevision: "10",
          state: "reconciling",
          pendingEntries: ["entry-b"],
        }) as AccountChangeResult as T,
        reloadInventory: async () => inv,
      });
    });
    const onClose = vi.fn();
    const div = document.createElement("div");
    document.body.append(div);
    const root = createRoot(div);
    try {
      // 1. Default blank RouteCanvas still renders empty start screen when initialPreset is omitted
      await act(async () => {
        root.render(
          <RouteCanvas
            inventory={inv}
            names={names}
            now={now}
            busy={false}
            executeBatch={executeBatch}
            onRefreshInventory={async () => inv}
            onClose={onClose}
          />,
        );
      });
      expect(div.querySelector('[data-canvas-empty="true"]')).not.toBeNull();
      expect(div.querySelector(".gl-rc-preset-banner")).toBeNull();
      expect(executeBatch).not.toHaveBeenCalled();

      // 2. Direct corridor preset opens started draft with preselected landing & zero writes on open/cancel
      await act(async () => {
        root.render(
          <RouteCanvas
            key="direct-preset"
            inventory={inv}
            names={names}
            now={now}
            busy={false}
            initialPreset={directPreset}
            executeBatch={executeBatch}
            onRefreshInventory={async () => inv}
            onClose={onClose}
          />,
        );
      });
      expect(div.querySelector('[data-canvas-empty="true"]')).toBeNull();
      expect(div.querySelector(".gl-rc-preset-banner")?.textContent).toContain("Landing Shared");
      expect(div.textContent).toContain("Landing Shared");
      expect(executeBatch).not.toHaveBeenCalled();

      const cancelBtn = [...div.querySelectorAll("button")].find((b) => b.textContent?.trim() === "取消") as HTMLButtonElement;
      expect(cancelBtn).toBeDefined();
      await act(async () => cancelBtn.click());
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(executeBatch).not.toHaveBeenCalled();

      const addEntryBtn = div.querySelector('button[aria-label="加入入口组 Entry B"]') as HTMLButtonElement;
      await act(async () => addEntryBtn.click());
      const confirmBtn = [...div.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("确认保存（新增 1 条线路）"),
      ) as HTMLButtonElement;
      expect(confirmBtn.disabled).toBe(false);
      await act(async () => confirmBtn.click());
      const reuseBtn = [...div.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("复用此入口组新建另一条走法"),
      ) as HTMLButtonElement;
      await act(async () => reuseBtn.click());
      expect(div.querySelector(".gl-rc-preset-banner")).toBeNull();
      expect(div.querySelector(".gl-rc-chip-list")?.textContent).toContain("Entry B");
      expect(executeBatch).toHaveBeenCalledTimes(1);
      executeBatch.mockClear();

      // 3. Fixed-relay corridor preset opens pooled draft (never direct) with deterministic pending pool preselected
      expect(resolveInitialCanvasStep(relayPreset)).toBe("entry-group");
      await act(async () => {
        root.render(
          <RouteCanvas
            key="relay-preset"
            inventory={inv}
            names={names}
            now={now}
            busy={false}
            initialPreset={relayPreset}
            executeBatch={executeBatch}
            onRefreshInventory={async () => inv}
            onClose={onClose}
          />,
        );
      });
      expect(div.querySelector('[data-preset-kind="fixed-relay"]')?.textContent).toContain("Shared HK Pool");
      expect(div.textContent).toContain("Shared HK Pool");
      expect(executeBatch).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      div.remove();
    }
  });

  it("disambiguates duplicate-name accounts with identical desiredRevision in canvas account selector and summary", async () => {
    const inv = baseInventory({
      accounts: [
        {
          account: {
            id: "acct-dup-1",
            displayName: "测试账户",
            desiredRevision: "7",
            plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
          },
          entryIds: ["entry-a"],
          usage: [],
          schedule: { nextResetAt: "" },
          traffic: {},
        },
        {
          account: {
            id: "acct-dup-2",
            displayName: "测试账户",
            desiredRevision: "7",
            plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: false },
          },
          entryIds: ["entry-b"],
          usage: [],
          schedule: { nextResetAt: "" },
          traffic: {},
        },
      ],
    });
    const names = namesOf(inv);
    const div = document.createElement("div");
    document.body.append(div);
    const root = createRoot(div);
    try {
      await act(async () => {
        root.render(
          <RouteCanvas
            inventory={inv}
            names={names}
            now={Date.now()}
            busy={false}
            executeBatch={async () => {}}
            onRefreshInventory={async () => inv}
            onClose={() => {}}
          />,
        );
      });
      const select = div.querySelector<HTMLSelectElement>('select[aria-label="线路所属账户"]');
      expect(select).not.toBeNull();
      const optionLabels = [...select!.options].map((opt) => ({ value: opt.value, text: opt.textContent }));
      expect(optionLabels.find((o) => o.value === "acct-dup-1")?.text).toBe("测试账户（acct-dup-1）");
      expect(optionLabels.find((o) => o.value === "acct-dup-2")?.text).toBe("测试账户（acct-dup-2） · 已停用");
      expect(optionLabels.some((o) => o.text?.includes("R7"))).toBe(false);

      const draft = createInitialCanvasDraft(inv, { accountId: "acct-dup-2" });
      const check = validateRouteCanvasDraft(inv, names, { ...draft, started: true }, Date.now());
      expect(check.summary.accountName).toBe("测试账户（acct-dup-2）");
      expect(check.runtimeNotices.join(" ")).toContain("测试账户（acct-dup-2）");
    } finally {
      await act(async () => root.unmount());
      div.remove();
    }
  });

  it("offers direct single-route shortcut from blank canvas and actionable relay fallback when entries share no authorized direct landing", async () => {
    const inv = baseInventory({
      runtimes: baseInventory().runtimes.map((rt) =>
        rt.id === "entry-a" ? { ...rt, peers: [] } : rt,
      ),
    });
    const names = namesOf(inv);
    const onSwitchToClassic = vi.fn();
    const div = document.createElement("div");
    document.body.append(div);
    const root = createRoot(div);
    try {
      await act(async () => {
        root.render(
          <RouteCanvas
            inventory={inv}
            names={names}
            now={Date.now()}
            busy={false}
            executeBatch={async () => {}}
            onRefreshInventory={async () => inv}
            onSwitchToClassicForm={onSwitchToClassic}
            onClose={() => {}}
          />,
        );
      });

      // Blank canvas offers single-route simple form shortcut and switches immediately when untouched
      const simpleBtn = [...div.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("单条转发 · 指定出口"),
      ) as HTMLButtonElement;
      expect(simpleBtn).toBeDefined();
      await act(async () => simpleBtn.click());
      expect(onSwitchToClassic).toHaveBeenCalledTimes(1);

      // Start canvas -> add Entry A (which has no direct peers) -> step 3 offers actionable switch to 3-hop relay
      const startBtn = [...div.querySelectorAll("button")].find((b) => b.textContent?.includes("批量转发 · 双跳或三跳")) as HTMLButtonElement;
      await act(async () => startBtn.click());
      const addEntryBtn = div.querySelector('button[aria-label="加入入口组 Entry A"]') as HTMLButtonElement;
      await act(async () => addEntryBtn.click());
      const step3Tab = [...div.querySelectorAll('button[role="tab"]')].find((b) =>
        b.textContent?.includes("固定出口"),
      ) as HTMLButtonElement;
      await act(async () => step3Tab.click());

      const fallbackBtn = [...div.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("添加中转改走三跳"),
      ) as HTMLButtonElement;
      expect(fallbackBtn).toBeDefined();
      await act(async () => fallbackBtn.click());
      expect(div.querySelector(".gl-rc-flow-board")?.getAttribute("data-relay-mode")).toBe("existing-pool");
    } finally {
      await act(async () => root.unmount());
      div.remove();
    }
  });
});
