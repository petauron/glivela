// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Inventory, Route } from "./control-types";
import type { RouteLatency } from "./RouteLatency";
import { RelayTopology } from "./RelayTopology";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function buildSyntheticCorridorInventory(): Inventory {
  const entrySpecs = Array.from({ length: 19 }, (_, idx) => {
    const id = `syn-e${idx + 1}`;
    const isDual = idx === 18;
    return {
      id,
      nodeId: isDual ? "syn-l-sg" : id,
      name: isDual ? "合成双角色主机 SG" : `合成入口 ${idx + 1}`,
    };
  });
  const landingSpecs = [
    { id: "syn-l-hk", name: "合成香港中转枢纽" },
    { id: "syn-l-la", name: "合成美西直连 A" },
    { id: "syn-l-sv", name: "合成美西直连 B" },
    { id: "syn-l-sg", name: "合成双角色主机 SG" },
    { id: "syn-l-tw", name: "合成台北出口" },
    { id: "syn-l-jp", name: "合成东京出口" },
    { id: "syn-l-sb1", name: "合成备选落地 1" },
    { id: "syn-l-sb2", name: "合成备选落地 2" },
    { id: "syn-l-sb3", name: "合成备选落地 3" },
    { id: "syn-l-sb4", name: "合成备选落地 4" },
    { id: "syn-l-sb5", name: "合成备选落地 5" },
  ];
  const routes: Route[] = [];
  let seq = 1;
  for (let i = 0; i < 6; i += 1) {
    const eid = entrySpecs[i].id;
    routes.push({
      id: `rt-${seq++}`,
      accountId: "acct-1",
      entryId: eid,
      egressId: "syn-l-hk",
      port: 24000,
      enabled: true,
      hideNative: false,
      state: "verified",
    });
    for (const lid of ["syn-l-sg", "syn-l-tw", "syn-l-jp"]) {
      routes.push({
        id: `rt-${seq++}`,
        accountId: "acct-1",
        entryId: eid,
        relayId: "syn-l-hk",
        egressId: lid,
        pendingRelayPoolId: "pool-planned-unbound",
        pendingLegacyCutover: true,
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      });
    }
  }
  routes.push({
    id: `rt-${seq++}`,
    accountId: "acct-1",
    entryId: entrySpecs[6].id,
    egressId: "syn-l-hk",
    port: 24000,
    enabled: true,
    hideNative: false,
    state: "verified",
  });
  for (let i = 7; i < 12; i += 1) {
    routes.push({
      id: `rt-${seq++}`,
      accountId: "acct-1",
      entryId: entrySpecs[i].id,
      egressId: "syn-l-la",
      port: 24000,
      enabled: true,
      hideNative: false,
      state: "verified",
    });
  }
  for (let i = 12; i < 16; i += 1) {
    routes.push({
      id: `rt-${seq++}`,
      accountId: "acct-1",
      entryId: entrySpecs[i].id,
      egressId: "syn-l-sv",
      port: 24000,
      enabled: true,
      hideNative: false,
      state: "verified",
    });
  }

  return {
    state: "owned",
    accounts: [
      {
        account: {
          id: "acct-1",
          displayName: "合成账户",
          desiredRevision: "1",
          plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
        },
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: entrySpecs.map((e, idx) => ({
      id: `ep-${idx + 1}`,
      entryId: e.id,
      nodeId: e.nodeId,
      name: e.name,
      retired: false,
    })),
    nodes: [...entrySpecs.map((e) => ({ id: e.id, name: e.name })), ...landingSpecs],
    runtimes: [
      ...entrySpecs.map((e) => ({
        id: e.id,
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        reportedAt: "",
        peers: [],
      })),
      ...landingSpecs.map((l) => ({
        id: l.id,
        certificateId: "a".repeat(64),
        role: "landing",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        reportedAt: "",
        peers: [],
      })),
    ],
    relayPools: [
      {
        id: "pool-planned-unbound",
        name: "规划未绑定池",
        revision: "1",
        strategy: { expected: 1, maxRttMs: 500 },
        members: [
          {
            nodeId: "syn-l-hk",
            certificateId: "a".repeat(64),
            ingressIpv4: "198.51.100.1",
            egressIpv4: "198.51.100.1",
            drained: false,
            nodeSuspended: false,
            runtimeReady: true,
          },
        ],
        routeIds: [],
      },
    ],
    routes,
  };
}

describe("RelayTopology (Horizontal Corridor Flow)", () => {
  let div: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const origMatchMedia = window.matchMedia;
  const origHiddenDesc = Object.getOwnPropertyDescriptor(document, "hidden");

  beforeEach(() => {
    div = document.createElement("div");
    document.body.append(div);
    root = createRoot(div);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    div.remove();
    window.matchMedia = origMatchMedia;
    if (origHiddenDesc) Object.defineProperty(document, "hidden", origHiddenDesc);
    else delete (document as unknown as Record<string, unknown>).hidden;
    vi.restoreAllMocks();
  });

  it("renders 29-host/30-role/34-route corridors with zero cutover UI, separates same-host direct-out from fixed-relay focus, and cross-highlights dual-role host", async () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv = buildSyntheticCorridorInventory();
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));

    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map<string, RouteLatency>()}
          now={now}
          latencyFailed={false}
          active
        />,
      );
    });

    // Accurate host/role/route KPI counts and ZERO legacy-cutover / unbound-pool elements
    expect(div.textContent).toContain("29 台主机 / 30 个角色");
    expect(div.textContent).toContain("16 条直连");
    expect(div.textContent).toContain("18 条固定中转");
    expect(div.textContent).not.toContain("待切换");
    expect(div.textContent).not.toContain("待迁移");
    expect(div.textContent).not.toContain("规划未绑定池");
    expect(div.querySelector('[data-pool-id="pool-planned-unbound"]')).toBeNull();
    // Zero drag handles when no active bound pools exist on canvas
    expect(div.querySelectorAll("[data-drag-handle]")).toHaveLength(0);

    // Selecting right-side "本机直出" (landing syn-l-hk) highlights ONLY direct-out paths, NOT fixed-relay transit paths!
    const selfDirectCard = div.querySelector(
      '[data-node-kind="landing"][data-node-id="syn-l-hk"][data-same-host-direct="true"]',
    ) as SVGGElement;
    expect(selfDirectCard).not.toBeNull();
    await act(async () => selfDirectCard.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(
      div.querySelector('[data-path-id="corridor-relay-self-out-syn-l-hk"]')?.getAttribute("data-dimmed"),
    ).toBeNull();
    expect(
      div.querySelector('[data-path-id="corridor-relay-out-syn-l-hk-syn-l-jp"]')?.getAttribute("data-dimmed"),
    ).toBe("true");

    // Selecting middle fixed-relay hub highlights BOTH fixed-relay transit AND direct-out paths
    const relayHub = div.querySelector('[data-node-kind="legacy-relay"][data-node-id="syn-l-hk"]') as SVGGElement;
    await act(async () => relayHub.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(
      div.querySelector('[data-path-id="corridor-relay-self-out-syn-l-hk"]')?.getAttribute("data-dimmed"),
    ).toBeNull();
    expect(
      div.querySelector('[data-path-id="corridor-relay-out-syn-l-hk-syn-l-jp"]')?.getAttribute("data-dimmed"),
    ).toBeNull();
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定中转枢纽：合成香港中转枢纽");

    // Selecting dual-role exit SG cross-highlights its partner entry dock chip (syn-e19)
    const dualExit = div.querySelector('[data-node-kind="landing"][data-node-id="syn-l-sg"]') as SVGGElement;
    await act(async () => dualExit.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const dualEntryDock = div.querySelector('.gl-corridor-dock-chip[data-node-id="syn-e19"]');
    expect(dualEntryDock?.getAttribute("data-selected")).toBe("true");
  });

  it("handles Overview legacy-relay:<id> focusRequest accurately and falls back to h2 when target is missing", async () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv = buildSyntheticCorridorInventory();
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));

    // 1. Overview sends { kind: "legacy-relay", id: "legacy-relay:syn-l-hk" }
    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map()}
          now={now}
          latencyFailed={false}
          active
          focusRequest={{ seq: 1, selection: { kind: "legacy-relay", id: "legacy-relay:syn-l-hk" } }}
        />,
      );
    });
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定中转枢纽：合成香港中转枢纽");
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定中转线路（18 条）");
    expect(document.activeElement?.tagName).toBe("H3");
    expect(
      div.querySelector('[data-node-kind="legacy-relay"][data-node-id="syn-l-hk"]')?.getAttribute("data-selected"),
    ).toBe("true");

    // 2. Missing target falls back cleanly to topology <h2>
    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map()}
          now={now}
          latencyFailed={false}
          active
          focusRequest={{ seq: 2, selection: { kind: "landing", id: "nonexistent-node" } }}
        />,
      );
    });
    expect(div.querySelector(".gl-topology-focus-card")).toBeNull();
    expect(document.activeElement?.tagName).toBe("H2");
  });

  it("keeps simulated traffic stopped by default, skips blocked/unverified paths, respects prefers-reduced-motion, and stops rAF when inactive or hidden", async () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 42);
    const cafSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const inv: Inventory = {
      state: "owned",
      accounts: [],
      endpoints: [],
      nodes: [
        { id: "e-ok", name: "正常入口" },
        { id: "l-ok", name: "正常出口" },
        { id: "l-unv", name: "待核验出口" },
      ],
      runtimes: [
        { id: "e-ok", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-ok", certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-unv", certificateId: "b".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
      ],
      relayPools: [
        { id: "pool-empty", name: "空阻断池", revision: "1", strategy: { expected: 1, maxRttMs: 500 }, members: [], routeIds: ["r-blocked"] },
      ],
      routes: [
        { id: "r-ok", accountId: "a1", entryId: "e-ok", egressId: "l-ok", port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "r-unv", accountId: "a1", entryId: "e-ok", egressId: "l-unv", port: 24000, enabled: true, hideNative: false, state: "unverified" },
        { id: "r-blocked", accountId: "a1", entryId: "e-ok", egressId: "l-ok", relayPoolId: "pool-empty", activeRelays: 0, activeRelayIds: [], port: 24000, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));

    // Default stopped: 0 rAF calls on mount, verified direct path has particles, blocked & unverified paths have ZERO particles
    await act(async () => {
      root.render(<RelayTopology inventory={inv} names={names} latencies={new Map()} now={now} latencyFailed={false} active />);
    });
    const toggleBtn = div.querySelector(".gl-corridor-sim-btn") as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.textContent).toContain("播放模拟流量");
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");
    expect(rafSpy).not.toHaveBeenCalled();

    expect(div.querySelectorAll('.gl-topo-sim-particle[data-path-id="corridor-direct-l-ok-e-ok"]').length).toBeGreaterThan(0);
    expect(div.querySelector('.gl-topo-sim-particle[data-path-id="corridor-direct-l-unv-e-ok"]')).toBeNull();
    expect(div.querySelector('[data-path-id="corridor-pool-in-pool-empty-e-ok"]')?.getAttribute("data-blocked")).toBe("true");
    expect(div.querySelector('.gl-topo-sim-particle[data-path-id="corridor-pool-in-pool-empty-e-ok"]')).toBeNull();

    // Clicking play starts rAF; switching active=false cancels rAF immediately
    await act(async () => toggleBtn.click());
    expect(toggleBtn.textContent).toContain("暂停模拟流量");
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
    expect(rafSpy).toHaveBeenCalled();

    await act(async () => {
      root.render(<RelayTopology inventory={inv} names={names} latencies={new Map()} now={now} latencyFailed={false} active={false} />);
    });
    expect(cafSpy).toHaveBeenCalledWith(42);

    // Back active -> restarts rAF; document.hidden=true cancels rAF immediately
    cafSpy.mockClear();
    await act(async () => {
      root.render(<RelayTopology inventory={inv} names={names} latencies={new Map()} now={now} latencyFailed={false} active />);
    });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(cafSpy).toHaveBeenCalledWith(42);

    // prefers-reduced-motion: reduce disables animation button and guarantees 0 rAF calls
    await act(async () => root.unmount());
    rafSpy.mockClear();
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    root = createRoot(div);
    await act(async () => {
      root.render(<RelayTopology inventory={inv} names={names} latencies={new Map()} now={now} latencyFailed={false} active />);
    });
    const reducedBtn = div.querySelector(".gl-corridor-sim-btn") as HTMLButtonElement;
    expect(reducedBtn.disabled).toBe(true);
    expect(reducedBtn.getAttribute("aria-pressed")).toBe("false");
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it("highlights only branches actually admitting the selected pool member, renders mixed vs pure-blocked branches accurately, and keeps read-only simulation usable", async () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [
        { account: { id: "a1", displayName: "主账户", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
        { account: { id: "a2", displayName: "副账户", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
      ],
      endpoints: [],
      nodes: [
        { id: "e-a", name: "入口甲" },
        { id: "e-b", name: "入口乙" },
        { id: "e-blk", name: "阻断入口" },
        { id: "r-a", name: "中转甲" },
        { id: "r-b", name: "中转乙" },
        { id: "r-none", name: "闲置中转丙" },
        { id: "l-a", name: "混合出口甲" },
        { id: "l-b", name: "出口乙" },
        { id: "l-blk", name: "纯阻断出口" },
      ],
      runtimes: [
        ...["e-a", "e-b", "e-blk"].map((id) => ({ id, role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
        ...["r-a", "r-b", "r-none", "l-a", "l-b", "l-blk"].map((id) => ({ id, certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
      ],
      relayPools: [
        {
          id: "pool-shared",
          name: "多候选共享池",
          revision: "2",
          strategy: { expected: 1, maxRttMs: 500 },
          members: [
            { nodeId: "r-a", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true },
            { nodeId: "r-b", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.2", egressIpv4: "198.51.100.2", drained: false, nodeSuspended: false, runtimeReady: true },
            { nodeId: "r-none", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.3", egressIpv4: "198.51.100.3", drained: false, nodeSuspended: false, runtimeReady: true },
          ],
          routeIds: ["rt-a-ok", "rt-a-blk", "rt-b-ok", "rt-blk"],
        },
      ],
      routes: [
        { id: "rt-a-ok", accountId: "a1", entryId: "e-a", egressId: "l-a", relayPoolId: "pool-shared", activeRelays: 1, activeRelayIds: ["r-a"], port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-a-blk", accountId: "a2", entryId: "e-a", egressId: "l-a", relayPoolId: "pool-shared", activeRelays: 0, activeRelayIds: [], port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-b-ok", accountId: "a1", entryId: "e-b", egressId: "l-b", relayPoolId: "pool-shared", activeRelays: 1, activeRelayIds: ["r-b"], port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-blk", accountId: "a1", entryId: "e-blk", egressId: "l-blk", relayPoolId: "pool-shared", activeRelays: 0, activeRelayIds: [], port: 24000, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));

    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map()}
          now={now}
          latencyFailed={false}
          active
          disabled={true}
          onEditPool={vi.fn()}
          onRequestAddNodeToPool={vi.fn()}
        />,
      );
    });

    // Read-only mode hides drag handles while keeping simulated traffic button enabled
    expect(div.querySelectorAll("[data-drag-handle]")).toHaveLength(0);
    expect((div.querySelector(".gl-corridor-sim-btn") as HTMLButtonElement).disabled).toBe(false);

    // Mixed branch (e-a -> l-a) renders pooled color + flow particles + "2 条 · 1 条受阻" (NOT red blocked);
    // Pure blocked branch (e-blk -> l-blk) renders red blocked + ZERO flow particles.
    const mixedOut = div.querySelector('[data-path-id="corridor-pool-out-pool-shared-l-a"]');
    expect(mixedOut?.getAttribute("data-tone")).toBe("pooled");
    expect(mixedOut?.getAttribute("data-blocked")).toBeNull();
    expect(div.querySelectorAll('.gl-topo-sim-particle[data-path-id="corridor-pool-out-pool-shared-l-a"]').length).toBeGreaterThan(0);
    expect(div.textContent).toContain("2 条 · 1 条受阻");
    expect(div.textContent).toContain("部分受阻");

    const pureBlockedOut = div.querySelector('[data-path-id="corridor-pool-out-pool-shared-l-blk"]');
    expect(pureBlockedOut?.getAttribute("data-blocked")).toBe("true");
    expect(pureBlockedOut?.getAttribute("data-flow-eligible")).toBe("false");
    expect(div.querySelector('.gl-topo-sim-particle[data-path-id="corridor-pool-out-pool-shared-l-blk"]')).toBeNull();

    // Selecting member r-a highlights ONLY branch A (e-a / l-a) and dims branch B (e-b / l-b)
    const memberA = div.querySelector('.gl-topo-member-pill[aria-label*="中转甲"]') as SVGGElement;
    await act(async () => memberA.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(div.querySelector('[data-path-id="corridor-pool-in-pool-shared-e-a"]')?.getAttribute("data-dimmed")).toBeNull();
    expect(div.querySelector('[data-path-id="corridor-pool-out-pool-shared-l-a"]')?.getAttribute("data-dimmed")).toBeNull();
    expect(div.querySelector('[data-path-id="corridor-pool-in-pool-shared-e-b"]')?.getAttribute("data-dimmed")).toBe("true");
    expect(div.querySelector('[data-path-id="corridor-pool-out-pool-shared-l-b"]')?.getAttribute("data-dimmed")).toBe("true");

    // Selecting un-admitted member r-none keeps pool hub + focus card visible while dimming ALL branches (0 highlighted paths)
    const memberIdle = div.querySelector('.gl-topo-member-pill[aria-label*="闲置中转丙"]') as SVGGElement;
    await act(async () => memberIdle.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("池成员：闲置中转丙");
    expect(div.querySelector('[data-pool-id="pool-shared"]')?.getAttribute("data-dimmed")).toBeNull();
    const allPaths = [...div.querySelectorAll(".gl-corridor-path")];
    expect(allPaths.length).toBeGreaterThan(0);
    expect(allPaths.every((p) => p.getAttribute("data-dimmed") === "true")).toBe(true);
  });
});
