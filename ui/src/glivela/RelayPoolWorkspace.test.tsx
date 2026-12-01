// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { latencyKey, type RouteLatency } from "./RouteLatency";
import type { Inventory, SocketCutoverPlan } from "./control-types";
import { GlivelaControl } from "./Control";
import { ControlAccessProvider } from "./ControlAccess";
import { RelayPoolWorkspace } from "./RelayPoolWorkspace";
import { RouteWorkspace } from "./RouteWorkspace";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function stubBusinessEvents() {
  const sources: TestEventSource[] = [];
  class TestEventSource {
    onmessage?: (event: { data: string }) => void;
    onerror?: () => void;
    closed = false;
    constructor(readonly url: string) { sources.push(this); }
    emit(inventory: Inventory) { this.onmessage?.({ data: JSON.stringify(inventory) }); }
    close() { this.closed = true; }
  }
  vi.stubGlobal("EventSource", TestEventSource);
  return sources;
}

async function openWorkspaceView(container: HTMLElement, label: "线路概览" | "线路列表" | "拓扑图" | "高级管理") {
  const btn = [...container.querySelectorAll('[aria-label="线路视图"] button')].find((b) =>
    b.textContent?.includes(label),
  ) as HTMLButtonElement | undefined;
  expect(btn).toBeDefined();
  await act(async () => {
    btn!.click();
  });
}

function fixtureInventory(now: number): Inventory {
  return {
    state: "owned",
    accounts: [
      {
        account: { id: "acct-1", displayName: "Primary", desiredRevision: "9", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } },
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [{ id: "ep-1", entryId: "entry-a", nodeId: "entry-a", name: "Entry A", retired: false }],
    nodes: [
      { id: "entry-a", name: "Entry Alpha" },
      { id: "entry-old", name: "Entry Legacy" },
      { id: "relay-1", name: "Relay One" },
      { id: "relay-2", name: "Relay Offline" },
      { id: "landing-twohop", name: "Direct Exit" },
      { id: "landing-pooled", name: "Fixed Exit" },
    ],
    runtimes: [
      { id: "entry-a", role: "entry", revision: "5", appliedRevision: "5", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.2", reportedAt: new Date(now - 5_000).toISOString(), peers: ["landing-twohop"] },
      { id: "entry-old", role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: false, publicIpv4: "198.51.100.3", reportedAt: new Date(now - 5_000).toISOString(), peers: ["landing-twohop"] },
      { id: "relay-1", certificateId: "a".repeat(64), role: "landing", revision: "4", appliedRevision: "4", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.11", egressIp: "198.51.100.11", reportedAt: new Date(now - 5_000).toISOString(), peers: [] },
      { id: "relay-2", certificateId: "b".repeat(64), role: "landing", revision: "4", appliedRevision: "2", runtimeReady: false, relayPoolCapable: true, publicIpv4: "198.51.100.12", egressIp: "198.51.100.12", reportedAt: new Date(now - 300_000).toISOString(), peers: [] },
      { id: "landing-twohop", certificateId: "c".repeat(64), role: "landing", revision: "3", appliedRevision: "3", runtimeReady: true, publicIpv4: "198.51.100.20", egressIp: "203.0.113.20", occupiedPort24000: ["198.51.100.20"], reportedAt: new Date(now - 5_000).toISOString(), peers: [] },
      { id: "landing-pooled", certificateId: "d".repeat(64), role: "landing", revision: "6", appliedRevision: "6", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.30", publicIpv6: "2001:db8::30", egressIp: "203.0.113.30", reportedAt: new Date(now - 5_000).toISOString(), peers: [] },
    ],
    relayPools: [
      {
        id: "pool-ap",
        name: "AP Pool",
        revision: "3",
        strategy: { expected: 2, maxRttMs: 450, tolerance: 0.05 },
        members: [
          { nodeId: "relay-1", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.11", egressIpv4: "198.51.100.11", drained: false, nodeSuspended: false, runtimeReady: true },
          { nodeId: "relay-2", certificateId: "b".repeat(64), ingressIpv4: "198.51.100.12", egressIpv4: "198.51.100.12", drained: false, nodeSuspended: false, runtimeReady: false },
        ],
        routeIds: ["route-pooled"],
        revocation: { pendingEntries: ["entry-a"], pendingLandings: [], complete: false },
      },
    ],
    entryRelayConfigs: {
      "entry-a": {
        revision: "1",
        sourceIpv4: "198.51.100.2",
        observatory: { destination: "https://www.gstatic.com/generate_204", intervalSec: 15, sampling: 3, timeoutSec: 5 },
      },
    },
    observatoryPaths: [
      {
        entryId: "entry-a",
        grantId: "route-pooled",
        poolId: "pool-ap",
        relayNodeId: "relay-1",
        egressId: "landing-pooled",
        outboundTag: "pool-0-0",
        alive: true,
        delayMs: 36,
        averageMs: 39,
        minMs: 33,
        maxMs: 45,
        allSamples: 3,
        failedSamples: 0,
        sampledAt: new Date(now - 8_000).toISOString(),
      },
    ],
    routes: [
      { id: "route-direct", accountId: "acct-1", entryId: "entry-a", egressId: "landing-twohop", port: 1080, enabled: true, hideNative: false, state: "verified" },
      {
        id: "route-pooled",
        accountId: "acct-1",
        entryId: "entry-a",
        egressId: "landing-pooled",
        relayPoolId: "pool-ap",
        activeRelays: 1,
        activeRelayIds: ["relay-1"],
        landingAddress: "198.51.100.30",
        egressIp: "203.0.113.30",
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      {
        id: "route-legacy-3hop",
        accountId: "acct-1",
        entryId: "entry-a",
        egressId: "landing-pooled",
        relayId: "relay-1",
        pendingRelayPoolId: "pool-ap",
        pendingLegacyCutover: true,
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
    ],
  };
}

it("shows configured native entries independently of forwarded routes", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const inventory = fixtureInventory(now);
  const nativeAccount = { ...inventory.accounts[0], entryIds: ["entry-a"] };
  const nativeOnly = { ...inventory, accounts: [nativeAccount], routes: [], relayPools: [] };
  const names = new Map(inventory.nodes.map(({ id, name }) => [id, name]));
  const openSubscription = vi.fn();
  const save = vi.fn(async () => true);
  const latency = { values: new Map<string, RouteLatency>(), now, error: "" };
  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  const render = async (view: Inventory) => {
    await act(async () => {
      root.render(<RelayPoolWorkspace inventory={view} names={names} disabled={false} latency={latency} save={save}
        onOpenAccountSubscription={openSubscription} />);
    });
  };
  try {
    await render(nativeOnly);
    const nativeDetails = div.querySelector<HTMLDetailsElement>(".gl-native-entries")!;
    expect(nativeDetails.querySelector("summary strong")?.textContent).toBe("单跳代理");
    expect(nativeDetails.querySelector("summary span")?.textContent).toBe("1 个账户已授权入口");
    expect(div.querySelector('[data-group-kind="direct"]')).toBeNull();
    await act(async () => { nativeDetails.querySelector("summary")!.click(); });
    expect(nativeDetails.open).toBe(true);
    expect(nativeDetails.textContent).toContain("Entry Alpha");
    expect(nativeDetails.textContent).not.toContain("Direct Exit");
    await act(async () => { nativeDetails.querySelector<HTMLButtonElement>('button[aria-label="查看 Primary 的订阅"]')!.click(); });
    expect(openSubscription).toHaveBeenCalledWith("acct-1");
    expect(save).not.toHaveBeenCalled();

    await render({ ...inventory, accounts: [nativeAccount] });
    expect(nativeDetails.querySelector("summary")?.textContent).toContain("1 个账户已授权入口");
    expect(div.querySelector('[data-group-kind="direct"]')?.textContent).toContain("双跳代理");
    await openWorkspaceView(div, "线路列表");
    expect(div.querySelector('[data-route-id="route-direct"] .gl-route-meta')?.textContent).toContain("双跳代理");
    expect(div.querySelector('[data-route-id="route-pooled"] .gl-route-meta')?.textContent).toContain("三跳代理");
    const legacyLabel = div.querySelector('[data-route-id="route-legacy-3hop"] .gl-route-meta')?.textContent;
    expect(legacyLabel).toContain("经 Relay One");
    expect(legacyLabel).not.toContain("三跳代理");
    expect(nativeDetails.querySelectorAll("li")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("renders interactive SVG topology with group role, aria-pressed keyboard controls, legacy 3-hop separation, and pool mutations", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const inv = fixtureInventory(now);
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const latencies = new Map<string, RouteLatency>([
    [latencyKey("entry-a", "landing-twohop", 1080), { entryId: "entry-a", landingId: "landing-twohop", port: 1080, state: "ready", latencyMs: 22, samples: 3, checkedAt: new Date(now - 4_000).toISOString() }],
  ]);
  const save = vi.fn(async () => true);

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={save}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });

    // Switch to Topology view and verify SVG uses role="group" (not static role="img"), distinguishes fixed relay from direct & pooled corridors
    await openWorkspaceView(div, "拓扑图");
    const svg = div.querySelector("svg.gl-topology-svg");
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute("role")).toBe("group");
    expect(svg?.textContent).toContain("Entry Alpha");
    expect(svg?.textContent).toContain("AP Pool");
    expect(svg?.textContent).toContain("Direct Exit");
    expect(svg?.textContent).toContain("Fixed Exit");
    expect(svg?.querySelector("rect.gl-topo-pool-box")?.getAttribute("stroke-dasharray")).toBe("6 4");
    expect(svg?.querySelectorAll('[data-path-kind="direct"][data-path-segment="branch"]')).toHaveLength(1);
    expect(svg?.querySelectorAll('[data-path-kind="direct"][data-path-segment="trunk"][marker-end]')).toHaveLength(1);
    expect(svg?.querySelectorAll('[data-path-kind="relay"]')).toHaveLength(2);
    expect(svg?.querySelectorAll('[data-node-kind="legacy-relay"]')).toHaveLength(1);
    expect(svg?.querySelectorAll('[data-path-kind="pooled"]')).toHaveLength(2);
    expect(div.querySelector("a")).toBeNull();

    // Keyboard Enter and Space toggle aria-pressed and selection on SVG member button
    const memberPill = svg?.querySelector('.gl-topo-member-pill[aria-label*="Relay One"]') as SVGGElement;
    expect(memberPill).not.toBeNull();
    expect(memberPill.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      memberPill.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(memberPill.getAttribute("aria-pressed")).toBe("true");
    expect(memberPill.getAttribute("data-selected")).toBe("true");
    expect(div.textContent).toContain("36ms");
    expect(div.textContent).toContain("期望配置");
    expect(div.textContent).toContain("节点回执");

    // Space key toggles SVG member button back off cleanly
    await act(async () => {
      memberPill.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    });
    expect(memberPill.getAttribute("aria-pressed")).toBe("false");

    // Keyboard Enter on fixed-relay hub opens detail card showing its fixed-relay route
    const legacyHub = svg?.querySelector('[data-node-kind="legacy-relay"]') as SVGGElement;
    expect(legacyHub).not.toBeNull();
    await act(async () => legacyHub.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定中转枢纽：");
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("1 条");

    // Switch to Advanced Management for pool member reorder, drain, and offline removal
    await openWorkspaceView(div, "高级管理");
    // Reorder member (#1 Relay One move down)
    const moveDownBtn = div.querySelector('button[aria-label="下移 AP Pool 成员 Relay One"]') as HTMLButtonElement;
    await act(async () => {
      moveDownBtn.click();
    });
    expect(save).toHaveBeenLastCalledWith(
      "relay-pools",
      expect.objectContaining({
        expectedRevision: "3",
        pool: expect.objectContaining({
          id: "pool-ap",
          members: [expect.objectContaining({ nodeId: "relay-2" }), expect.objectContaining({ nodeId: "relay-1" })],
        }),
      }),
    );

    // Member-level drain (independent of node suspension) submits drained: true with reason
    const drainBtn = [...div.querySelectorAll("button")].find((b) => b.textContent === "排空") as HTMLButtonElement;
    await act(async () => {
      drainBtn.click();
    });
    const reasonInput = div.querySelector('input[placeholder*="路由维护"]') as HTMLInputElement;
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      valueSetter?.call(reasonInput, "scheduled relay maintenance");
      reasonInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const confirmDrainBtn = [...div.querySelectorAll("button")].find((b) => b.textContent === "确认排空") as HTMLButtonElement;
    await act(async () => {
      confirmDrainBtn.click();
    });
    expect(save).toHaveBeenLastCalledWith(
      "relay-pools",
      expect.objectContaining({
        expectedRevision: "3",
        pool: expect.objectContaining({
          id: "pool-ap",
          members: expect.arrayContaining([
            expect.objectContaining({ nodeId: "relay-1", drained: true, drainReason: "scheduled relay maintenance" }),
          ]),
        }),
      }),
    );

    // Offline member immediate removal succeeds without waiting for offline relay-2
    const offlineRemoveBtn = [...div.querySelectorAll("button")].find((b) => b.textContent === "离线摘除") as HTMLButtonElement;
    await act(async () => {
      offlineRemoveBtn.click();
    });
    const confirmRemoveBtn = [...div.querySelectorAll("button")].find((b) => b.textContent === "确认摘除") as HTMLButtonElement;
    await act(async () => {
      confirmRemoveBtn.click();
    });
    expect(save).toHaveBeenLastCalledWith(
      "relay-pools",
      expect.objectContaining({
        expectedRevision: "3",
        pool: expect.objectContaining({
          id: "pool-ap",
          members: [expect.objectContaining({ nodeId: "relay-1" })],
        }),
      }),
    );
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("requires current-revision inspect with scopeDigest, invalidates on in-flight/failed re-inspect, and drops stale out-of-order inspects", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const inv = fixtureInventory(now);
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const save = vi.fn(async () => true);

  const digest1 = "a".repeat(64);
  const digest2 = "b".repeat(64);
  const basePlan: SocketCutoverPlan = {
    targetNodeId: "landing-twohop",
    address: "198.51.100.20",
    port: 24000,
    occupied: true,
    deferred: true,
    scopeDigest: digest1,
    blockingConsumers: ["entry-a"],
    consumers: [{ kind: "two-hop-source", entryId: "entry-a", entryCertificateId: "a".repeat(64), source: "198.51.100.2" }],
  };
  let nextFetch: (init?: RequestInit) => Promise<Response> = async () =>
    new Response(JSON.stringify(basePlan), { headers: { "Content-Type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init?: RequestInit) => nextFetch(init)),
  );

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  const render = (currentInv: Inventory) =>
    root.render(
      <RelayPoolWorkspace
        inventory={currentInv}
        names={names}
        disabled={false}
        save={save}
        latency={{ values: new Map(), now, error: "" }}
      />,
    );

  try {
    await act(async () => render(inv));
    await openWorkspaceView(div, "高级管理");
    const cutoverTab = [...div.querySelectorAll("button")].find((b) => b.textContent?.includes("端口 24000 切窗与迁移")) as HTMLButtonElement;
    await act(async () => cutoverTab.click());

    const startBtn = () => [...div.querySelectorAll("button")].find((b) => b.textContent === "开启 24000 切窗") as HTMLButtonElement;
    const inspectBtn = () => [...div.querySelectorAll("button")].find((b) => b.textContent === "检查占用与影响范围") as HTMLButtonElement;
    expect(startBtn().disabled).toBe(true);

    // 1. Blocked inspect keeps Start disabled and shows blocker + consumer details
    await act(async () => inspectBtn().click());
    expect(startBtn().disabled).toBe(true);
    expect(div.textContent).toContain("阻塞节点：Entry Alpha");
    expect(div.textContent).toContain("双跳代理共享监听源授权");

    // 2. Clean inspect enables Start, shows separate migration scope & worker-restart impact, and sends expectedScopeDigest
    nextFetch = async () =>
      new Response(JSON.stringify({ ...basePlan, deferred: false, blockingConsumers: [], scopeDigest: digest1 }), {
        headers: { "Content-Type": "application/json" },
      });
    await act(async () => inspectBtn().click());
    expect(startBtn().disabled).toBe(false);
    expect(div.textContent).toContain("切窗迁移范围");
    expect(div.textContent).toContain("进程重启影响");
    await act(async () => startBtn().click());
    expect(save).toHaveBeenCalledWith("socket-cutover", {
      action: "start",
      targetNodeId: "landing-twohop",
      address: "198.51.100.20",
      expectedTargetRevision: "3",
      expectedScopeDigest: digest1,
    });

    // 2b. If Start is rejected by backend (e.g. scope changed), invalidate stale preview and force re-inspect
    save.mockResolvedValueOnce(false);
    await act(async () => startBtn().click());
    expect(startBtn().disabled).toBe(true);
    expect(div.textContent).toContain("重新检查占用与影响范围");
    await act(async () => inspectBtn().click());
    expect(startBtn().disabled).toBe(false);

    // 3. Re-inspect in-flight immediately disables Start; a newer inspect supersedes the older slow inspect
    let resolveSlow: ((res: Response) => void) | undefined;
    nextFetch = () => new Promise<Response>((resolve) => { resolveSlow = resolve; });
    await act(async () => { inspectBtn().click(); });
    expect(startBtn().disabled).toBe(true);

    // Trigger newer inspect returning digest2 before slow inspect resolves
    nextFetch = async () =>
      new Response(JSON.stringify({ ...basePlan, deferred: false, blockingConsumers: [], scopeDigest: digest2 }), {
        headers: { "Content-Type": "application/json" },
      });
    await act(async () => inspectBtn().click());
    expect(startBtn().disabled).toBe(false);

    // Older slow inspect finally settles with digest1 -> MUST NOT overwrite digest2!
    resolveSlow?.(
      new Response(JSON.stringify({ ...basePlan, deferred: false, blockingConsumers: [], scopeDigest: digest1 }), {
        headers: { "Content-Type": "application/json" },
      }),
    );
    await act(async () => {});
    await act(async () => startBtn().click());
    expect(save).toHaveBeenLastCalledWith("socket-cutover", {
      action: "start",
      targetNodeId: "landing-twohop",
      address: "198.51.100.20",
      expectedTargetRevision: "3",
      expectedScopeDigest: digest2,
    });

    // 4. Failed re-inspect clears prior preview and keeps Start disabled
    nextFetch = async () => new Response("unavailable", { status: 503 });
    await act(async () => inspectBtn().click());
    expect(startBtn().disabled).toBe(true);

    // 5. Explicit legacy three-hop cutover action still works
    const legacyBtn = [...div.querySelectorAll("button")].find((b) => b.textContent === "切换至中转池") as HTMLButtonElement;
    await act(async () => legacyBtn.click());
    expect(save).toHaveBeenLastCalledWith("socket-cutover", { action: "cutover-legacy", grantId: "route-legacy-3hop" });
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("preserves unsaved EntryObservatoryEditor draft when background polling advances config revision", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const inv = fixtureInventory(now);
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const save = vi.fn(async () => false);

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  const render = (currentInv: Inventory) =>
    root.render(
      <RelayPoolWorkspace
        inventory={currentInv}
        names={names}
        disabled={false}
        save={save}
        latency={{ values: new Map(), now, error: "" }}
      />,
    );

  try {
    await act(async () => render(inv));
    await openWorkspaceView(div, "高级管理");
    const obsTab = [...div.querySelectorAll("button")].find((b) => b.textContent?.includes("入口探测与源地址")) as HTMLButtonElement;
    await act(async () => obsTab.click());
    const editBtn = [...div.querySelectorAll("button")].find((b) => b.textContent === "编辑配置") as HTMLButtonElement;
    await act(async () => editBtn.click());

    // Edit sourceIpv4 in the open Sheet (rendered in portal inside document.body)
    const src4Input = [...document.querySelectorAll("input")].find((el) => el.value === "198.51.100.2") as HTMLInputElement;
    expect(src4Input).toBeDefined();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(src4Input, "203.0.113.88");
      src4Input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(src4Input.value).toBe("203.0.113.88");

    // Simulate background poll advancing entryRelayConfigs["entry-a"].revision to "2" with another IP
    const polledInv: Inventory = {
      ...inv,
      entryRelayConfigs: {
        "entry-a": {
          revision: "2",
          sourceIpv4: "198.51.100.99",
          observatory: { destination: "https://www.gstatic.com/generate_204", intervalSec: 25, sampling: 3, timeoutSec: 5 },
        },
      },
    };
    await act(async () => render(polledInv));

    // Draft input is preserved (NOT remounted), external-change banner is shown
    expect(src4Input.value).toBe("203.0.113.88");
    expect(document.body.textContent).toContain("检测到外部配置或节点修订已更新");

    // Submitting without reload preserves original CAS baseline expectedConfigRevision="1"
    const submitBtn = [...document.querySelectorAll('button[type="submit"]')].find((b) => b.textContent === "保存入口探测与源地址配置") as HTMLButtonElement;
    await act(async () => submitBtn.click());
    expect(save).toHaveBeenLastCalledWith(
      "entry-observatory",
      expect.objectContaining({
        entryId: "entry-a",
        expectedRevision: "5",
        expectedConfigRevision: "1",
        config: expect.objectContaining({ sourceIpv4: "203.0.113.88" }),
      }),
    );

    // Explicitly clicking "重新加载最新配置" refreshes draft & CAS baseline to rev "2"
    const reloadBtn = [...document.querySelectorAll("button")].find((b) => b.textContent === "重新加载最新配置") as HTMLButtonElement;
    await act(async () => reloadBtn.click());
    expect(src4Input.value).toBe("198.51.100.99");
    await act(async () => submitBtn.click());
    expect(save).toHaveBeenLastCalledWith(
      "entry-observatory",
      expect.objectContaining({
        expectedConfigRevision: "2",
        config: expect.objectContaining({ sourceIpv4: "198.51.100.99" }),
      }),
    );
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("opens existing pool with id='new' in edit mode instead of colliding with create sentinel", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const inv = fixtureInventory(now);
  inv.relayPools = [
    {
      ...inv.relayPools![0],
      id: "new",
      name: "Existing Pool Named New",
    },
  ];
  inv.routes = inv.routes.map((r) => (r.relayPoolId === "pool-ap" ? { ...r, relayPoolId: "new" } : r));
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const save = vi.fn(async () => true);
  const idInputSelector = '.gl-pool-form input[id$="-id"]';
  const closePoolEditor = () => {
    const closeBtn = document.querySelector<HTMLButtonElement>('[data-slot="sheet-close"]');
    expect(closeBtn).not.toBeNull();
    closeBtn!.click();
  };

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={save}
          latency={{ values: new Map(), now, error: "" }}
        />,
      );
    });
    await openWorkspaceView(div, "高级管理");
    const editPoolBtn = [...div.querySelectorAll("button")].find((b) => b.textContent?.includes("编辑池")) as HTMLButtonElement;
    await act(async () => editPoolBtn.click());
    expect(document.body.textContent).toContain("编辑中转池 · Existing Pool Named New");
    expect(document.querySelector(".gl-pool-form code")?.textContent).toBe("new");
    expect(document.querySelector(idInputSelector)).toBeNull();

    // Close edit sheet and verify SVG pool selection -> "编辑中转池" also opens edit mode for id="new"
    await act(async () => closePoolEditor());
    await openWorkspaceView(div, "拓扑图");
    const svgPoolGroup = div.querySelector('svg [data-pool-id="new"] > g[role="button"]') as SVGGElement;
    expect(svgPoolGroup).not.toBeNull();
    await act(async () => {
      svgPoolGroup.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const svgEditBtn = [...div.querySelectorAll("button")].find((b) => b.textContent?.trim() === "编辑中转池") as HTMLButtonElement;
    expect(svgEditBtn).toBeDefined();
    await act(async () => svgEditBtn.click());
    expect(document.body.textContent).toContain("编辑中转池 · Existing Pool Named New");
    expect(document.querySelector(".gl-pool-form code")?.textContent).toBe("new");
    expect(document.querySelector(idInputSelector)).toBeNull();

    await act(async () => closePoolEditor());
    await openWorkspaceView(div, "高级管理");
    const createPoolBtn = [...div.querySelectorAll("button")].find((b) => b.textContent?.trim() === "新增中转池");
    expect(createPoolBtn).toBeDefined();
    await act(async () => createPoolBtn!.click());
    const newIdInput = document.querySelector<HTMLInputElement>(idInputSelector);
    expect(newIdInput?.value).toBe("");
    expect(newIdInput?.readOnly).toBe(false);
    expect(newIdInput?.disabled).toBe(false);

    const routingSettings = document.querySelector<HTMLDetailsElement>(".gl-pool-strategy");
    const expectedInput = routingSettings?.querySelector<HTMLInputElement>('input[id$="-expected"]');
    expect(routingSettings?.open).toBe(false);
    expect(expectedInput?.value).toBe("1");
    await act(async () => {
      expectedInput!.value = "";
      expect(expectedInput!.checkValidity()).toBe(false);
    });
    expect(routingSettings?.open).toBe(true);
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("keeps a newer live route snapshot when an older inventory read finishes late", async () => {
  vi.useFakeTimers();
  const baseNow = Date.parse("2026-11-28T12:00:00Z");
  vi.setSystemTime(baseNow);
  Object.defineProperty(document, "hidden", { configurable: true, value: false });

  const inv1 = fixtureInventory(baseNow);
  inv1.businessEventStream = true;
  const sources = stubBusinessEvents();
  let businessCall = 0;
  let resolveOldRefresh: ((res: Response) => void) | undefined;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/ip-quality")) return new Response(JSON.stringify({ targets: [], checks: [] }), { headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/route-latencies")) return new Response(JSON.stringify({ latencies: [] }), { headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/network-optimization")) return new Response(JSON.stringify({ nodes: [] }), { headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/link-speeds")) return new Response(JSON.stringify({ revision: "0", tests: [], channels: [] }), { headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/node-egress")) {
        return new Response(
          JSON.stringify({ id: "landing-twohop", role: "landing", revision: "3", runtimeReady: true, egressIp: "203.0.113.20", linkedEntries: 0 }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/business")) {
        businessCall += 1;
        if (businessCall === 1) {
          return new Response(JSON.stringify(inv1), { headers: { "Content-Type": "application/json" } });
        }
        if (businessCall === 2) {
          // Triggered by NodeEgress onSaved -> refresh() (older seq=2), intentionally delayed!
          return new Promise<Response>((resolve) => {
            resolveOldRefresh = resolve;
          });
        }
      }
      return new Response(JSON.stringify({}), { headers: { "Content-Type": "application/json" } });
    }),
  );

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(<GlivelaControl standalone />);
      await vi.advanceTimersByTimeAsync(0);
    });

    // Expand Direct Exit on nodes page and submit NodeEgress -> triggers onEgressSaved -> refresh() (seq=2)
    const directRowBtn = [...div.querySelectorAll("button.gl-node-name")].find((b) => b.textContent?.includes("Direct Exit")) as HTMLButtonElement;
    await act(async () => {
      directRowBtn.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    const addrInput = document.querySelector('form[aria-label="落地端出口选择"] input') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(addrInput, "203.0.113.21");
      addrInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveEgressBtn = document.querySelector('form[aria-label="落地端出口选择"] button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      saveEgressBtn.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(businessCall).toBe(2);

    await act(async () => document.querySelector<HTMLButtonElement>(".gl-node-drawer [data-slot='sheet-close']")?.click());
    // Enter Routes while the refresh is still in flight.
    const routesNav = [...div.querySelectorAll("nav button")].find((b) => b.textContent?.trim() === "线路") as HTMLButtonElement;
    await act(async () => routesNav.click());
    expect(sources[0]?.url).toBe("/v1/admin/business/events");
    const live = fixtureInventory(baseNow);
    live.businessEventStream = true;
    live.relayPools![0].name = "AP Pool Live";
    await act(async () => sources[0]!.emit(live));
    expect(businessCall).toBe(2);
    expect(div.textContent).toContain("AP Pool Live");

    // Deliver the older snapshot after the subscription update.
    const staleRefresh = fixtureInventory(baseNow);
    staleRefresh.relayPools![0].name = "AP Pool Stale Refresh";
    resolveOldRefresh?.(new Response(JSON.stringify(staleRefresh), { headers: { "Content-Type": "application/json" } }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(div.textContent).toContain("AP Pool Live");
    expect(div.textContent).not.toContain("AP Pool Stale Refresh");
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("updates Observatory, revocation and cutover receipts as they arrive and cancels obsolete watches", async () => {
  vi.useFakeTimers();
  const baseNow = Date.parse("2026-11-28T12:00:00Z");
  vi.setSystemTime(baseNow);
  Object.defineProperty(document, "hidden", { configurable: true, value: false });

  const initialInv = fixtureInventory(baseNow);
  initialInv.businessEventStream = true;
  initialInv.observatoryPaths = [];
  initialInv.socketCutovers = [
    {
      id: "cutover-1",
      targetNodeId: "landing-twohop",
      address: "198.51.100.20",
      port: 24000,
      phase: "listener-pending",
      listenerRevision: "4",
      listenerApplied: false,
      pendingEntries: [],
      consumerEntryIds: ["entry-a"],
    },
  ];

  let businessCall = 0;
  const sources = stubBusinessEvents();

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/ip-quality")) {
        return new Response(JSON.stringify({ targets: [], checks: [] }), { headers: { "Content-Type": "application/json" } });
      }
      if (url.endsWith("/route-latencies")) {
        return new Response(JSON.stringify({ latencies: [] }), { headers: { "Content-Type": "application/json" } });
      }
      if (url.endsWith("/network-optimization")) {
        return new Response(JSON.stringify({ nodes: [] }), { headers: { "Content-Type": "application/json" } });
      }
      if (url.endsWith("/link-speeds")) {
        return new Response(JSON.stringify({ revision: "0", tests: [], channels: [] }), { headers: { "Content-Type": "application/json" } });
      }
      if (url.endsWith("/relay-pools")) {
        return new Response(JSON.stringify({ poolId: "pool-ap", revision: "4", revocation: { pendingEntries: [], pendingLandings: [], complete: true } }), {
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/business")) {
        businessCall += 1;
        if (businessCall === 1) {
          return new Response(JSON.stringify(initialInv), { headers: { "Content-Type": "application/json" } });
        }
        const afterMutation = fixtureInventory(Date.now());
        afterMutation.businessEventStream = true;
        afterMutation.relayPools![0].revision = "4";
        afterMutation.relayPools![0].name = "AP Pool Rev4";
        return new Response(JSON.stringify(afterMutation), { headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { headers: { "Content-Type": "application/json" } });
    }),
  );

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(<ControlAccessProvider applicationId="fixture-app"><GlivelaControl /></ControlAccessProvider>);
      await vi.advanceTimersByTimeAsync(0);
    });

    const routesNav = [...div.querySelectorAll("nav button")].find((b) => b.textContent?.trim() === "线路") as HTMLButtonElement;
    await act(async () => routesNav.click());
    await openWorkspaceView(div, "拓扑图");
    expect(div.textContent).toContain("尚无观测样本");
    expect(sources).toHaveLength(1);
    expect(sources[0]!.url).toBe("/api/v1/applications/fixture-app/panel/v1/admin/business/events");
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(businessCall).toBe(1);
    expect(sources).toHaveLength(1);
    expect(div.textContent).toContain("尚无观测样本");

    const updated = fixtureInventory(Date.now());
    updated.businessEventStream = true;
    updated.relayPools![0].revocation = { pendingEntries: [], pendingLandings: [], complete: true };
    updated.socketCutovers = [{ ...initialInv.socketCutovers![0], listenerApplied: true }];
    await act(async () => sources[0]!.emit(updated));
    expect(div.textContent).toContain("36ms");
    await openWorkspaceView(div, "高级管理");
    expect(div.textContent).toContain("节点应用回执已同步");
    const cutoverSubTab = [...div.querySelectorAll("button")].find((b) => b.textContent?.includes("端口 24000 切窗与迁移")) as HTMLButtonElement;
    await act(async () => cutoverSubTab.click());
    expect(div.textContent).toContain("监听回执已确认");
    const poolsSubTab = [...div.querySelectorAll("button")].find((b) => b.textContent?.includes("中转池管理")) as HTMLButtonElement;
    await act(async () => poolsSubTab.click());

    expect(sources).toHaveLength(1);

    const moveDownBtn = div.querySelector('button[aria-label="下移 AP Pool 成员 Relay One"]') as HTMLButtonElement;
    await act(async () => {
      moveDownBtn.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sources[0]!.closed).toBe(true);
    expect(sources).toHaveLength(2);
    expect(div.textContent).toContain("AP Pool Rev4");
    await act(async () => sources[0]!.emit(initialInv));
    expect(div.textContent).toContain("AP Pool Rev4");

    await act(async () => sources[1]!.onerror?.());
    expect(div.textContent).toContain("实时状态连接中断");
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(sources).toHaveLength(3);
    const reconnected = fixtureInventory(Date.now());
    reconnected.businessEventStream = true;
    reconnected.relayPools![0].revision = "4";
    reconnected.relayPools![0].name = "AP Pool Rev4";
    await act(async () => sources[2]!.emit(reconnected));
    expect(div.textContent).not.toContain("实时状态连接中断");

    const countBeforeHide = businessCall;
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(sources[2]!.closed).toBe(true);
    expect(sources).toHaveLength(3);
    expect(businessCall).toBe(countBeforeHide);

    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(businessCall).toBe(countBeforeHide);
    expect(sources).toHaveLength(4);
    const nodesNav = [...div.querySelectorAll("nav button")].find((b) => b.textContent?.includes("节点")) as HTMLButtonElement;
    await act(async () => nodesNav.click());
    const countBeforeLeave = businessCall;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(sources[3]!.closed).toBe(true);
    expect(businessCall).toBe(countBeforeLeave);
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("sends allowlisted RouteChange payloads when toggling a pooled route in RouteWorkspace", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const inv = fixtureInventory(now);
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const save = vi.fn(async () => true);

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RouteWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={save}
          latency={{ values: new Map(), now, busy: false, error: "", refresh: vi.fn(async () => {}) }}
          loadSpeeds={vi.fn(async () => ({ revision: "0", tests: [], channels: [] }))}
          active={false}
        />,
      );
    });

    const pooledBtn = [...div.querySelectorAll("button.gl-route-name")].find((b) => b.textContent === "Fixed Exit") as HTMLButtonElement;
    await act(async () => {
      pooledBtn.click();
    });
    expect(div.querySelector(".gl-inspector")?.textContent).toContain("AP Pool");
    expect(div.querySelector(".gl-inspector")?.textContent).toContain("36 ms");

    const disableBtn = [...div.querySelectorAll(".gl-inspector button")].find((b) => b.textContent === "停用线路") as HTMLButtonElement;
    await act(async () => {
      disableBtn.click();
    });
    expect(save).toHaveBeenCalledWith("routes", {
      id: "route-pooled",
      accountId: "acct-1",
      entryId: "entry-a",
      egressId: "landing-pooled",
      relayPoolId: "pool-ap",
      hideNative: false,
      enabled: false,
      expectedRevision: "9",
    });
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("groups direct and active pool corridors cleanly, clips wide titles, excludes unbound pools, and marks disabled/unavailable paths non-flowable", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const wideEntryName = "W".repeat(28);
  const widePoolName = "M".repeat(30);
  const entryNodes = Array.from({ length: 5 }, (_, i) => ({
    id: `entry-${i + 1}`,
    name: i === 0 ? wideEntryName : `Entry Node ${i + 1}`,
  }));
  const landingNodes = Array.from({ length: 3 }, (_, i) => ({
    id: `landing-${i + 1}`,
    name: `Exit Node ${i + 1}`,
  }));
  const inv: Inventory = {
    state: "owned",
    accounts: [],
    endpoints: [],
    nodes: [...entryNodes, { id: "relay-1", name: "Relay Core One" }, ...landingNodes],
    runtimes: [
      ...entryNodes.map((n) => ({
        id: n.id,
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        reportedAt: new Date(now - 5_000).toISOString(),
        peers: [],
      })),
      {
        id: "relay-1",
        certificateId: "a".repeat(64),
        role: "landing",
        revision: "3",
        appliedRevision: "3",
        runtimeReady: true,
        relayPoolCapable: true,
        reportedAt: new Date(now - 5_000).toISOString(),
        peers: [],
      },
      ...landingNodes.map((n) => ({
        id: n.id,
        certificateId: "b".repeat(64),
        role: "landing",
        revision: "4",
        appliedRevision: "4",
        runtimeReady: true,
        relayPoolCapable: true,
        reportedAt: new Date(now - 5_000).toISOString(),
        peers: [],
      })),
    ],
    relayPools: [
      {
        id: "pool-long",
        name: "synth-ap-relay-pool-2026",
        revision: "2",
        strategy: { expected: 1, maxRttMs: 500 },
        members: [
          {
            nodeId: "relay-1",
            certificateId: "a".repeat(64),
            ingressIpv4: "198.51.100.11",
            egressIpv4: "198.51.100.11",
            drained: false,
            nodeSuspended: false,
            runtimeReady: true,
          },
        ],
        routeIds: ["rt-pooled"],
        revocation: { pendingEntries: [], pendingLandings: [], complete: true },
      },
      {
        id: "pool-wide",
        name: widePoolName,
        revision: "123",
        strategy: { expected: 1, maxRttMs: 500 },
        members: [],
        routeIds: [],
        revocation: { pendingEntries: [], pendingLandings: [], complete: true },
      },
    ],
    routes: [
      // 5 two-hop routes across 2 direct exits with mixed states: 1 healthy, 2 no-sample, 1 unavailable, 1 disabled
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `rt-twohop-${i + 1}`,
        accountId: "acct-1",
        entryId: entryNodes[i].id,
        egressId: landingNodes[i % 2].id,
        port: 1080,
        enabled: i !== 4,
        hideNative: false,
        state: "verified",
      })),
      {
        id: "rt-pooled",
        accountId: "acct-1",
        entryId: entryNodes[4].id,
        egressId: landingNodes[2].id,
        relayPoolId: "pool-long",
        activeRelays: 1,
        activeRelayIds: ["relay-1"],
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
    ],
  };
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const latencies = new Map<string, RouteLatency>([
    [
      latencyKey("entry-1", "landing-1", 1080),
      { entryId: "entry-1", landingId: "landing-1", port: 1080, state: "ready", latencyMs: 3, samples: 3, checkedAt: new Date(now - 2_000).toISOString() },
    ],
    [
      latencyKey("entry-4", "landing-2", 1080),
      { entryId: "entry-4", landingId: "landing-2", port: 1080, state: "unavailable", samples: 0 },
    ],
  ]);

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });

    await openWorkspaceView(div, "拓扑图");
    const svg = div.querySelector("svg.gl-topology-svg") as SVGSVGElement;
    // 1 active bound pool corridor + 2 pure direct corridors; unbound pool-wide is excluded from active flow topology
    expect(svg.querySelectorAll('[data-corridor-kind="pool"]')).toHaveLength(1);
    expect(svg.querySelectorAll('[data-corridor-kind="direct"]')).toHaveLength(2);
    expect(svg.querySelector('[data-pool-id="pool-wide"]')).toBeNull();

    // Active pool name fits untruncated; wide entry name is truncated + clipPath-protected with full <title>
    const poolTitles = [...svg.querySelectorAll(".gl-topo-pool-group .gl-topo-card-title")];
    expect(poolTitles).toHaveLength(1);
    expect(poolTitles[0].textContent).toBe("synth-ap-relay-pool-2026");
    const wideEntryCard = svg.querySelector(`[data-node-kind="entry"][data-node-id="entry-1"]`) as SVGGElement;
    expect(wideEntryCard.querySelector("title")?.textContent).toBe(wideEntryName);
    expect(wideEntryCard.querySelector(".gl-topo-card-title")?.textContent?.endsWith("…")).toBe(true);
    expect(wideEntryCard.querySelector(".gl-topo-card-title")?.getAttribute("clip-path")).toMatch(/^url\(#/);

    // Disabled (entry-5 -> landing-1) and unavailable (entry-4 -> landing-2) direct paths are marked flowEligible=false with ZERO flow particles
    const disabledPath = svg.querySelector('[data-path-id="corridor-direct-landing-1-entry-5"]');
    expect(disabledPath?.getAttribute("data-flow-eligible")).toBe("false");
    expect(svg.querySelector('.gl-topo-flow-particle[data-path-id="corridor-direct-landing-1-entry-5"]')).toBeNull();
    const unavailablePath = svg.querySelector('[data-path-id="corridor-direct-landing-2-entry-4"]');
    expect(unavailablePath?.getAttribute("data-flow-eligible")).toBe("false");
    expect(svg.querySelector('.gl-topo-flow-particle[data-path-id="corridor-direct-landing-2-entry-4"]')).toBeNull();
    // Healthy verified direct path (entry-1 -> landing-1) IS flowEligible=true, with ZERO fake particles when no live traffic samples exist
    const healthyDirectPath = svg.querySelector('[data-path-id="corridor-direct-landing-1-entry-1"]');
    expect(healthyDirectPath?.getAttribute("data-flow-eligible")).toBe("true");
    expect(healthyDirectPath?.getAttribute("data-traffic-state")).toBe("unavailable");
    expect(svg.querySelector('.gl-topo-flow-particle[data-path-id="corridor-direct-landing-1-entry-1"]')).toBeNull();

    // Selecting Exit Node 1 shows all 3 direct routes cleanly in the focus card
    const exitOneCard = svg.querySelector('[data-node-kind="landing"][data-node-id="landing-1"]') as SVGGElement;
    await act(async () => {
      exitOneCard.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定出口：Exit Node 1");
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("双跳代理（3 条）");
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("disambiguates multiple two-hop grants sharing the same entry and landing across accounts without duplicating SVG entry cards", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const inv: Inventory = {
    state: "owned",
    accounts: [
      {
        account: { id: "acct-alpha", displayName: "Alpha Plan", desiredRevision: "2", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } },
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
      {
        account: { id: "acct-beta", displayName: "Beta Plan", desiredRevision: "3", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } },
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [],
    nodes: [
      { id: "e1", name: "Shared Entry" },
      { id: "l1", name: "Shared Exit" },
      { id: "l2", name: "Other Exit 2" },
      { id: "l3", name: "Other Exit 3" },
      { id: "l4", name: "Other Exit 4" },
    ],
    runtimes: [
      { id: "e1", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: ["l1"] },
      ...["l1", "l2", "l3", "l4"].map((id) => ({
        id,
        certificateId: "a".repeat(64),
        role: "landing",
        revision: "1",
        appliedRevision: "1",
        runtimeReady: true,
        reportedAt: "",
        peers: [],
      })),
    ],
    routes: [
      { id: "grant-alpha", accountId: "acct-alpha", entryId: "e1", egressId: "l1", port: 1080, enabled: true, hideNative: false, state: "verified" },
      { id: "grant-beta", accountId: "acct-beta", entryId: "e1", egressId: "l1", port: 1080, enabled: true, hideNative: false, state: "verified" },
      { id: "grant-3", accountId: "acct-alpha", entryId: "e1", egressId: "l2", port: 1080, enabled: true, hideNative: false, state: "verified" },
      { id: "grant-4", accountId: "acct-alpha", entryId: "e1", egressId: "l3", port: 1080, enabled: true, hideNative: false, state: "verified" },
      { id: "grant-5", accountId: "acct-alpha", entryId: "e1", egressId: "l4", port: 1080, enabled: true, hideNative: false, state: "verified" },
    ],
  };
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const latencies = new Map<string, RouteLatency>([
    [latencyKey("e1", "l1", 1080), { entryId: "e1", landingId: "l1", port: 1080, state: "ready", latencyMs: 5, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
  ]);

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });

    await openWorkspaceView(div, "拓扑图");
    const svg = div.querySelector("svg.gl-topology-svg") as SVGSVGElement;
    // Shared Exit direct corridor deduplicates the two grants onto 1 entry card & 1 path while showing both accounts in focus detail
    const sharedExitCard = svg.querySelector('[data-node-kind="landing"][data-node-id="l1"]') as SVGGElement;
    await act(async () => sharedExitCard.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const detail = div.querySelector(".gl-topology-focus-card")?.textContent ?? "";
    expect(detail).toContain("Alpha Plan");
    expect(detail).toContain("#grant-alpha");
    expect(detail).toContain("Beta Plan");
    expect(detail).toContain("#grant-beta");
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("separates multi-exit direct corridors and fixed-relay corridors cleanly and supports Escape selection reset", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const entryNodes = Array.from({ length: 10 }, (_, i) => ({ id: `me-${i + 1}`, name: `Multi Entry ${i + 1}` }));
  const landingNodes = Array.from({ length: 10 }, (_, i) => ({ id: `ml-${i + 1}`, name: `Multi Exit ${i + 1}` }));
  const inv: Inventory = {
    state: "owned",
    accounts: [
      {
        account: { id: "acct-alpha", displayName: "Alpha Plan", desiredRevision: "2", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } },
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
      {
        account: { id: "acct-beta", displayName: "Beta Plan", desiredRevision: "2", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } },
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [],
    nodes: [...entryNodes, { id: "legacy-core", name: "Legacy Core" }, ...landingNodes],
    runtimes: [
      ...entryNodes.map((n) => ({ id: n.id, role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
      { id: "legacy-core", role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] },
      ...landingNodes.map((n) => ({ id: n.id, role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
    ],
    routes: [
      ...entryNodes.map((e, i) => ({
        id: `m2h-${i + 1}`,
        accountId: "acct-alpha",
        entryId: e.id,
        egressId: landingNodes[i].id,
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      })),
      {
        id: "mleg-1",
        accountId: "acct-beta",
        entryId: entryNodes[0].id,
        egressId: landingNodes[0].id,
        relayId: "legacy-core",
        pendingLegacyCutover: true,
        port: 24001,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      {
        id: "mleg-2",
        accountId: "acct-alpha",
        entryId: entryNodes[1].id,
        egressId: landingNodes[1].id,
        relayId: "legacy-core",
        pendingLegacyCutover: true,
        port: 24001,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
    ],
  };
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const latencies = new Map<string, RouteLatency>(
    entryNodes.map((e, i) => [
      latencyKey(e.id, landingNodes[i].id, 24000),
      { entryId: e.id, landingId: landingNodes[i].id, port: 24000, state: "ready", latencyMs: 5 + i, samples: 3, checkedAt: new Date(now - 2_000).toISOString() },
    ]),
  );

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });

    await openWorkspaceView(div, "拓扑图");
    const svg = div.querySelector("svg.gl-topology-svg") as SVGSVGElement;
    // 1 fixed-relay corridor + 10 pure direct corridors, zero legacy-cutover elements shown
    expect(svg.querySelectorAll('[data-corridor-kind="fixed-relay"]')).toHaveLength(1);
    expect(svg.querySelectorAll('[data-corridor-kind="direct"]')).toHaveLength(10);
    expect(div.textContent).not.toContain("待迁移");

    // Clicking Multi Exit 1 shows its direct + fixed-relay arrival; clicking Legacy Core shows both Beta & Alpha routes
    const exitOne = svg.querySelector('[data-node-kind="landing"][data-node-id="ml-1"]') as SVGGElement;
    await act(async () => exitOne.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定出口：Multi Exit 1");

    const legacyHub = svg.querySelector('[data-node-kind="legacy-relay"][data-node-id="legacy-core"]') as SVGGElement;
    await act(async () => legacyHub.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const legacyCardText = div.querySelector(".gl-topology-focus-card")?.textContent ?? "";
    expect(legacyCardText).toContain("固定中转枢纽：Legacy Core");
    expect(legacyCardText).toContain("Beta Plan");
    expect(legacyCardText).toContain("mleg-1");
    expect(legacyCardText).toContain("Alpha Plan");
    expect(legacyCardText).toContain("mleg-2");

    // Escape clears selection cleanly
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(div.querySelector(".gl-topology-focus-card")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("highlights pooled, fixed-relay, and direct corridors via filter bar and shows full pool details on selection", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const entryNodes = Array.from({ length: 5 }, (_, i) => ({ id: `fe-${i + 1}`, name: `Focus Entry ${i + 1}` }));
  const inv: Inventory = {
    state: "owned",
    accounts: [],
    endpoints: [],
    nodes: [
      ...entryNodes,
      { id: "fr-ok", name: "Pool Member Ready" },
      { id: "fr-drain", name: "Pool Member Drained" },
      { id: "fr-leg-1", name: "Legacy Relay A" },
      { id: "fr-leg-2", name: "Legacy Relay B" },
      { id: "fl-1", name: "Shared Exit 1" },
      { id: "fl-2", name: "Legacy Exit 2" },
    ],
    runtimes: [
      ...entryNodes.map((n) => ({ id: n.id, role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
      ...["fr-ok", "fr-drain", "fr-leg-1", "fr-leg-2", "fl-1", "fl-2"].map((id) => ({
        id,
        certificateId: "a".repeat(64),
        role: "landing",
        revision: "2",
        appliedRevision: "2",
        runtimeReady: true,
        relayPoolCapable: true,
        reportedAt: "",
        peers: [],
      })),
    ],
    relayPools: [
      {
        id: "pool-alert",
        name: "Alerting Pool",
        revision: "3",
        strategy: { expected: 1, maxRttMs: 500 },
        routeIds: ["rt-pool-healthy"],
        revocation: { pendingEntries: ["fe-1"], pendingLandings: [], complete: false },
        members: [
          { nodeId: "fr-ok", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true },
          { nodeId: "fr-drain", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.2", egressIpv4: "198.51.100.2", drained: true, drainReason: "window", nodeSuspended: false, runtimeReady: true },
        ],
      },
    ],
    observatoryPaths: [
      {
        entryId: "fe-1",
        grantId: "rt-pool-healthy",
        poolId: "pool-alert",
        relayNodeId: "fr-ok",
        egressId: "fl-1",
        outboundTag: "pool-alert:fr-ok",
        alive: true,
        delayMs: 25,
        allSamples: 3,
        failedSamples: 0,
        sampledAt: new Date(now - 2_000).toISOString(),
      },
    ],
    routes: [
      ...entryNodes.map((e, i) => ({
        id: `f2h-${i + 1}`,
        accountId: "acct-1",
        entryId: e.id,
        egressId: "fl-1",
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      })),
      {
        id: "rt-pool-healthy",
        accountId: "acct-1",
        entryId: "fe-1",
        egressId: "fl-1",
        relayPoolId: "pool-alert",
        activeRelays: 1,
        activeRelayIds: ["fr-ok"],
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      { id: "fleg-1", accountId: "acct-1", entryId: "fe-1", egressId: "fl-2", relayId: "fr-leg-1", port: 24001, enabled: true, hideNative: false, state: "verified" },
      { id: "fleg-2", accountId: "acct-1", entryId: "fe-1", egressId: "fl-2", relayId: "fr-leg-2", port: 24001, enabled: true, hideNative: false, state: "verified" },
    ],
  };
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const latencies = new Map<string, RouteLatency>([
    [latencyKey("fe-1", "fl-1", 24000), { entryId: "fe-1", landingId: "fl-1", port: 24000, state: "ready", latencyMs: 11, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
    [latencyKey("fe-2", "fl-1", 24000), { entryId: "fe-2", landingId: "fl-1", port: 24000, state: "ready", latencyMs: 140, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
    [latencyKey("fe-3", "fl-1", 24000), { entryId: "fe-3", landingId: "fl-1", port: 24000, state: "unreachable", samples: 0, checkedAt: new Date(now - 2_000).toISOString() }],
    [latencyKey("fe-5", "fl-1", 24000), { entryId: "fe-5", landingId: "fl-1", port: 24000, state: "unavailable", samples: 0 }],
  ]);

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });

    await openWorkspaceView(div, "拓扑图");
    const svg = div.querySelector("svg.gl-topology-svg") as SVGSVGElement;

    // 1 active pool + 2 distinct fixed-relay corridors + 1 direct corridor
    expect(svg.querySelectorAll('[data-corridor-kind="pool"]')).toHaveLength(1);
    expect(svg.querySelectorAll('[data-corridor-kind="fixed-relay"]')).toHaveLength(2);
    expect(svg.querySelectorAll('[data-corridor-kind="direct"]')).toHaveLength(1);

    // Filter to pooled highlights Alerting Pool and dims fixed-relay paths
    const pooledBtn = [...div.querySelectorAll('.gl-corridor-filters button')].find((b) =>
      b.textContent?.includes("三跳代理"),
    ) as HTMLButtonElement;
    await act(async () => pooledBtn.click());
    expect(svg.querySelector('[data-path-kind="relay"]')?.getAttribute("data-dimmed")).toBe("true");
    expect(svg.querySelector('[data-path-kind="pooled"]')?.getAttribute("data-dimmed")).toBeNull();

    // Selecting Alerting Pool shows its member count, bound route count, and 25ms probe result
    const poolGroup = svg.querySelector('.gl-topo-pool-group[data-pool-id="pool-alert"]') as SVGGElement;
    expect(poolGroup).not.toBeNull();
    expect(poolGroup.textContent).toContain("1/2 成员可用");
    expect(poolGroup.textContent).toContain("25ms");
    const poolTrigger = poolGroup.querySelector('[role="button"]') as SVGGElement;
    await act(async () => poolTrigger.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const poolDetail = div.querySelector(".gl-topology-focus-card")?.textContent ?? "";
    expect(poolDetail).toContain("中转池：Alerting Pool");
    expect(poolDetail).toContain("绑定 1 条三跳代理");
    expect(poolDetail).toContain("成员已排空");
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("renders multi-relay bipartite mesh as separate readable fixed-relay corridors selectable via keyboard", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const entryNodes = ["e1", "e2", "e3"].map((id, i) => ({ id, name: `Mesh Entry ${i + 1}` }));
  const relayNodes = ["r1", "r2", "r3"].map((id, i) => ({ id, name: `Legacy Relay ${i + 1}` }));
  const landingNode = { id: "l1", name: "Mesh Exit 1" };
  const inv: Inventory = {
    state: "owned",
    accounts: [],
    endpoints: [],
    nodes: [...entryNodes, ...relayNodes, landingNode],
    runtimes: [
      ...entryNodes.map((n) => ({ id: n.id, role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
      ...relayNodes.map((n) => ({ id: n.id, role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
      { id: landingNode.id, role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] },
    ],
    routes: entryNodes.flatMap((e) =>
      relayNodes.map((r) => ({
        id: `mesh-${e.id}-${r.id}`,
        accountId: "acct-1",
        entryId: e.id,
        egressId: landingNode.id,
        relayId: r.id,
        port: 24001,
        enabled: true,
        hideNative: false,
        state: "verified",
      })),
    ),
  };
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: new Map(), now, error: "" }}
        />,
      );
    });

    await openWorkspaceView(div, "拓扑图");
    const svg = div.querySelector("svg.gl-topology-svg") as SVGSVGElement;
    const hubs = [...svg.querySelectorAll('[data-node-kind="legacy-relay"]')] as SVGGElement[];
    expect(hubs).toHaveLength(3);
    await act(async () => {
      hubs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定中转枢纽：Legacy Relay 1");
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定中转线路（3 条）");
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("defaults to plain-language RouteOverview, omits unused target pools from active groups, expands honest details, and jumps to topology/manage", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const entryNodes = Array.from({ length: 16 }, (_, i) => ({ id: `ov-e${i + 1}`, name: `入口 ${i + 1}` }));
  const landings = [
    { id: "ov-hk", name: "模拟香港出口" },
    { id: "ov-la", name: "模拟美西 LA 出口" },
    { id: "ov-sjc", name: "模拟美西 SJC 出口" },
    { id: "ov-jp", name: "模拟日本出口" },
    { id: "ov-sg", name: "模拟新加坡出口" },
    { id: "ov-tw", name: "模拟台湾出口" },
  ];
  const inv: Inventory = {
    state: "owned",
    accounts: [],
    endpoints: [],
    nodes: [...entryNodes, ...landings],
    runtimes: [
      ...entryNodes.map((n) => ({ id: n.id, role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
      ...landings.map((l) => ({ id: l.id, certificateId: "a".repeat(64), role: "landing", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
    ],
    relayPools: [
      {
        id: "hk-pool",
        name: "香港迁移中转池",
        revision: "1",
        strategy: { expected: 1, maxRttMs: 500 },
        routeIds: [],
        members: [{ nodeId: "ov-hk", certificateId: "a".repeat(64), ingressIpv6: "2001:db8::1", egressIpv6: "2001:db8::1", drained: false, nodeSuspended: false, runtimeReady: true }],
      },
    ],
    routes: [
      ...entryNodes.map((e, i) => ({
        id: `ov-2h-${i + 1}`,
        accountId: "acct-1",
        entryId: e.id,
        egressId: i < 7 ? "ov-hk" : i < 13 ? "ov-la" : "ov-sjc",
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      })),
      ...entryNodes.slice(0, 6).flatMap((e, ei) =>
        ["ov-jp", "ov-sg", "ov-tw"].map((lid, li) => ({
          id: `ov-leg-${ei + 1}-${li + 1}`,
          accountId: "acct-1",
          entryId: e.id,
          egressId: lid,
          relayId: "ov-hk",
          pendingRelayPoolId: "hk-pool",
          pendingLegacyCutover: true,
          port: 24001,
          enabled: true,
          hideNative: false,
          state: "verified",
        })),
      ),
    ],
  };
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const latencies = new Map<string, RouteLatency>(
    entryNodes.slice(0, 15).map((e, i) => {
      const lid = i < 7 ? "ov-hk" : i < 13 ? "ov-la" : "ov-sjc";
      return [
        latencyKey(e.id, lid, 24000),
        { entryId: e.id, landingId: lid, port: 24000, state: "ready", latencyMs: 12 + i * 2, samples: 3, checkedAt: new Date(now - 2_000).toISOString() },
      ];
    }),
  );

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });

    // Default screen shows RouteOverview (no complex SVG map or admin pool cards upfront)
    expect(div.querySelector('section[aria-label="线路概览"]')).not.toBeNull();
    expect(div.querySelector("svg.gl-topology-svg")).toBeNull();
    expect(div.querySelector('section[aria-label="中转池列表"]')).toBeNull();

    // Dedicated "已配置中转池" section shows 1 compact card for the waiting-cutover Hong Kong pool
    // while the lower route-groups grid shows 3 direct fixed-exit cards + 1 legacy relay card (no duplicate pool card, total stays 34).
    const poolsSection = div.querySelector('section[aria-label="已配置中转池"]') as HTMLElement;
    expect(poolsSection).not.toBeNull();
    const configuredPoolCards = [...poolsSection.querySelectorAll('.gl-overview-card[data-group-kind="pooled"]')];
    expect(configuredPoolCards).toHaveLength(1);
    expect(configuredPoolCards[0].textContent).toContain("香港迁移中转池");
    expect(configuredPoolCards[0].textContent).toContain("等待线路切换");
    expect(configuredPoolCards[0].textContent).toContain("1 个中转节点可用 · 0 条线路已切换 · 18 条待切换");
    expect(configuredPoolCards[0].textContent).toContain("待切换线路（尚未接入此池）：6 个入口 → 原固定中转 →");
    for (const destination of ["模拟日本出口", "模拟新加坡出口", "模拟台湾出口"]) {
      expect(configuredPoolCards[0].textContent).toContain(destination + " 6 条");
    }
    expect(configuredPoolCards[0].textContent).toContain("查看待切换线路");
    // Expanding "查看待切换线路" reveals unified "来源 → 原中转 → 出口" rows + honest next step inline in RouteOverview
    await act(async () => (configuredPoolCards[0].querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(configuredPoolCards[0].textContent).toContain("待切换线路（18 条 · 尚未接入此池）");
    expect(configuredPoolCards[0].textContent).toContain("去往 模拟日本出口（6 条）");
    expect(configuredPoolCards[0].textContent).toContain("原中转 模拟香港出口");
    expect(configuredPoolCards[0].textContent).toContain("未接入此池");
    expect(configuredPoolCards[0].textContent).toContain("核对待切换的入口和固定出口");
    expect(configuredPoolCards[0].textContent).toContain("查看切换准备");
    expect(div.querySelector('section[aria-label="中转池列表"]')).toBeNull();
    // Collapse back before testing lower cards
    await act(async () => (configuredPoolCards[0].querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());

    const routeGridCards = [...div.querySelectorAll(".gl-route-overview-grid .gl-overview-card")];
    expect(routeGridCards).toHaveLength(4);
    expect(div.querySelectorAll('.gl-overview-card[data-group-kind="direct"]')).toHaveLength(3);
    expect(div.querySelectorAll('.gl-overview-card[data-group-kind="pooled"]')).toHaveLength(1);
    expect(div.querySelectorAll('.gl-overview-card[data-group-kind="legacy"]')).toHaveLength(1);

    // Direct exit with an unprobed route reports honest "待测" status instead of fabricating health
    const sjcCard = routeGridCards[2];
    expect(sjcCard.textContent).toContain("模拟美西 SJC 出口");
    expect(sjcCard.textContent).toContain("3 条");
    expect(sjcCard.textContent).toContain("待测");
    await act(async () => (sjcCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(sjcCard.textContent).toContain("待测（尚无采样）");

    // Clicking "在拓扑图中查看" opens Topology view with that fixed landing pre-selected AND moves keyboard focus to its heading
    const openTopoFromCard = [...sjcCard.querySelectorAll("button")].find((b) => b.textContent?.includes("在拓扑图中查看")) as HTMLButtonElement;
    await act(async () => openTopoFromCard.click());
    expect(div.querySelector("svg.gl-topology-svg")).not.toBeNull();
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定出口：模拟美西 SJC 出口");
    expect(document.activeElement?.tagName).toBe("H3");
    expect(document.activeElement?.textContent).toContain("固定出口：模拟美西 SJC 出口");

    // Returning to Overview and manually clicking the top-bar "拓扑图" tab does NOT replay the previous focusRequest
    await openWorkspaceView(div, "线路概览");
    await openWorkspaceView(div, "拓扑图");
    expect(div.querySelector(".gl-topology-focus-card")).toBeNull();

    // Return to Overview, inspect legacy relay card destinations & honest no-RTT copy, then jump straight to Cutover management with focus moved
    await openWorkspaceView(div, "线路概览");
    const legacyCard = div.querySelector('.gl-overview-card[data-group-kind="legacy"]') as HTMLElement;
    expect(legacyCard.textContent).toContain("经 模拟香港出口 中转");
    expect(legacyCard.textContent).toContain("18 条");
    expect(legacyCard.textContent).toContain("模拟日本出口 6 条");
    expect(legacyCard.textContent).toContain("模拟新加坡出口 6 条");
    expect(legacyCard.textContent).toContain("模拟台湾出口 6 条");
    expect(legacyCard.textContent).toContain("香港迁移中转池");
    await act(async () => (legacyCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(legacyCard.textContent).toContain("无独立 RTT");
    const openCutoverFromCard = [...legacyCard.querySelectorAll("button")].find((b) => b.textContent?.includes("前往高级管理切换")) as HTMLButtonElement;
    await act(async () => openCutoverFromCard.click());
    expect(div.querySelector('section[aria-label="端口 24000 切窗与旧三跳迁移"]')).not.toBeNull();
    expect(document.activeElement?.tagName).toBe("BUTTON");
    expect(document.activeElement?.textContent).toContain("端口 24000 切窗与迁移");

    // Re-render with an active admitted pooled route coexisting with the 18 pending legacy routes on the SAME pool
    const coexInv: Inventory = {
      ...inv,
      observatoryPaths: [
        {
          entryId: "ov-e1",
          grantId: "ov-pooled-1",
          poolId: "hk-pool",
          relayNodeId: "ov-hk",
          egressId: "ov-jp",
          outboundTag: "hk-pool:ov-hk",
          alive: true,
          delayMs: 28,
          allSamples: 3,
          failedSamples: 0,
          sampledAt: new Date(now - 2_000).toISOString(),
        },
      ],
      routes: [
        ...inv.routes,
        {
          id: "ov-pooled-1",
          accountId: "acct-1",
          entryId: "ov-e1",
          egressId: "ov-jp",
          relayPoolId: "hk-pool",
          activeRelays: 1,
          activeRelayIds: ["ov-hk"],
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
      ],
    };
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={coexInv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });
    await openWorkspaceView(div, "线路概览");
    // Coexisting active route + 18 pending cutovers renders ONCE in "已配置中转池" (no duplicate card in lower grid!)
    const allPooledCards = [...div.querySelectorAll('.gl-overview-card[data-group-kind="pooled"]')];
    expect(allPooledCards).toHaveLength(1);
    const pooledCard = allPooledCards[0] as HTMLElement;
    expect(pooledCard.textContent).toContain("香港迁移中转池");
    expect(pooledCard.textContent).toContain("1 条线路已绑定");
    expect(pooledCard.textContent).toContain("18 条待切换");
    expect(pooledCard.textContent).toContain("28ms");
    expect(pooledCard.textContent).toContain("去往 模拟日本出口 1 条");
    expect(pooledCard.textContent).toContain("查看线路");
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("renders readiness states ahead of probe RTT, distinguishes admitted pool candidates from online members, and avoids IPv4 split double counting in overview", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const inv: Inventory = {
    state: "owned",
    accounts: [],
    endpoints: [],
    nodes: [
      { id: "e1", name: "Entry One" },
      { id: "e2", name: "Entry Two" },
      { id: "r-ok", name: "Relay Compat" },
      { id: "r-bad", name: "Relay Incompat" },
      { id: "r-leg", name: "Legacy Hop" },
      { id: "l-main", name: "Primary Exit" },
      { id: "l-v4", name: "IPv4 Split Exit" },
      { id: "l-pool", name: "Pool Exit" },
      { id: "l-leg", name: "Legacy Exit" },
    ],
    runtimes: [
      { id: "e1", role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
      { id: "e2", role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
      ...["r-ok", "r-bad", "r-leg", "l-main", "l-v4", "l-pool", "l-leg"].map((id) => ({
        id,
        certificateId: "a".repeat(64),
        role: "landing",
        revision: "2",
        appliedRevision: "2",
        runtimeReady: true,
        relayPoolCapable: true,
        reportedAt: "",
        peers: [],
      })),
    ],
    relayPools: [
      {
        id: "pool-compat",
        name: "Compat Pool",
        revision: "1",
        strategy: { expected: 1, maxRttMs: 500 },
        routeIds: ["rt-pool-ok", "rt-pool-susp"],
        members: [
          { nodeId: "r-ok", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true },
          { nodeId: "r-bad", certificateId: "a".repeat(64), ingressIpv6: "2001:db8::99", egressIpv6: "2001:db8::99", drained: false, nodeSuspended: false, runtimeReady: true },
        ],
      },
      {
        id: "pool-empty-cand",
        name: "Zero Candidate Pool",
        revision: "1",
        strategy: { expected: 1, maxRttMs: 500 },
        routeIds: ["rt-pool-blocked"],
        members: [
          { nodeId: "r-bad", certificateId: "a".repeat(64), ingressIpv6: "2001:db8::99", egressIpv6: "2001:db8::99", drained: false, nodeSuspended: false, runtimeReady: true },
        ],
      },
    ],
    observatoryPaths: [
      {
        entryId: "e1",
        grantId: "rt-pool-ok",
        poolId: "pool-compat",
        relayNodeId: "r-ok",
        egressId: "l-pool",
        outboundTag: "pool-compat:r-ok",
        alive: true,
        delayMs: 32,
        allSamples: 3,
        failedSamples: 0,
        sampledAt: new Date(now - 2_000).toISOString(),
      },
      {
        entryId: "e2",
        grantId: "rt-pool-susp",
        poolId: "pool-compat",
        relayNodeId: "r-ok",
        egressId: "l-pool",
        outboundTag: "pool-compat:r-ok",
        alive: true,
        delayMs: 14,
        allSamples: 3,
        failedSamples: 0,
        sampledAt: new Date(now - 2_000).toISOString(),
      },
    ],
    routes: [
      { id: "rt-quota", accountId: "a-quota", entryId: "e1", egressId: "l-main", port: 24000, enabled: true, hideNative: false, state: "policy-disabled" },
      { id: "rt-split", accountId: "a-ok", entryId: "e2", egressId: "l-main", ipv4EgressId: "l-v4", port: 24000, ipv4Port: 24000, enabled: true, hideNative: false, state: "verified" },
      { id: "rt-pool-ok", accountId: "a-ok", entryId: "e1", egressId: "l-pool", relayPoolId: "pool-compat", activeRelays: 1, activeRelayIds: ["r-ok"], port: 24000, enabled: true, hideNative: false, state: "verified" },
      { id: "rt-pool-susp", accountId: "a-ok", entryId: "e2", egressId: "l-pool", relayPoolId: "pool-compat", activeRelays: 1, activeRelayIds: ["r-ok"], port: 24000, enabled: true, hideNative: false, state: "temporarily-suspended" },
      { id: "rt-pool-blocked", accountId: "a-ok", entryId: "e1", egressId: "l-pool", relayPoolId: "pool-empty-cand", activeRelays: 0, activeRelayIds: [], port: 24000, enabled: true, hideNative: false, state: "unverified" },
      { id: "rt-leg-unv", accountId: "a-ok", entryId: "e1", egressId: "l-leg", relayId: "r-leg", port: 24001, enabled: true, hideNative: false, state: "unverified" },
    ],
  };
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const latencies = new Map<string, RouteLatency>([
    [latencyKey("e1", "l-main", 24000), { entryId: "e1", landingId: "l-main", port: 24000, state: "ready", latencyMs: 10, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
    [latencyKey("e2", "l-main", 24000), { entryId: "e2", landingId: "l-main", port: 24000, state: "ready", latencyMs: 26, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
    [latencyKey("e2", "l-v4", 24000), { entryId: "e2", landingId: "l-v4", port: 24000, state: "ready", latencyMs: 34, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
  ]);

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });

    // Summary deduplicates cross-exit IPv4 split grant (6 unique routes, 1 split path)
    const headCopy = div.querySelector('[aria-label="各类型代理数量"]')?.textContent ?? "";
    expect(headCopy).toContain("当前 6 条转发线路（含 1 条跨出口 IPv4 分流路径）");
    expect(headCopy).toContain("双跳 2 条 · 三跳（经池）3 条 · 固定中转 1 条");

    // Quota policy-disabled route is NOT counted as healthy despite shared peer 10ms RTT
    const primaryCard = [...div.querySelectorAll('.gl-overview-card[data-group-kind="direct"]')].find((c) =>
      c.textContent?.includes("Primary Exit"),
    ) as HTMLElement;
    expect(primaryCard.textContent).toContain("策略停用 1");
    expect(primaryCard.textContent).not.toContain("全部正常");
    expect(primaryCard.textContent).not.toContain("10–26ms");
    await act(async () => (primaryCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(primaryCard.textContent).toContain("策略停用（额度/计划受限）");

    // Split exit card explicitly labels IPv4 split traffic
    const splitCard = [...div.querySelectorAll('.gl-overview-card[data-group-kind="direct"]')].find((c) =>
      c.textContent?.includes("IPv4 Split Exit"),
    ) as HTMLElement;
    expect(splitCard.textContent).toContain("1 条分流");

    // Pool card shows ONE concise status badge + counts (ignoring suspended route 14ms) and when expanded distinguishes used vs unused members in plain language
    const compatPoolCard = [...div.querySelectorAll('.gl-overview-card[data-group-kind="pooled"]')].find((c) =>
      c.textContent?.includes("Compat Pool"),
    ) as HTMLElement;
    expect(compatPoolCard.textContent).toContain("有线路需要处理");
    expect(compatPoolCard.textContent).toContain("2 个中转节点可用 · 2 条线路已绑定");
    expect(compatPoolCard.textContent).toContain("去往 Pool Exit 2 条");
    expect(compatPoolCard.textContent).not.toContain("14ms");
    expect(compatPoolCard.textContent).toContain("查看线路");
    await act(async () => (compatPoolCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(compatPoolCard.textContent).toContain("Relay Compat");
    expect(compatPoolCard.textContent).toContain("可用 · 可供已接入线路选择");
    expect(compatPoolCard.textContent).toContain("在线 · 当前线路未选为候选");
    expect(compatPoolCard.textContent).toContain("1 条线路处于临时暂停状态");

    // Zero-candidate pool with an online incompatible member shows factual status, counts, and inline reason on "查看原因" (with technical diagnosis folded into details)
    const blockedPoolCard = [...div.querySelectorAll('.gl-overview-card[data-group-kind="pooled"]')].find((c) =>
      c.textContent?.includes("Zero Candidate Pool"),
    ) as HTMLElement;
    expect(blockedPoolCard.textContent).toContain("暂无可用中转");
    expect(blockedPoolCard.textContent).toContain("1 个中转节点可用 · 1 条线路没有可用中转");
    expect(blockedPoolCard.textContent).toContain("查看原因");
    await act(async () => (blockedPoolCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(blockedPoolCard.textContent).toContain("1 条线路没有可用中转（已阻断，不会改走直连）");
    expect(blockedPoolCard.querySelector("details.gl-overview-tech-details")?.textContent).toContain("排查参考");

    // Legacy unverified grant with all 3 hosts ready shows 待核验 (NOT 运行中 and NOT unproven "尚未生效")
    const legacyCard = div.querySelector('.gl-overview-card[data-group-kind="legacy"]') as HTMLElement;
    expect(legacyCard.textContent).toContain("待核验 1");
    expect(legacyCard.textContent).not.toContain("按原固定中转运行中");
    await act(async () => (legacyCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(legacyCard.textContent).toContain("待核验");
    expect(legacyCard.textContent).not.toContain("尚未生效");

    // Existing route whose host/receipt later drops (state="unverified" + probe="unavailable") reports 节点离线 / 未就绪
    const droppedInv: Inventory = {
      ...inv,
      routes: [
        { id: "rt-dropped", accountId: "a-ok", entryId: "e1", egressId: "l-main", port: 24000, enabled: true, hideNative: false, state: "unverified" },
      ],
    };
    const droppedLat = new Map<string, RouteLatency>([
      [latencyKey("e1", "l-main", 24000), { entryId: "e1", landingId: "l-main", port: 24000, state: "unavailable", samples: 0 }],
    ]);
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={droppedInv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: droppedLat, now, error: "" }}
        />,
      );
    });
    const droppedCard = div.querySelector('.gl-overview-card[data-group-kind="direct"]') as HTMLElement;
    expect(droppedCard.textContent).toContain("节点未就绪或探活不可用 1");
    expect(droppedCard.textContent).not.toContain("待核验");
    await act(async () => (droppedCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(droppedCard.textContent).toContain("节点离线 / 未就绪");
    expect(droppedCard.textContent).not.toContain("尚未生效");
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("renders 3/2/2 direct exits as three separate corridors, highlights selected exit via keyboard Enter, and restores all on clear", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const entryNodes = Array.from({ length: 7 }, (_, i) => ({ id: `t3-e${i + 1}`, name: `Track Entry ${i + 1}` }));
  const landingNodes = [
    { id: "t3-a", name: "Exit A" },
    { id: "t3-b", name: "Exit B" },
    { id: "t3-c", name: "Exit C" },
  ];
  const inv: Inventory = {
    state: "owned",
    accounts: [],
    endpoints: [],
    nodes: [...entryNodes, ...landingNodes],
    runtimes: [
      ...entryNodes.map((n) => ({ id: n.id, role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
      ...landingNodes.map((n) => ({ id: n.id, certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
    ],
    routes: entryNodes.map((e, i) => ({
      id: `t3-r${i + 1}`,
      accountId: "acct-1",
      entryId: e.id,
      egressId: i < 3 ? "t3-a" : i < 5 ? "t3-b" : "t3-c",
      port: 24000,
      enabled: true,
      hideNative: false,
      state: "verified",
    })),
  };
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const latencies = new Map<string, RouteLatency>(
    inv.routes.map((r, i) => [
      latencyKey(r.entryId, r.egressId, r.port),
      { entryId: r.entryId, landingId: r.egressId, port: r.port, state: "ready", latencyMs: 10 + i * 2, samples: 3, checkedAt: new Date(now - 2_000).toISOString() },
    ]),
  );

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });
    await openWorkspaceView(div, "拓扑图");

    const svg = div.querySelector("svg.gl-topology-svg") as SVGSVGElement;
    // 3 direct exit corridors (Exit A 3, Exit B 2, Exit C 2)
    expect(svg.querySelectorAll('[data-corridor-kind="direct"]')).toHaveLength(3);

    // Keyboard Enter on Exit A highlights Exit A paths and dims Exit B/C
    const exitACard = svg.querySelector('[data-node-kind="landing"][data-node-id="t3-a"]') as SVGGElement;
    expect(exitACard).not.toBeNull();
    await act(async () => {
      exitACard.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定出口：Exit A");
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("双跳代理（3 条）");
    expect(svg.querySelector('[data-node-kind="landing"][data-node-id="t3-b"]')?.getAttribute("data-dimmed")).toBe("true");

    // Clearing selection restores all 3 corridors un-dimmed
    const clearBtn = [...div.querySelectorAll("button")].find((b) => b.textContent?.includes("恢复查看全部")) as HTMLButtonElement;
    await act(async () => clearBtn.click());
    expect(div.querySelector(".gl-topology-focus-card")).toBeNull();
    expect(svg.querySelector('[data-node-kind="landing"][data-node-id="t3-b"]')?.getAttribute("data-dimmed")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("drags eligible landings and legacy relays into existing pools as editable drafts, enforces duplicate/cancel/read-only guards, and offers keyboard/touch add", async () => {
  const now = Date.parse("2026-11-29T00:00:00Z");
  const makePointer = (type: string, init: { pointerId?: number; button?: number; clientX?: number; clientY?: number }) => {
    if (typeof PointerEvent !== "undefined") {
      return new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, ...init });
    }
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: init.clientX ?? 0, clientY: init.clientY ?? 0 });
    Object.defineProperty(ev, "pointerId", { value: init.pointerId ?? 1 });
    return ev;
  };
  const inv: Inventory = {
    state: "owned",
    accounts: [
      {
        account: { id: "acct-1", displayName: "Demo", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } },
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [],
    nodes: [
      { id: "d-entry", name: "入口 A" },
      { id: "d-hk", name: "模拟香港中转" },
      { id: "d-la", name: "模拟美西 LA" },
      { id: "d-jp", name: "模拟日本出口" },
      { id: "d-nocert", name: "无证书落地" },
    ],
    runtimes: [
      { id: "d-entry", role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
      { id: "d-hk", certificateId: "1".repeat(64), role: "landing", revision: "3", appliedRevision: "3", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.11", publicIpv6: "2001:db8::11", reportedAt: "", peers: [] },
      { id: "d-la", certificateId: "2".repeat(64), role: "landing", revision: "3", appliedRevision: "3", runtimeReady: true, relayPoolCapable: true, egressIp: "203.0.113.12", reportedAt: "", peers: [] },
      { id: "d-jp", certificateId: "3".repeat(64), role: "landing", revision: "3", appliedRevision: "3", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.13", publicIpv6: "2001:db8::13", reportedAt: "", peers: [] },
      { id: "d-nocert", role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] },
    ],
    relayPools: [
      {
        id: "pool-hk",
        name: "香港迁移池",
        revision: "5",
        strategy: { expected: 1, maxRttMs: 501, tolerance: 0.055 },
        routeIds: ["r-pool-hk"],
        members: [
          { nodeId: "d-hk", certificateId: "1".repeat(64), ingressIpv4: "198.51.100.11", egressIpv4: "198.51.100.11", drained: false, nodeSuspended: false, runtimeReady: true },
        ],
      },
      {
        id: "pool-ap",
        name: "亚太备用池",
        revision: "2",
        strategy: { expected: 1, maxRttMs: 500 },
        routeIds: ["r-pool-ap"],
        members: [
          { nodeId: "d-jp", certificateId: "3".repeat(64), ingressIpv4: "198.51.100.13", egressIpv4: "198.51.100.13", drained: false, nodeSuspended: false, runtimeReady: true },
        ],
      },
    ],
    routes: [
      { id: "r-2h-la", accountId: "acct-1", entryId: "d-entry", egressId: "d-la", port: 24000, enabled: true, hideNative: false, state: "verified" },
      { id: "r-2h-nc", accountId: "acct-1", entryId: "d-entry", egressId: "d-nocert", port: 24000, enabled: true, hideNative: false, state: "verified" },
      { id: "r-pool-hk", accountId: "acct-1", entryId: "d-entry", egressId: "d-jp", relayPoolId: "pool-hk", activeRelays: 1, activeRelayIds: ["d-hk"], port: 24000, enabled: true, hideNative: false, state: "verified" },
      { id: "r-pool-ap", accountId: "acct-1", entryId: "d-entry", egressId: "d-la", relayPoolId: "pool-ap", activeRelays: 1, activeRelayIds: ["d-jp"], port: 24000, enabled: true, hideNative: false, state: "verified" },
      { id: "r-leg", accountId: "acct-1", entryId: "d-entry", egressId: "d-jp", relayId: "d-hk", port: 24001, enabled: true, hideNative: false, state: "verified" },
    ],
  };
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const save = vi.fn(async () => true);

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          defaultView="topology"
          relayHostAddresses={new Map([["d-la", { ipv4: ["198.51.100.12"], ipv6: ["2001:db8::12"] }]])}
          save={save}
          latency={{ values: new Map(), now, error: "" }}
        />,
      );
    });

    const svg = div.querySelector("svg.gl-topology-svg") as SVGSVGElement;
    const vb = (svg.getAttribute("viewBox") ?? "0 0 1000 500").split(" ").map(Number);
    const [vbW, vbH] = [vb[2], vb[3]];
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: vbW,
      height: vbH,
      right: vbW,
      bottom: vbH,
      toJSON: () => ({}),
    } as DOMRect);

    const poolCenter = (poolId: string) => {
      const box = svg.querySelector(`[data-pool-id="${poolId}"] .gl-topo-pool-box`) as SVGRectElement;
      return {
        x: Number(box.getAttribute("x")) + Number(box.getAttribute("width")) / 2,
        y: Number(box.getAttribute("y")) + Number(box.getAttribute("height")) / 2,
      };
    };

    // Uncertified landing has no drag handle; eligible landing & legacy relay do
    expect(svg.querySelector('[data-drag-handle="landing"][data-node-id="d-nocert"]')).toBeNull();
    const laHandle = svg.querySelector('[data-drag-handle="landing"][data-node-id="d-la"]') as SVGGElement;
    const legacyHandle = svg.querySelector('[data-drag-handle="legacy-relay"][data-node-id="d-hk"]') as SVGGElement;
    expect(laHandle).not.toBeNull();
    expect(legacyHandle).not.toBeNull();

    // 1. Normal card click still selects the landing node without swallowing click
    const laCard = svg.querySelector('[data-node-kind="landing"][data-node-id="d-la"]') as SVGGElement;
    await act(async () => {
      laCard.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定出口：模拟美西 LA");

    // 2. Micro-movement (< 6px) on handle does NOT activate drag or open editor
    await act(async () => {
      laHandle.dispatchEvent(makePointer("pointerdown", { clientX: 800, clientY: 120 }));
      window.dispatchEvent(makePointer("pointermove", { clientX: 803, clientY: 122 }));
      window.dispatchEvent(makePointer("pointerup", { clientX: 803, clientY: 122 }));
    });
    expect(document.querySelector('[data-draft-append-node]')).toBeNull();
    expect(save).not.toHaveBeenCalled();

    // 3. Dropping outside any pool or pressing Escape cancels cleanly with 0 saves
    await act(async () => {
      laHandle.dispatchEvent(makePointer("pointerdown", { clientX: 800, clientY: 120 }));
      window.dispatchEvent(makePointer("pointermove", { clientX: 20, clientY: 20 }));
      window.dispatchEvent(makePointer("pointerup", { clientX: 20, clientY: 20 }));
    });
    expect(document.querySelector('[data-draft-append-node]')).toBeNull();
    await act(async () => {
      laHandle.dispatchEvent(makePointer("pointerdown", { clientX: 800, clientY: 120 }));
      window.dispatchEvent(makePointer("pointermove", { clientX: poolCenter("pool-hk").x, clientY: poolCenter("pool-hk").y }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(svg.querySelector('[data-drag-overlay="true"]')).toBeNull();
    expect(save).not.toHaveBeenCalled();

    // 3b. Releasing over a pool that is scrolled outside the visible clipped canvas viewport does NOT drop or open draft
    const canvasEl = div.querySelector(".gl-topology-canvas") as HTMLDivElement;
    const hkCenterForClip = poolCenter("pool-hk");
    const canvasSpy = vi.spyOn(canvasEl, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: hkCenterForClip.y + 40,
      left: 0,
      top: hkCenterForClip.y + 40,
      width: vbW,
      height: 220,
      right: vbW,
      bottom: hkCenterForClip.y + 260,
      toJSON: () => ({}),
    } as DOMRect);
    await act(async () => {
      laHandle.dispatchEvent(makePointer("pointerdown", { clientX: 800, clientY: hkCenterForClip.y + 120 }));
      window.dispatchEvent(makePointer("pointermove", { clientX: hkCenterForClip.x, clientY: hkCenterForClip.y }));
    });
    expect(svg.querySelector('[data-pool-id="pool-hk"]')?.getAttribute("data-drop-active")).toBeNull();
    await act(async () => {
      window.dispatchEvent(makePointer("pointerup", { clientX: hkCenterForClip.x, clientY: hkCenterForClip.y }));
    });
    expect(document.querySelector('[data-draft-append-node]')).toBeNull();
    expect(save).not.toHaveBeenCalled();
    canvasSpy.mockRestore();

    // 3c. Releasing at (0, 0) after hovering a pool treats (0, 0) as a real out-of-pool/out-of-canvas release instead of reusing last hover
    const hkCenterForZero = poolCenter("pool-hk");
    await act(async () => {
      laHandle.dispatchEvent(makePointer("pointerdown", { clientX: 800, clientY: 120 }));
      window.dispatchEvent(makePointer("pointermove", { clientX: hkCenterForZero.x, clientY: hkCenterForZero.y }));
    });
    expect(svg.querySelector('[data-pool-id="pool-hk"]')?.getAttribute("data-drop-active")).toBe("true");
    await act(async () => {
      window.dispatchEvent(makePointer("pointerup", { clientX: 0, clientY: 0 }));
    });
    expect(document.querySelector('[data-draft-append-node]')).toBeNull();
    expect(save).not.toHaveBeenCalled();

    // 4. Dragging legacy fixed relay onto a pool that ALREADY contains it rejects duplicate cleanly
    const hkCenter = poolCenter("pool-hk");
    await act(async () => {
      legacyHandle.dispatchEvent(makePointer("pointerdown", { clientX: 400, clientY: 200 }));
      window.dispatchEvent(makePointer("pointermove", { clientX: hkCenter.x, clientY: hkCenter.y }));
    });
    expect(svg.querySelector('[data-pool-id="pool-hk"]')?.getAttribute("data-drop-duplicate")).toBe("true");
    expect(svg.querySelector('[data-pool-id="pool-ap"]')?.getAttribute("data-drop-eligible")).toBe("true");
    await act(async () => {
      window.dispatchEvent(makePointer("pointerup", { clientX: hkCenter.x, clientY: hkCenter.y }));
    });
    expect(document.querySelector('[data-draft-append-node]')).toBeNull();
    expect(div.querySelector(".gl-topo-drag-feedback")?.textContent).toContain("已在「香港迁移池」中");
    expect(save).not.toHaveBeenCalled();

    // 5. Dragging landing LA onto pool-hk opens RelayPoolEditor draft (preserves #1 d-hk, appends #2 d-la with shared defaults), does NOT save until explicit submit
    await act(async () => {
      laHandle.dispatchEvent(makePointer("pointerdown", { clientX: 800, clientY: 120 }));
      window.dispatchEvent(makePointer("pointermove", { clientX: hkCenter.x, clientY: hkCenter.y }));
    });
    expect(svg.querySelector('[data-pool-id="pool-hk"]')?.getAttribute("data-drop-active")).toBe("true");
    await act(async () => {
      window.dispatchEvent(makePointer("pointerup", { clientX: hkCenter.x, clientY: hkCenter.y }));
    });
    expect(save).not.toHaveBeenCalled();
    const draftBanner = document.querySelector('[data-draft-append-node="d-la"]');
    expect(draftBanner?.textContent).toContain("模拟美西 LA");
    expect(document.querySelector(".gl-pool-form code")?.textContent).toBe("pool-hk");
    expect(document.querySelector('.gl-pool-form input[id$="-id"]')).toBeNull();
    expect(document.querySelector<HTMLDetailsElement>(".gl-pool-strategy")?.open).toBe(false);
    const editorCards = [...document.querySelectorAll(".gl-pool-member-editor-card")];
    expect(editorCards).toHaveLength(2);
    expect(editorCards[0].textContent).toContain("#1 模拟香港中转");
    expect(editorCards[1].textContent).toContain("#2 模拟美西 LA");
    expect(editorCards[1].querySelector<HTMLDetailsElement>(".gl-context-details")?.open).toBe(false);
    expect(editorCards[1].querySelector<HTMLInputElement>('input[id$="-ingressIpv4"]')?.value).toBe("198.51.100.12");

    // Explicitly submit -> calls existing save("relay-pools", ...) with current CAS rev 5 & shared default addresses
    const submitBtn = [...document.querySelectorAll('button[type="submit"]')].find((b) =>
      b.textContent?.includes("保存中转池配置"),
    ) as HTMLButtonElement;
    await act(async () => submitBtn.click());
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
      "relay-pools",
      expect.objectContaining({
        expectedRevision: "5",
        pool: expect.objectContaining({
          id: "pool-hk",
          strategy: { expected: 1, maxRttMs: 501, tolerance: 0.055 },
          members: [
            expect.objectContaining({ nodeId: "d-hk", certificateId: "1".repeat(64) }),
            expect.objectContaining({
              nodeId: "d-la",
              certificateId: "2".repeat(64),
              ingressIpv4: "198.51.100.12",
              ingressIpv6: "2001:db8::12",
              egressIpv4: "203.0.113.12",
              egressIpv6: "2001:db8::12",
            }),
          ],
        }),
      }),
    );

    // 6. Keyboard/touch equivalent on legacy fixed-relay opens the exact same draft flow for eligible pool-ap
    const legacyCard = svg.querySelector('[data-node-kind="legacy-relay"][data-node-id="d-hk"]') as SVGGElement;
    await act(async () => {
      legacyCard.focus();
      legacyCard.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const joinBtn = [...div.querySelectorAll(".gl-topology-focus-card button")].find((b) =>
      b.textContent?.includes("加入中转池「亚太备用池」"),
    ) as HTMLButtonElement;
    expect(joinBtn).not.toBeUndefined();
    await act(async () => joinBtn.click());
    expect(document.querySelector('[data-draft-append-node="d-hk"]')).not.toBeNull();
    expect(document.querySelector<HTMLInputElement>('.gl-pool-strategy input[id$="-tolerance"]')?.value).toBe("0");
    // Closing without saving triggers 0 extra saves
    const closeBtn = document.querySelector('[data-slot="sheet-close"]') as HTMLButtonElement | null;
    if (closeBtn) await act(async () => closeBtn.click());
    expect(save).toHaveBeenCalledTimes(1);

    // 7. Read-only / disabled state removes drag handles and disables keyboard/touch join button
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={true}
          defaultView="topology"
          save={save}
          latency={{ values: new Map(), now, error: "" }}
        />,
      );
    });
    expect(div.querySelectorAll("[data-drag-handle]")).toHaveLength(0);
    const disabledJoinBtn = [...div.querySelectorAll(".gl-topology-focus-card button")].find((b) =>
      b.textContent?.includes("加入中转池"),
    ) as HTMLButtonElement | undefined;
    expect(disabledJoinBtn?.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("renders dedicated configured relay pools section for all states, keeps pools visible under route filter, prevents mixed-state overclaiming, and shows zero-pool hint", async () => {
  const now = Date.parse("2026-11-29T02:00:00Z");
  const inv: Inventory = {
    state: "owned",
    accounts: [
      {
        account: { id: "a1", displayName: "Demo", desiredRevision: "3", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } },
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [],
    nodes: [
      { id: "e1", name: "入口一" },
      { id: "e2", name: "入口二" },
      { id: "e3", name: "入口三" },
      { id: "r1", name: "中转一" },
      { id: "r2", name: "中转二" },
      { id: "l1", name: "出口一" },
      { id: "l2", name: "出口二" },
    ],
    runtimes: [
      ...["e1", "e2", "e3"].map((id) => ({ id, role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
      ...["r1", "r2", "l1", "l2"].map((id) => ({ id, certificateId: "a".repeat(64), role: "landing", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
    ],
    relayPools: [
      {
        id: "pool-mixed-fault",
        name: "混合状态池",
        revision: "2",
        strategy: { expected: 1, maxRttMs: 500, tolerance: 0.05 },
        routeIds: ["rt-mix-blocked", "rt-mix-unhealthy", "rt-mix-disabled"],
        members: [
          { nodeId: "r1", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true },
        ],
      },
      {
        id: "pool-probe-fail-only",
        name: "仅测速失败池",
        revision: "1",
        strategy: { expected: 1, maxRttMs: 500 },
        routeIds: ["rt-probe-only"],
        members: [
          { nodeId: "r1", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true },
        ],
      },
      {
        id: "pool-all-disabled",
        name: "全部停用绑定池",
        revision: "1",
        strategy: { expected: 1, maxRttMs: 500 },
        routeIds: ["rt-all-dis"],
        members: [
          { nodeId: "r1", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true },
        ],
      },
      {
        id: "pool-stale-only",
        name: "测速过期池",
        revision: "1",
        strategy: { expected: 1, maxRttMs: 500 },
        routeIds: ["rt-stale"],
        members: [
          { nodeId: "r1", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true },
        ],
      },
      {
        id: "pool-unbound",
        name: "未绑定备用池",
        revision: "1",
        strategy: { expected: 1, maxRttMs: 500 },
        routeIds: [],
        members: [
          { nodeId: "r2", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.2", egressIpv4: "198.51.100.2", drained: true, drainReason: "计划维护", nodeSuspended: false, runtimeReady: true },
        ],
      },
    ],
    observatoryPaths: [
      {
        entryId: "e2",
        grantId: "rt-mix-unhealthy",
        poolId: "pool-mixed-fault",
        relayNodeId: "r1",
        egressId: "l1",
        outboundTag: "pool-mixed-fault:r1",
        alive: false,
        delayMs: 0,
        allSamples: 3,
        failedSamples: 3,
        sampledAt: new Date(now - 2_000).toISOString(),
      },
      {
        entryId: "e1",
        grantId: "rt-probe-only",
        poolId: "pool-probe-fail-only",
        relayNodeId: "r1",
        egressId: "l1",
        outboundTag: "pool-probe-fail-only:r1",
        alive: false,
        delayMs: 0,
        allSamples: 3,
        failedSamples: 3,
        sampledAt: new Date(now - 2_000).toISOString(),
      },
      {
        entryId: "e1",
        grantId: "rt-stale",
        poolId: "pool-stale-only",
        relayNodeId: "r1",
        egressId: "l1",
        outboundTag: "pool-stale-only:r1",
        alive: true,
        delayMs: 30,
        allSamples: 3,
        failedSamples: 0,
        sampledAt: new Date(now - 300_000).toISOString(),
      },
    ],
    routes: [
      // Healthy direct route (hidden when clicking "需留意") + unprobed direct route (keeps "需留意" filter visible)
      { id: "rt-dir-ok", accountId: "a1", entryId: "e1", egressId: "l1", port: 24000, enabled: true, hideNative: false, state: "verified" },
      { id: "rt-dir-nosample", accountId: "a1", entryId: "e2", egressId: "l2", port: 24000, enabled: true, hideNative: false, state: "verified" },
      // Mixed pool: 1 blocked + 1 probe-unhealthy + 1 disabled
      { id: "rt-mix-blocked", accountId: "a1", entryId: "e1", egressId: "l1", relayPoolId: "pool-mixed-fault", activeRelays: 0, activeRelayIds: [], port: 24000, enabled: true, hideNative: false, state: "unverified" },
      { id: "rt-mix-unhealthy", accountId: "a1", entryId: "e2", egressId: "l1", relayPoolId: "pool-mixed-fault", activeRelays: 1, activeRelayIds: ["r1"], port: 24000, enabled: true, hideNative: false, state: "verified" },
      { id: "rt-mix-disabled", accountId: "a1", entryId: "e3", egressId: "l1", relayPoolId: "pool-mixed-fault", activeRelays: 1, activeRelayIds: ["r1"], port: 24000, enabled: false, hideNative: false, state: "disabled" },
      // Probe-only failure pool (NOT business unavailable!)
      { id: "rt-probe-only", accountId: "a1", entryId: "e1", egressId: "l1", relayPoolId: "pool-probe-fail-only", activeRelays: 1, activeRelayIds: ["r1"], port: 24000, enabled: true, hideNative: false, state: "verified" },
      // All-disabled pool (NOT healthy/running!)
      { id: "rt-all-dis", accountId: "a1", entryId: "e1", egressId: "l1", relayPoolId: "pool-all-disabled", activeRelays: 1, activeRelayIds: ["r1"], port: 24000, enabled: false, hideNative: false, state: "disabled" },
      // Stale-only pool (NOT fault/unavailable!)
      { id: "rt-stale", accountId: "a1", entryId: "e1", egressId: "l1", relayPoolId: "pool-stale-only", activeRelays: 1, activeRelayIds: ["r1"], port: 24000, enabled: true, hideNative: false, state: "verified" },
    ],
  };
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const latencies = new Map<string, RouteLatency>([
    [latencyKey("e1", "l1", 24000), { entryId: "e1", landingId: "l1", port: 24000, state: "ready", latencyMs: 12, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
  ]);

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });

    const poolsSec = div.querySelector('section[aria-label="已配置中转池"]') as HTMLElement;
    expect(poolsSec.querySelectorAll('.gl-overview-card[data-group-kind="pooled"]')).toHaveLength(5);
    // Active pools are NOT duplicated in the lower route grid
    expect(div.querySelectorAll('.gl-route-overview-grid .gl-overview-card[data-group-kind="pooled"]')).toHaveLength(0);

    // 1. Mixed blocked + unhealthy + disabled reports each factual count separately + ONE highest-priority next step (blocked > probe > disabled)
    const mixedCard = poolsSec.querySelector('[data-pool-id="pool-mixed-fault"]') as HTMLElement;
    expect(mixedCard.textContent).toContain("有线路需要处理");
    expect(mixedCard.textContent).toContain("查看原因");
    await act(async () => (mixedCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(mixedCard.textContent).toContain("1 条线路没有可用中转（已阻断，不会改走直连）");
    expect(mixedCard.textContent).toContain("1 条线路探活失败");
    expect(mixedCard.textContent).toContain("1 条已绑定线路处于停用状态");
    expect(mixedCard.textContent).toContain("候选：中转一");
    const nextSteps = mixedCard.querySelectorAll(".gl-overview-next-step, .gl-overview-next-step-box");
    expect(nextSteps).toHaveLength(1);
    expect(nextSteps[0]?.textContent).toContain("核对哪些中转成员未获准转发");
    expect(mixedCard.textContent).not.toContain("全部阻断");
    expect(mixedCard.textContent).not.toContain("全部失败");

    // 2. Probe-only failure pool says "探活失败", NOT business unavailable, with probe-specific next step
    const probeCard = poolsSec.querySelector('[data-pool-id="pool-probe-fail-only"]') as HTMLElement;
    expect(probeCard.getAttribute("data-pool-status")).toBe("active");
    expect(probeCard.textContent).toContain("探活失败");
    expect(probeCard.textContent).not.toContain("暂无可用中转");
    await act(async () => (probeCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(probeCard.textContent).toContain("查看探活失败的线路");

    // 3. All-disabled pool says "已绑定，线路已停用", NOT running/normal
    const disabledCard = poolsSec.querySelector('[data-pool-id="pool-all-disabled"]') as HTMLElement;
    expect(disabledCard.textContent).toContain("已绑定，线路已停用");
    expect(disabledCard.textContent).not.toContain("探活通过");

    // 4. Stale pool says "已接入 · 探活结果已过期" and adds NO redundant action hint (normal/non-fault)
    const staleCard = poolsSec.querySelector('[data-pool-id="pool-stale-only"]') as HTMLElement;
    expect(staleCard.getAttribute("data-pool-status")).toBe("active");
    expect(staleCard.textContent).toContain("已接入 · 探活结果已过期");
    await act(async () => (staleCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(staleCard.querySelector(".gl-overview-next-step, .gl-overview-next-step-box")).toBeNull();

    // 5. Unbound pool uses "未绑定线路" + "查看成员" and describes eligibility after maintenance.
    const unboundCard = poolsSec.querySelector('[data-pool-id="pool-unbound"]') as HTMLElement;
    expect(unboundCard.textContent).toContain("未绑定线路");
    expect(unboundCard.textContent).toContain("查看成员");
    await act(async () => (unboundCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(unboundCard.textContent).toContain("已暂停接新连接（计划维护）");
    expect(unboundCard.textContent).toContain("确认是否计划维护。恢复接入后，新建线路时可选择此池");
    expect(unboundCard.textContent).toContain("新建线路");

    // 5b. Pending-cutover pool whose members are currently unavailable MUST NOT say original legacy routes are blocked
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={{
            ...inv,
            relayPools: [
              {
                id: "pool-pending-down",
                name: "待切换但池离线",
                revision: "1",
                strategy: { expected: 1, maxRttMs: 500 },
                routeIds: ["rt-leg-wait"],
                members: [
                  { nodeId: "r2", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.2", egressIpv4: "198.51.100.2", drained: false, nodeSuspended: false, runtimeReady: false },
                ],
              },
            ],
            routes: [
              { id: "rt-leg-wait", accountId: "a1", entryId: "e1", egressId: "l1", relayId: "r1", pendingRelayPoolId: "pool-pending-down", pendingLegacyCutover: true, port: 24001, enabled: true, hideNative: false, state: "verified" },
            ],
          }}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });
    const pendingDownCard = div.querySelector('[data-pool-id="pool-pending-down"]') as HTMLElement;
    await act(async () => (pendingDownCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
    expect(pendingDownCard.textContent).toContain("核对或恢复池内成员");
    expect(pendingDownCard.textContent).toContain("查看切换准备");
    expect(pendingDownCard.textContent).not.toContain("受阻断的线路");

    // Restore original multi-pool inventory for route filter check
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });

    // 6. Toggling route filter "需留意" hides healthy direct card below, while NEVER hiding ANY configured pool above
    const attentionBtn = [...div.querySelectorAll('div[aria-label="转发分组筛选（中转池单独显示）"] button')].find((b) =>
      b.textContent?.includes("需留意"),
    ) as HTMLButtonElement;
    await act(async () => attentionBtn.click());
    expect(div.querySelectorAll('.gl-route-overview-grid .gl-overview-card[data-group-kind="direct"]')).toHaveLength(1);
    expect(poolsSec.querySelectorAll('.gl-overview-card[data-group-kind="pooled"]')).toHaveLength(5);

    // 7. Zero configured pools renders a brief compact hint
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={{ ...inv, relayPools: [], routes: inv.routes.filter((r) => !r.relayPoolId) }}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, error: "" }}
        />,
      );
    });
    expect(div.querySelector('section[aria-label="已配置中转池"]')?.textContent).toContain("暂未配置中转池");
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("diffs consecutive route traffic samples in RelayPoolWorkspace, preserves live flow across sub-view switches, and expires stale dots after 35s", async () => {
  const t0 = Date.parse("2026-11-29T00:00:00Z");
  const startedAt = "2026-11-28T23:00:00Z";
  const makeInv = (sampledAtMs: number, uploadBytes: string, downloadBytes: string): Inventory => ({
    state: "owned",
    accounts: [
      {
        account: { id: "a1", displayName: "Demo", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } },
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [{ id: "ep-1", entryId: "e-1", nodeId: "e-1", name: "Entry 1", retired: false }],
    nodes: [
      { id: "e-1", name: "上海入口" },
      { id: "l-1", name: "香港出口" },
    ],
    runtimes: [
      { id: "e-1", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: new Date(sampledAtMs).toISOString(), peers: ["l-1"] },
      { id: "l-1", certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: new Date(sampledAtMs).toISOString(), peers: [] },
    ],
    relayPools: [],
    routes: [
      {
        id: "rt-live",
        accountId: "a1",
        entryId: "e-1",
        egressId: "l-1",
        port: 1080,
        enabled: true,
        hideNative: false,
        state: "verified",
        trafficSample: {
          startedAt,
          sampledAt: new Date(sampledAtMs).toISOString(),
          revision: "1",
          uploadBytes,
          downloadBytes,
        },
      },
    ],
  });

  const names = new Map([
    ["e-1", "上海入口"],
    ["l-1", "香港出口"],
  ]);
  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    // 1. Poll #1 on Overview establishes baseline; switching to Topology shows waiting with 0 particles
    const inv1 = makeInv(t0, "10000", "20000");
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv1}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: new Map(), now: t0, error: "" }}
        />,
      );
    });
    await openWorkspaceView(div, "拓扑图");
    expect(div.querySelector(".gl-corridor-pill")?.textContent).toContain("等待下次采样");
    expect(div.querySelectorAll(".gl-topo-flow-particle")).toHaveLength(0);

    // 2. Poll #2 15s later diffs real uplink & downlink -> renders both upload & download particles
    const t1 = t0 + 15_000;
    const inv2 = makeInv(t1, "40000", "170000");
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv2}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: new Map(), now: t1, error: "" }}
        />,
      );
    });
    expect(div.querySelector(".gl-corridor-pill")?.textContent).toContain("已采样上下行");
    expect(div.querySelector('.gl-topo-flow-particle[data-path-id="corridor-direct-l-1-e-1"][data-flow-direction="upload"]')).not.toBeNull();
    expect(div.querySelector('.gl-topo-flow-particle[data-path-id="corridor-direct-l-1-e-1"][data-flow-direction="download"]')).not.toBeNull();

    // 3. Switching away to Overview and back to Topology preserves measured rates without resetting to waiting
    await openWorkspaceView(div, "线路概览");
    await openWorkspaceView(div, "拓扑图");
    expect(div.querySelector('.gl-topo-flow-particle[data-path-id="corridor-direct-l-1-e-1"][data-flow-direction="upload"]')).not.toBeNull();

    // 4. Advancing clock past 35s with no fresher sample expires to stale and removes particles
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={inv2}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: new Map(), now: t1 + 36_000, error: "" }}
        />,
      );
    });
    expect(div.querySelector(".gl-corridor-pill")?.textContent).toContain("采样已过期");
    expect(div.querySelectorAll(".gl-topo-flow-particle")).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("renders pooled path telemetry and keeps pool inspection available while candidates are pending", async () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const inv = fixtureInventory(now);
  const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
  const leg1Key = latencyKey("entry-a", "relay-1", 24000, "198.51.100.2", "198.51.100.11");
  const leg2Key = latencyKey("relay-1", "landing-pooled", 24000, "198.51.100.11", "198.51.100.30");
  const latencies = new Map<string, RouteLatency>([
    [
      leg1Key,
      {
        entryId: "entry-a",
        landingId: "relay-1",
        port: 24000,
        source: "198.51.100.2",
        address: "198.51.100.11",
        state: "ready",
        latencyMs: 18,
        samples: 3,
        checkedAt: new Date(now - 4_000).toISOString(),
        history: [{ checkedAt: new Date(now - 4_000).toISOString(), latencyMs: 18, samples: 3 }],
      },
    ],
    [
      leg2Key,
      {
        entryId: "relay-1",
        landingId: "landing-pooled",
        port: 24000,
        source: "198.51.100.11",
        address: "198.51.100.30",
        state: "ready",
        latencyMs: 24,
        samples: 3,
        checkedAt: new Date(now - 4_000).toISOString(),
        history: [{ checkedAt: new Date(now - 4_000).toISOString(), latencyMs: 24, samples: 3 }],
      },
    ],
  ]);

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RouteWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: latencies, now, busy: false, error: "", refresh: vi.fn(async () => {}) }}
          loadSpeeds={vi.fn(async () => ({ revision: "0", tests: [], channels: [] }))}
          active={false}
        />,
      );
    });

    const pooledBtn = [...div.querySelectorAll("button.gl-route-name")].find((b) => b.textContent === "Fixed Exit") as HTMLButtonElement;
    await act(async () => {
      pooledBtn.click();
    });

    const inspector = div.querySelector(".gl-inspector")!;
    expect(inspector.textContent).toContain("36 ms");
    const leg1Row = inspector.querySelector(`.gl-route-pool-leg-row[data-leg="1"]`)!;
    const leg2Row = inspector.querySelector(`.gl-route-pool-leg-row[data-leg="2"]`)!;
    expect(leg1Row.getAttribute("data-probe-key")).toBe(leg1Key);
    expect(leg1Row.textContent).toContain("第一跳 · 入口 → 中转");
    expect(leg1Row.textContent).toContain("18 ms");
    expect(leg2Row.getAttribute("data-probe-key")).toBe(leg2Key);
    expect(leg2Row.textContent).toContain("第二跳 · 中转 → 落地");
    expect(leg2Row.textContent).toContain("24 ms");
    // Unadmitted relay-2 has no leg samples and should not render an empty leg block
    expect(inspector.querySelectorAll(".gl-route-pool-legs")).toHaveLength(1);

    // When Leg 2 has not yet been reported (e.g. older relay node), Leg 1 remains visible and Leg 2 degrades cleanly
    const leg1Only = new Map<string, RouteLatency>([[leg1Key, latencies.get(leg1Key)!]]);
    await act(async () => {
      root.render(
        <RouteWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: leg1Only, now, busy: false, error: "", refresh: vi.fn(async () => {}) }}
          loadSpeeds={vi.fn(async () => ({ revision: "0", tests: [], channels: [] }))}
          active={false}
        />,
      );
    });
    expect(div.querySelector(`.gl-route-pool-leg-row[data-leg="1"]`)?.textContent).toContain("18 ms");
    expect(div.querySelector(`.gl-route-pool-leg-row[data-leg="2"]`)?.textContent).toContain("尚未检测");

    const openPool = vi.fn();
    const syncingInventory: Inventory = {
      ...inv,
      routes: inv.routes.map((route) => route.id === "route-pooled"
        ? { ...route, activeRelays: 0, activeRelayIds: [], state: "reconciling" }
        : route),
    };
    await act(async () => {
      root.render(
        <RouteWorkspace
          inventory={syncingInventory}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: new Map(), now, busy: false, error: "", refresh: vi.fn(async () => {}) }}
          loadSpeeds={vi.fn(async () => ({ revision: "0", tests: [], channels: [] }))}
          active={false}
          onOpenManagePools={openPool}
        />,
      );
    });
    expect(inspector.querySelector("[data-delivery-stage]")?.getAttribute("data-delivery-stage")).toBe("waiting");
    const inspectPool = [...inspector.querySelectorAll("button")].find((button) => button.textContent === "检查中转池");
    expect(inspectPool).toBeDefined();
    await act(async () => inspectPool!.click());
    expect(openPool).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("prioritizes first-use setup card above empty relay-pool notice on RouteOverview when there are zero routes and zero pools", async () => {
  const now = Date.parse("2026-11-30T10:00:00Z");
  const inv = fixtureInventory(now);
  const emptyInv: Inventory = {
    ...inv,
    routes: [],
    relayPools: [],
  };
  const names = new Map(emptyInv.nodes.map((n) => [n.id, n.name]));
  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <RelayPoolWorkspace
          inventory={emptyInv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={{ values: new Map(), now, error: "" }}
          onCreateRoute={vi.fn()}
          onCreateAccount={vi.fn()}
          onOpenNodes={vi.fn()}
        />,
      );
    });
    const firstSetup = div.querySelector<HTMLElement>('section[aria-label="首次配置引导"]');
    const poolsSec = div.querySelector<HTMLElement>('section[aria-label="已配置中转池"]');
    expect(firstSetup).not.toBeNull();
    expect(poolsSec).not.toBeNull();
    expect(Boolean(firstSetup && poolsSec && firstSetup.compareDocumentPosition(poolsSec) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(firstSetup?.textContent).toContain("首次线路配置状态");
    expect(firstSetup?.querySelectorAll("button")).toHaveLength(1);
    expect(div.querySelector(".gl-empty")).toBeNull();
    expect(poolsSec?.textContent).toContain("暂未配置中转池");
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});
