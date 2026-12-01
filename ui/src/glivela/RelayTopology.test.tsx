// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Inventory, Route } from "./control-types";
import { latencyKey, type RouteLatency } from "./RouteLatency";
import type { RouteLiveTraffic } from "./relay-pool-model";
import type { RouteCanvasPreset } from "./route-canvas-model";
import { RelayTopology } from "./RelayTopology";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function buildSyntheticCorridorInventory(): Inventory {
  const entrySpecs = Array.from({ length: 19 }, (_, idx) => {
    const id = `syn-e${idx + 1}`;
    const isDual = idx === 18;
    return {
      id,
      nodeId: isDual ? "syn-l-sg" : id,
      name: isDual ? "合成共享主机 SG" : `合成入口 ${idx + 1}`,
    };
  });
  const landingSpecs = [
    { id: "syn-l-hk", name: "合成香港中转枢纽" },
    { id: "syn-l-la", name: "合成美西直连 A" },
    { id: "syn-l-sv", name: "合成美西直连 B" },
    { id: "syn-l-sg", name: "合成共享主机 SG" },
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

  it("renders 29 physical hosts across split fixed-relay and direct corridors with single right trunk arrows, observable pending cutover, asymmetric same-host focus, and deduplicated idle hosts", async () => {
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

    // Accurate physical-host KPI counts, simplified direct wording, and observable pending cutover without active unbound pool corridor
    expect(div.textContent).toContain("29 台主机");
    expect(div.textContent).toContain("22 台已连线 · 7 台未连线");
    expect(div.textContent).toContain("16 条双跳代理");
    expect(div.textContent).toContain("18 条固定中转");
    expect(div.textContent).toContain("0 条三跳代理");
    expect(div.textContent).not.toContain("个角色");
    expect(div.textContent).not.toContain("双角色");
    expect(div.textContent).not.toContain("直连转发");
    expect(div.textContent).not.toContain("无中转");
    expect(div.textContent).not.toContain("不经三跳中转");
    expect(div.textContent).not.toContain("模拟流量");
    expect(div.textContent).not.toContain("待迁移");
    expect(div.textContent).toContain("18 条待切换");
    expect(div.textContent).toContain("0 条接入");
    expect(div.querySelector('[data-pool-id="pool-planned-unbound"]')).toBeNull();
    // Zero drag handles when no active bound pools exist on canvas
    expect(div.querySelectorAll("[data-drag-handle]")).toHaveLength(0);

    // 4 independent corridors: 1 fixed-relay + 3 direct (including separate same-host HK direct-out corridor)
    const bands = [...div.querySelectorAll(".gl-corridor-band")];
    expect(bands.map((b) => b.getAttribute("data-corridor-kind"))).toEqual([
      "fixed-relay",
      "direct",
      "direct",
      "direct",
    ]);
    // Every direct corridor has exactly ONE right-side trunk path with marker-end entering its unique fixed landing
    for (const directBand of bands.filter((b) => b.getAttribute("data-corridor-kind") === "direct")) {
      const arrows = [...directBand.querySelectorAll("path.gl-corridor-path")].filter((p) =>
        Boolean(p.getAttribute("marker-end")),
      );
      expect(arrows).toHaveLength(1);
      expect(arrows[0].getAttribute("data-path-segment")).toBe("trunk");
    }

    // Direct-out landing on HK is a same-node reference in its own direct corridor:
    // selecting it highlights ONLY the direct-out corridor, NOT fixed-relay transit paths!
    const selfDirectCard = div.querySelector(
      '[data-node-kind="landing"][data-node-id="syn-l-hk"][data-same-host-direct="true"]',
    ) as SVGGElement;
    expect(selfDirectCard).not.toBeNull();
    expect(selfDirectCard.getAttribute("data-host-id")).toBe("syn-l-hk");
    expect(selfDirectCard.getAttribute("data-host-ref")).toBe("true");
    expect(selfDirectCard.textContent).toContain("合成香港中转枢纽");
    await act(async () => selfDirectCard.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(
      div.querySelector('[data-path-id="corridor-direct-out-syn-l-hk"]')?.getAttribute("data-dimmed"),
    ).toBeNull();
    expect(
      div.querySelector('[data-path-id="corridor-relay-out-syn-l-hk-syn-l-jp"]')?.getAttribute("data-dimmed"),
    ).toBe("true");

    // Selecting middle fixed-relay hub highlights BOTH fixed-relay transit AND same-host direct-out corridor
    const relayHub = div.querySelector('[data-node-kind="legacy-relay"][data-node-id="syn-l-hk"]') as SVGGElement;
    await act(async () => relayHub.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(
      div.querySelector('[data-path-id="corridor-direct-out-syn-l-hk"]')?.getAttribute("data-dimmed"),
    ).toBeNull();
    expect(
      div.querySelector('[data-path-id="corridor-relay-out-syn-l-hk-syn-l-jp"]')?.getAttribute("data-dimmed"),
    ).toBeNull();
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定中转枢纽：合成香港中转枢纽");
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("双跳代理（7 条）");
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("固定中转线路（18 条）");

    // Physical host SG is active in the corridor and is NOT duplicated as an idle bottom-dock chip
    const idleDockChips = div.querySelectorAll(".gl-corridor-dock-chip");
    expect(idleDockChips).toHaveLength(7);
    expect(div.querySelector('.gl-corridor-dock-chip[data-host-id="syn-l-sg"]')).toBeNull();
    expect(div.querySelector('.gl-corridor-dock-chip[data-node-id="syn-e19"]')).toBeNull();
  });

  it("shows landing members inline and focuses just the chain selected in the overview", async () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv = buildSyntheticCorridorInventory();
    const [originalRoute] = inv.routes;
    const [pool] = inv.relayPools!;
    const group = {
      id: "syn-landing-group",
      name: "合成落地组",
      revision: "1",
      members: ["syn-l-tw", "syn-l-jp"].map((nodeId) => ({ nodeId, certificateId: "a".repeat(64) })),
      availableMemberIds: ["syn-l-tw"],
    };
    const landingGroup: Route["landingGroup"] = {
      revision: "1",
      active: true,
      applied: true,
      primaryGroupId: group.id,
      primaryReadyIds: ["syn-l-tw"],
      ipv4ReadyIds: [],
    };
    const threeHop: Route = {
      ...originalRoute,
      id: "syn-route-via-pool",
      egressId: "syn-l-jp",
      landingGroup,
      relayPoolId: pool.id,
      activeRelays: 1,
      activeRelayIds: ["syn-l-hk"],
    };
    const otherGroup = {
      ...group,
      id: "syn-other-landing-group",
      name: "合成另一落地组",
      members: [{ nodeId: "syn-l-sb1", certificateId: "a".repeat(64) }],
      availableMemberIds: ["syn-l-sb1"],
    };
    const otherThreeHop: Route = {
      ...threeHop,
      id: "syn-route-to-other-group",
      egressId: "syn-l-sb1",
      landingGroup: { ...landingGroup, primaryGroupId: otherGroup.id, primaryReadyIds: ["syn-l-sb1"] },
      activeRelays: 2,
      activeRelayIds: ["syn-l-hk", "syn-l-sb2"],
    };
    inv.landingGroups = [group, otherGroup];
    inv.relayPools = [{
      ...pool,
      name: "合成中转池",
      members: [...pool.members, {
        ...pool.members[0],
        nodeId: "syn-l-sb2",
        ingressIpv4: "198.51.100.2",
        egressIpv4: "198.51.100.2",
        drained: true,
      }],
      routeIds: [threeHop.id, otherThreeHop.id],
    }];
    const direct = { ...originalRoute, egressId: "syn-l-la", landingGroup };
    const split = { ...direct, id: "syn-route-with-ipv4-split", entryId: "syn-e2", ipv4EgressId: "syn-l-sv" };
    inv.routes = [direct, split, threeHop, otherThreeHop];
    inv.observatoryPaths = [{
      entryId: threeHop.entryId,
      grantId: threeHop.id,
      poolId: group.id,
      relayNodeId: "syn-l-hk",
      egressId: "syn-l-tw",
      outboundTag: "synthetic-path",
      alive: true,
      delayMs: 25,
      sampledAt: new Date(now).toISOString(),
    }, {
      entryId: otherThreeHop.entryId,
      grantId: otherThreeHop.id,
      poolId: otherGroup.id,
      relayNodeId: "syn-l-sb2",
      egressId: "syn-l-sb1",
      outboundTag: "synthetic-drained-path",
      alive: false,
      delayMs: 0,
      sampledAt: new Date(now).toISOString(),
    }, {
      entryId: direct.entryId,
      grantId: direct.id,
      poolId: group.id,
      relayNodeId: "",
      egressId: "syn-l-tw",
      outboundTag: "synthetic-direct-path",
      alive: true,
      delayMs: 41,
      sampledAt: new Date(now).toISOString(),
    }];
    const routeTraffic = new Map<string, RouteLiveTraffic>([
      [direct.id, { state: "active", uploadBytesPerSec: 1024, downloadBytesPerSec: 0, sampledAt: new Date(now).toISOString(), windowMs: 15_000 }],
      [split.id, { state: "active", uploadBytesPerSec: 4096, downloadBytesPerSec: 0, sampledAt: new Date(now).toISOString(), windowMs: 15_000 }],
      [threeHop.id, { state: "active", uploadBytesPerSec: 2048, downloadBytesPerSec: 0, sampledAt: new Date(now).toISOString(), windowMs: 15_000 }],
    ]);

    const openRouteDetail = vi.fn();
    const renderTopology = (inventory: Inventory, directNeedsAttention = false) => root.render(
      <RelayTopology
        inventory={inventory}
        names={new Map(inventory.nodes.map((node) => [node.id, node.name]))}
        latencies={new Map()}
        now={now}
        latencyFailed={false}
        routeTraffic={routeTraffic}
        routeAttention={new Map([
          [otherThreeHop.id, { reason: "合成中转探活失败" }],
          ...(directNeedsAttention ? [[direct.id, { reason: "合成直达探活失败" }] as const] : []),
        ])}
        onOpenRouteDetail={openRouteDetail}
        active
      />,
    );
    await act(async () => renderTopology(inv));

    const cards = [...div.querySelectorAll(`[data-node-kind="landing"][data-node-id="${group.id}"]`)];
    expect(cards.map((card) => card.closest(".gl-corridor-band")?.getAttribute("data-corridor-kind")).sort()).toEqual([
      "direct",
      "pool",
    ]);
    for (const card of cards) {
      expect([...card.querySelectorAll("text")].map((text) => text.textContent).join(" ")).toContain("落地 · 2 台");
      expect(card.getAttribute("aria-label")).toContain("落地 · 2 台");
      const inlineMembers = [...card.querySelectorAll(".gl-corridor-landing-member")];
      expect(inlineMembers).toHaveLength(2);
      expect(inlineMembers[0].textContent).toContain("合成台北出口");
      expect(inlineMembers[0].querySelector(".gl-corridor-member-status")?.textContent).toBe("主用 · 就绪");
      expect(inlineMembers[1].textContent).toContain("合成东京出口");
      expect(inlineMembers[1].querySelector(".gl-corridor-member-status")?.textContent).toBe("备用 · 未就绪");
    }
    expect(div.textContent).toContain("转发至 2 个落地目标");
    expect(div.textContent).not.toContain("池化固定出口");

    const pooledLanding = cards.find((card) => card.closest('[data-corridor-kind="pool"]'))!;
    const neighboringLanding = div.querySelector(`[data-corridor-kind="pool"] [data-node-kind="landing"][data-node-id="${otherGroup.id}"]`)!;
    const [first, second] = [pooledLanding, neighboringLanding].map((card) => {
      const rect = card.querySelector("rect")!;
      const top = Number(rect.getAttribute("y"));
      return { top, bottom: top + Number(rect.getAttribute("height")) };
    }).sort((a, b) => a.top - b.top);
    expect(first.bottom).toBeLessThan(second.top);
    await act(async () => pooledLanding.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    const details = div.querySelector('[aria-label="所选节点与路径详情"]');
    expect(details?.querySelector("h3")?.textContent).toBe("落地组 · 合成落地组");
    expect(details?.textContent).toContain("落地机 · 2 台 · 1 台就绪");
    const members = details?.querySelectorAll('[aria-label="落地组成员顺序"] li');
    expect(members).toHaveLength(2);
    expect(members?.[0].textContent).toContain("合成台北出口");
    expect(members?.[0].textContent).toContain("节点就绪");
    expect(members?.[1].textContent).toContain("合成东京出口");
    expect(members?.[1].textContent).toContain("节点未就绪");

    const overview = div.querySelector('aside[aria-label="链路一览"]')!;
    const overviewButtons = [...overview.querySelectorAll<HTMLButtonElement>(".gl-corridor-overview-row")];
    expect(overviewButtons).toHaveLength(4);
    const directBranch = overviewButtons.find((button) => button.textContent?.includes("双跳直达 → 合成落地组"))!;
    expect(directBranch.textContent).toContain("↑ 1.0 KB/s");
    expect(directBranch.textContent).toContain("端到端 41ms");
    expect(directBranch.textContent).toContain("1 条分流按整线计量");
    const pooledBranch = overviewButtons.find((button) => button.textContent?.includes("合成中转池 → 合成落地组"))!;
    expect(pooledBranch.textContent).toContain("探测 25ms");
    expect(pooledBranch.textContent).toContain("↑ 2.0 KB/s");
    const otherBranch = overviewButtons.find((button) => button.textContent?.includes("合成中转池 → 合成另一落地组"))!;
    expect(otherBranch.textContent).toContain("暂无延迟采样");
    await act(async () => pooledBranch.click());
    expect(pooledBranch.getAttribute("aria-pressed")).toBe("true");
    expect(neighboringLanding.getAttribute("data-dimmed")).toBe("true");
    expect(div.querySelector(`[data-path-id="corridor-direct-out-${group.id}"]`)?.getAttribute("data-dimmed")).toBe("true");
    expect(div.querySelector(`[data-path-id="corridor-pool-out-${pool.id}-${otherGroup.id}"]`)?.getAttribute("data-dimmed")).toBe("true");
    expect(div.querySelector(`[data-path-id="corridor-pool-out-${pool.id}-${group.id}"]`)?.getAttribute("data-highlighted")).toBe("true");
    const openSelectedRoute = overview.querySelector<HTMLButtonElement>('[aria-label="相关线路"] button')!;
    await act(async () => openSelectedRoute.click());
    expect(openRouteDetail).toHaveBeenCalledWith(threeHop, group.id);

    await act(async () => pooledLanding.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(pooledBranch.getAttribute("aria-pressed")).toBe("false");
    expect(pooledLanding.getAttribute("aria-pressed")).toBe("false");

    await act(async () => pooledBranch.click());
    await act(async () => renderTopology({
      ...inv,
      routes: inv.routes.filter((route) => route.id !== threeHop.id),
      relayPools: inv.relayPools!.map((item) => ({ ...item, routeIds: [otherThreeHop.id] })),
    }));
    expect(div.querySelector('[aria-label="所选节点与路径详情"]')).toBeNull();
    expect(div.querySelector(`[data-path-id="corridor-direct-out-${group.id}"]`)?.getAttribute("data-dimmed")).toBeNull();

    const twoHopFilter = [...div.querySelectorAll("button")].find((button) => button.textContent?.trim().startsWith("双跳代理（"))!;
    await act(async () => twoHopFilter.click());
    expect(overview.textContent).not.toContain("合成中转池 →");
    const onlyAttention = overview.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => onlyAttention.click());
    expect(onlyAttention.checked).toBe(true);
    expect(overview.textContent).toContain("没有需关注的链路。");
    const pooledFilter = [...div.querySelectorAll("button")].find((button) => button.textContent?.trim().startsWith("三跳代理（"))!;
    await act(async () => pooledFilter.click());
    expect(overview.textContent).toContain("合成中转池 → 合成另一落地组");
    expect(overview.textContent).not.toContain("双跳直达");

    await act(async () => twoHopFilter.click());
    await act(async () => renderTopology(inv, true));
    const affected = overview.querySelector<HTMLButtonElement>(".gl-corridor-overview-row")!;
    await act(async () => affected.click());
    expect(affected.getAttribute("aria-pressed")).toBe("true");
    await act(async () => renderTopology(inv));
    expect(overview.textContent).toContain("没有需关注的链路。");
    expect(div.querySelector('[aria-label="所选节点与路径详情"]')).toBeNull();
  });

  it("renders one primary card and one compact interactive same-node reference when the same physical host acts as both entry and exit across corridors", async () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [{ account: { id: "a1", displayName: "A1", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} }],
      endpoints: [{ id: "ep-sg", entryId: "e-sg", nodeId: "host-sg", name: "新加坡主机", retired: false }],
      nodes: [
        { id: "e-in", name: "上海入口" },
        { id: "host-sg", name: "新加坡主机" },
        { id: "l-jp", name: "东京出口" },
      ],
      runtimes: [
        { id: "e-in", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "e-sg", hostId: "host-sg", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-sg", hostId: "host-sg", role: "landing", certificateId: "a".repeat(64), revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-jp", role: "landing", certificateId: "b".repeat(64), revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
      ],
      relayPools: [],
      routes: [
        { id: "rt-to-sg", accountId: "a1", entryId: "e-in", egressId: "l-sg", port: 1080, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-from-sg", accountId: "a1", entryId: "e-sg", egressId: "l-jp", port: 1080, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map([
      ["e-in", "上海入口"],
      ["host-sg", "新加坡主机"],
      ["l-jp", "东京出口"],
    ]);
    const regions = new Map([["host-sg", "SG"]]);

    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          regions={regions}
          latencies={new Map()}
          now={now}
          latencyFailed={false}
          active
        />,
      );
    });

    expect(div.textContent).toContain("3 台主机");
    const primaryCards = div.querySelectorAll('.gl-corridor-node[data-host-id="host-sg"]:not([data-host-ref="true"])');
    const refCards = div.querySelectorAll('.gl-corridor-node[data-host-id="host-sg"][data-host-ref="true"]');
    expect(primaryCards).toHaveLength(1);
    expect(refCards).toHaveLength(1);
    expect(primaryCards[0].textContent).toContain("🇸🇬 新加坡主机");
    expect(refCards[0].textContent).toContain("🇸🇬 新加坡主机");
    expect(refCards[0].textContent).toContain("同节点");

    // Clicking the compact entry reference cross-highlights the primary exit card and shows all routes on that physical host
    await act(async () => refCards[0].dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(primaryCards[0].getAttribute("data-selected")).toBe("true");
    expect(refCards[0].getAttribute("data-selected")).toBe("true");
    expect(div.querySelector('[data-path-id="corridor-direct-l-sg-e-in"]')?.getAttribute("data-dimmed")).toBeNull();
    expect(div.querySelector('[data-path-id="corridor-direct-l-jp-e-sg"]')?.getAttribute("data-dimmed")).toBeNull();
    const focusText = div.querySelector(".gl-topology-focus-card")?.textContent ?? "";
    expect(focusText).toContain("🇸🇬 新加坡主机");
    expect(focusText).toContain("双跳代理（2 条）");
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

  it("moves real upload/download particles in opposite directions along active paths, renders none on idle/blocked/unverified paths, and honors pause, inactive, hidden, and prefers-reduced-motion", async () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const queuedFrames: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
      queuedFrames.push(cb);
      return queuedFrames.length;
    });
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

    // 1. Idle traffic -> ZERO particles and ZERO rAF calls
    const idleTraffic = new Map<string, RouteLiveTraffic>([
      ["r-ok", { state: "idle", uploadBytesPerSec: 0, downloadBytesPerSec: 0, sampledAt: new Date(now).toISOString(), windowMs: 15_000 }],
    ]);
    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map()}
          now={now}
          latencyFailed={false}
          routeTraffic={idleTraffic}
          active
        />,
      );
    });
    expect(div.querySelector(".gl-corridor-pill")?.textContent).toContain("当前空闲");
    expect(div.querySelectorAll(".gl-topo-flow-particle")).toHaveLength(0);
    expect(rafSpy).not.toHaveBeenCalled();

    // 2. Fresh positive upload & download -> ONLY verified attributable path gets directional particles, and rAF advances cx in opposite directions
    const activeTraffic = new Map<string, RouteLiveTraffic>([
      ["r-ok", { state: "active", uploadBytesPerSec: 4096, downloadBytesPerSec: 16384, sampledAt: new Date(now).toISOString(), windowMs: 15_000 }],
      ["r-unv", { state: "active", uploadBytesPerSec: 1024, downloadBytesPerSec: 1024, sampledAt: new Date(now).toISOString(), windowMs: 15_000 }],
      ["r-blocked", { state: "active", uploadBytesPerSec: 1024, downloadBytesPerSec: 1024, sampledAt: new Date(now).toISOString(), windowMs: 15_000 }],
    ]);
    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map()}
          now={now}
          latencyFailed={false}
          routeTraffic={activeTraffic}
          active
        />,
      );
    });
    expect(div.querySelector(".gl-corridor-pill")?.textContent).toContain("已采样上下行");
    const uploadDot = div.querySelector('.gl-topo-flow-particle[data-path-id="corridor-direct-l-ok-e-ok"][data-flow-direction="upload"] .gl-flow-dot-head') as SVGCircleElement;
    const downloadDot = div.querySelector('.gl-topo-flow-particle[data-path-id="corridor-direct-l-ok-e-ok"][data-flow-direction="download"] .gl-flow-dot-head') as SVGCircleElement;
    expect(uploadDot).not.toBeNull();
    expect(downloadDot).not.toBeNull();
    expect(div.querySelector('.gl-topo-flow-particle[data-path-id="corridor-direct-l-unv-e-ok"]')).toBeNull();
    expect(div.querySelector('[data-path-id="corridor-pool-in-pool-empty-e-ok"]')?.getAttribute("data-blocked")).toBe("true");
    expect(div.querySelector('.gl-topo-flow-particle[data-path-id="corridor-pool-in-pool-empty-e-ok"]')).toBeNull();
    expect(rafSpy).toHaveBeenCalled();

    // Attach SVG path length geometry via Object.defineProperties to avoid DOMPoint return-type mismatches in jsdom
    const okPathEl = div.querySelector('path[data-path-id="corridor-direct-l-ok-e-ok"]') as SVGPathElement | null;
    expect(okPathEl).not.toBeNull();
    Object.defineProperties(okPathEl!, {
      getTotalLength: { configurable: true, value: () => 600 },
      getPointAtLength: { configurable: true, value: (len: number) => ({ x: 340 + len, y: 120 }) },
    });

    const runNextFrame = (ts: number) => {
      const cb = queuedFrames.shift();
      expect(cb).toBeDefined();
      cb!(ts);
    };
    runNextFrame(1000);
    runNextFrame(1050);
    const upX1 = Number(uploadDot.getAttribute("cx"));
    const downX1 = Number(downloadDot.getAttribute("cx"));
    runNextFrame(1100);
    const upX2 = Number(uploadDot.getAttribute("cx"));
    const downX2 = Number(downloadDot.getAttribute("cx"));
    expect(upX2).toBeGreaterThan(upX1);
    expect(downX2).toBeLessThan(downX1);

    // 3. Pause button cancels rAF and toggles aria-pressed; resuming restarts rAF
    const toggleBtn = div.querySelector(".gl-corridor-flow-btn") as HTMLButtonElement;
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
    cafSpy.mockClear();
    await act(async () => toggleBtn.click());
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");
    expect(toggleBtn.textContent).toContain("恢复实时动效");
    expect(cafSpy).toHaveBeenCalled();

    rafSpy.mockClear();
    await act(async () => toggleBtn.click());
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
    expect(rafSpy).toHaveBeenCalled();

    // 4. active=false cancels rAF; document.hidden=true cancels rAF
    cafSpy.mockClear();
    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map()}
          now={now}
          latencyFailed={false}
          routeTraffic={activeTraffic}
          active={false}
        />,
      );
    });
    expect(cafSpy).toHaveBeenCalled();

    cafSpy.mockClear();
    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map()}
          now={now}
          latencyFailed={false}
          routeTraffic={activeTraffic}
          active
        />,
      );
    });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(cafSpy).toHaveBeenCalled();

    // 5. prefers-reduced-motion: reduce disables toggle and guarantees 0 rAF calls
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
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map()}
          now={now}
          latencyFailed={false}
          routeTraffic={activeTraffic}
          active
        />,
      );
    });
    const reducedBtn = div.querySelector(".gl-corridor-flow-btn") as HTMLButtonElement;
    expect(reducedBtn.disabled).toBe(true);
    expect(reducedBtn.getAttribute("aria-pressed")).toBe("false");
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it("highlights only branches actually admitting the selected pool member, dims unsplit pool flow when inspecting a member, and keeps read-only flow toggle usable", async () => {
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
    const routeTraffic = new Map<string, RouteLiveTraffic>([
      ["rt-a-ok", { state: "active", uploadBytesPerSec: 2048, downloadBytesPerSec: 0, sampledAt: new Date(now).toISOString(), windowMs: 15_000 }],
      ["rt-blk", { state: "active", uploadBytesPerSec: 2048, downloadBytesPerSec: 0, sampledAt: new Date(now).toISOString(), windowMs: 15_000 }],
    ]);

    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map()}
          now={now}
          latencyFailed={false}
          routeTraffic={routeTraffic}
          active
          disabled={true}
          onEditPool={vi.fn()}
          onRequestAddNodeToPool={vi.fn()}
        />,
      );
    });

    // Read-only mode hides drag handles while keeping live flow toggle enabled
    expect(div.querySelectorAll("[data-drag-handle]")).toHaveLength(0);
    expect((div.querySelector(".gl-corridor-flow-btn") as HTMLButtonElement).disabled).toBe(false);

    // Mixed branch (e-a -> l-a) renders pooled color + active upload dot + "2 条 · 1 条受阻";
    // Pure blocked branch (e-blk -> l-blk) renders red blocked + ZERO flow particles.
    const mixedOut = div.querySelector('[data-path-id="corridor-pool-out-pool-shared-l-a"]');
    expect(mixedOut?.getAttribute("data-tone")).toBe("pooled");
    expect(mixedOut?.getAttribute("data-blocked")).toBeNull();
    expect(div.querySelectorAll('.gl-topo-flow-particle[data-path-id="corridor-pool-out-pool-shared-l-a"]').length).toBe(1);
    expect(div.textContent).toContain("2 条 · 1 条受阻");
    expect(div.textContent).toContain("部分受阻");

    const pureBlockedOut = div.querySelector('[data-path-id="corridor-pool-out-pool-shared-l-blk"]');
    expect(pureBlockedOut?.getAttribute("data-blocked")).toBe("true");
    expect(pureBlockedOut?.getAttribute("data-flow-eligible")).toBe("false");
    expect(div.querySelector('.gl-topo-flow-particle[data-path-id="corridor-pool-out-pool-shared-l-blk"]')).toBeNull();

    // Selecting member r-a highlights ONLY branch A (e-a / l-a), dims branch B (e-b / l-b),
    // and marks aggregated pool particles as member-unsplit/dimmed without showing member rates
    const memberA = div.querySelector('.gl-topo-member-pill[aria-label*="中转甲"]') as SVGGElement;
    await act(async () => memberA.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(div.querySelector('[data-path-id="corridor-pool-in-pool-shared-e-a"]')?.getAttribute("data-dimmed")).toBeNull();
    expect(div.querySelector('[data-path-id="corridor-pool-out-pool-shared-l-a"]')?.getAttribute("data-dimmed")).toBeNull();
    expect(div.querySelector('[data-path-id="corridor-pool-in-pool-shared-e-b"]')?.getAttribute("data-dimmed")).toBe("true");
    expect(div.querySelector('[data-path-id="corridor-pool-out-pool-shared-l-b"]')?.getAttribute("data-dimmed")).toBe("true");
    const pooledDot = div.querySelector('.gl-topo-flow-particle[data-path-id="corridor-pool-out-pool-shared-l-a"]');
    expect(pooledDot?.getAttribute("data-member-unsplit")).toBe("true");
    expect(pooledDot?.getAttribute("data-dimmed")).toBe("true");
    const memberCardText = div.querySelector(".gl-topology-focus-card")?.textContent ?? "";
    expect(memberCardText).toContain("不代表单个中转成员的独立流量");
    expect(memberCardText).not.toContain("2.0 KB/s");

    // Selecting un-admitted member r-none keeps pool hub + focus card visible while dimming ALL branches (0 highlighted paths)
    const memberIdle = div.querySelector('.gl-topo-member-pill[aria-label*="闲置中转丙"]') as SVGGElement;
    await act(async () => memberIdle.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(div.querySelector(".gl-topology-focus-card")?.textContent).toContain("池成员：闲置中转丙");
    expect(div.querySelector('[data-pool-id="pool-shared"]')?.getAttribute("data-dimmed")).toBeNull();
    const allPaths = [...div.querySelectorAll(".gl-corridor-path")];
    expect(allPaths.length).toBeGreaterThan(0);
    expect(allPaths.every((p) => p.getAttribute("data-dimmed") === "true")).toBe(true);
  });

  it("shows deduplicated 10-round LatencyCell history in direct exit focus details and omits empty no-data latency blocks", async () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [
        { account: { id: "a1", displayName: "账户一", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
        { account: { id: "a2", displayName: "账户二", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
      ],
      endpoints: [],
      nodes: [
        { id: "e-1", name: "上海入口" },
        { id: "l-hist", name: "有历史出口" },
        { id: "l-empty", name: "无采样出口" },
      ],
      runtimes: [
        { id: "e-1", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-hist", certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-empty", certificateId: "b".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
      ],
      relayPools: [],
      routes: [
        { id: "rt-1", accountId: "a1", entryId: "e-1", egressId: "l-hist", port: 1080, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-2", accountId: "a2", entryId: "e-1", egressId: "l-hist", port: 1080, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-empty", accountId: "a1", entryId: "e-1", egressId: "l-empty", port: 1080, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const history = Array.from({ length: 10 }, (_, idx) => ({
      checkedAt: new Date(now - (10 - idx) * 60_000).toISOString(),
      latencyMs: idx === 5 ? undefined : 24 + idx * 2,
      samples: idx === 5 ? 0 : 3,
    }));
    const latKey = latencyKey("e-1", "l-hist", 1080);
    const latencies = new Map<string, RouteLatency>([
      [
        latKey,
        {
          entryId: "e-1",
          landingId: "l-hist",
          port: 1080,
          state: "ready",
          latencyMs: 42,
          checkedAt: new Date(now - 10_000).toISOString(),
          samples: 3,
          history,
        },
      ],
    ]);

    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={latencies}
          now={now}
          latencyFailed={false}
          active
        />,
      );
    });

    // Clicking exit with shared exact probe path deduplicates 2 accounts into 1 LatencyCell with 10 rounds + failure bar
    const histExit = div.querySelector('[data-node-kind="landing"][data-node-id="l-hist"]') as SVGGElement;
    await act(async () => histExit.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const trendRows = div.querySelectorAll(".gl-corridor-latency-trend-row");
    expect(trendRows).toHaveLength(1);
    expect(trendRows[0].getAttribute("data-probe-key")).toBe(latKey);
    expect(trendRows[0].textContent).toContain("共用探测（2 条线路）");
    expect(trendRows[0].querySelector(".gl-latency-summary")).not.toBeNull();
    expect(trendRows[0].querySelectorAll('[aria-label="最近十轮 TCP 延迟，最旧到最新"] .gl-latency-cell')).toHaveLength(10);
    expect(trendRows[0].querySelectorAll('[aria-label="最近十轮 TCP 建连失败率，最旧到最新"] .gl-latency-cell')).toHaveLength(10);
    expect(trendRows[0].querySelector('[aria-label*="延迟 失败"]')).not.toBeNull();

    // Clicking exit with no latency data renders ZERO latency trend block (no empty noise)
    const emptyExit = div.querySelector('[data-node-kind="landing"][data-node-id="l-empty"]') as SVGGElement;
    await act(async () => emptyExit.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(div.querySelector(".gl-corridor-latency-trends")).toBeNull();
  });

  it("shows deduplicated 10-round per-leg TCP latency trends for pooled routes in RelayTopology focus details", async () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [
        { account: { id: "a1", displayName: "账户一", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
        { account: { id: "a2", displayName: "账户二", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
      ],
      endpoints: [],
      nodes: [
        { id: "e-1", name: "上海入口" },
        { id: "r-1", name: "东京中转" },
        { id: "l-1", name: "美西出口" },
      ],
      runtimes: [
        { id: "e-1", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.1", reportedAt: "", peers: [] },
        { id: "r-1", certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.2", reportedAt: "", peers: [] },
        { id: "l-1", certificateId: "b".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, publicIpv4: "203.0.113.10", reportedAt: "", peers: [] },
      ],
      entryRelayConfigs: {
        "e-1": { revision: "1", sourceIpv4: "198.51.100.1" },
      },
      relayPools: [
        {
          id: "pool-jp",
          name: "东京池",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 400 },
          members: [
            {
              nodeId: "r-1",
              certificateId: "a".repeat(64),
              ingressIpv4: "198.51.100.2",
              egressIpv4: "198.51.100.20",
              drained: false,
              nodeSuspended: false,
              runtimeReady: true,
            },
          ],
          routeIds: ["rt-p1", "rt-p2"],
        },
      ],
      observatoryPaths: [
        {
          entryId: "e-1",
          grantId: "rt-p1",
          poolId: "pool-jp",
          relayNodeId: "r-1",
          egressId: "l-1",
          outboundTag: "pool-0-0",
          alive: true,
          delayMs: 49,
          allSamples: 3,
          failedSamples: 0,
          sampledAt: new Date(now - 5_000).toISOString(),
        },
      ],
      routes: [
        {
          id: "rt-p1",
          accountId: "a1",
          entryId: "e-1",
          egressId: "l-1",
          relayPoolId: "pool-jp",
          activeRelayIds: ["r-1"],
          landingAddress: "203.0.113.10",
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
        {
          id: "rt-p2",
          accountId: "a2",
          entryId: "e-1",
          egressId: "l-1",
          relayPoolId: "pool-jp",
          activeRelayIds: ["r-1"],
          landingAddress: "203.0.113.10",
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const leg1Key = latencyKey("e-1", "r-1", 24000, "198.51.100.1", "198.51.100.2");
    const leg2Key = latencyKey("r-1", "l-1", 24000, "198.51.100.20", "203.0.113.10");
    const mkHistory = (base: number) =>
      Array.from({ length: 10 }, (_, idx) => ({
        checkedAt: new Date(now - (10 - idx) * 60_000).toISOString(),
        latencyMs: base + idx,
        samples: 3,
      }));
    const latencies = new Map<string, RouteLatency>([
      [
        leg1Key,
        {
          entryId: "e-1",
          landingId: "r-1",
          port: 24000,
          source: "198.51.100.1",
          address: "198.51.100.2",
          state: "ready",
          latencyMs: 17,
          checkedAt: new Date(now - 5_000).toISOString(),
          samples: 3,
          history: mkHistory(10),
        },
      ],
      [
        leg2Key,
        {
          entryId: "r-1",
          landingId: "l-1",
          port: 24000,
          source: "198.51.100.20",
          address: "203.0.113.10",
          state: "ready",
          latencyMs: 28,
          checkedAt: new Date(now - 5_000).toISOString(),
          samples: 3,
          history: mkHistory(20),
        },
      ],
    ]);

    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={latencies}
          now={now}
          latencyFailed={false}
          active
        />,
      );
    });

    // Clicking pool member renders deduplicated Leg 1 & Leg 2 10-round LatencyCell rows across both accounts
    const member = div.querySelector('.gl-topo-member-pill[aria-label*="东京中转"]') as SVGGElement;
    await act(async () => member.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const legRows = div.querySelectorAll(".gl-corridor-pooled-leg-row");
    expect(legRows).toHaveLength(2);
    expect(legRows[0].getAttribute("data-leg")).toBe("1");
    expect(legRows[0].getAttribute("data-probe-key")).toBe(leg1Key);
    expect(legRows[0].textContent).toContain("第一跳");
    expect(legRows[0].textContent).toContain("上海入口");
    expect(legRows[0].textContent).toContain("东京中转");
    expect(legRows[0].textContent).toContain("共用探测（2 条线路）");
    expect(legRows[0].querySelectorAll('[aria-label="最近十轮 TCP 延迟，最旧到最新"] .gl-latency-cell')).toHaveLength(10);

    expect(legRows[1].getAttribute("data-leg")).toBe("2");
    expect(legRows[1].getAttribute("data-probe-key")).toBe(leg2Key);
    expect(legRows[1].textContent).toContain("第二跳");
    expect(legRows[1].textContent).toContain("东京中转");
    expect(legRows[1].textContent).toContain("美西出口");
    expect(legRows[1].textContent).toContain("共用探测（2 条线路）");
    expect(legRows[1].querySelectorAll('[aria-label="最近十轮 TCP 延迟，最旧到最新"] .gl-latency-cell')).toHaveLength(10);

    // Re-rendering with empty latencies omits the pooled per-leg trend block (zero empty noise)
    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map()}
          now={now}
          latencyFailed={false}
          active
        />,
      );
    });
    expect(div.querySelector(".gl-corridor-pooled-leg-trends")).toBeNull();
  });

  it("highlights only the focused entry branch and merged trunk without lighting up unrelated sibling entries, and triggers contextual corridor add-entry presets safely", async () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv = buildSyntheticCorridorInventory();
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const receivedPresets: RouteCanvasPreset[] = [];

    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map<string, RouteLatency>()}
          now={now}
          latencyFailed={false}
          active
          onAddEntryToCorridor={(preset) => receivedPresets.push(preset)}
        />,
      );
    });

    // Clicking a single entry in LA direct corridor highlights its own branch + merged trunk, while dimming sibling entries & branches
    const entry8 = div.querySelector('[data-node-kind="entry"][data-node-id="syn-e8"]') as SVGGElement;
    const entry9 = div.querySelector('[data-node-kind="entry"][data-node-id="syn-e9"]') as SVGGElement;
    expect(entry8).not.toBeNull();
    expect(entry9).not.toBeNull();
    await act(async () => entry8.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(entry8.getAttribute("data-dimmed")).toBeNull();
    expect(entry9.getAttribute("data-dimmed")).toBe("true");
    expect(div.querySelector('[data-path-id="corridor-direct-syn-l-la-syn-e8"]')?.getAttribute("data-dimmed")).toBeNull();
    expect(div.querySelector('[data-path-id="corridor-direct-out-syn-l-la"]')?.getAttribute("data-dimmed")).toBeNull();
    expect(div.querySelector('[data-path-id="corridor-direct-syn-l-la-syn-e9"]')?.getAttribute("data-dimmed")).toBe("true");

    // Clicking "＋ 添加入口" on direct corridor emits direct preset for that landing (zero writes)
    const directAddBtn = div.querySelector(
      '[data-corridor-action="add-entry"][data-corridor-id="corridor-direct-syn-l-la"]',
    ) as SVGGElement;
    expect(directAddBtn).not.toBeNull();
    expect(directAddBtn.getAttribute("aria-disabled")).toBe("false");
    await act(async () => directAddBtn.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(receivedPresets).toHaveLength(1);
    expect(receivedPresets[0]).toMatchObject({
      corridorId: "corridor-direct-syn-l-la",
      corridorKind: "direct",
      relayMode: "direct",
      egressId: "syn-l-la",
      initialStep: "entry-group",
    });

    // Keyboard Enter on fixed-relay corridor "＋ 添加入口" emits deterministic pending-pool preset (never silent direct)
    const relayAddBtn = div.querySelector(
      '[data-corridor-action="add-entry"][data-corridor-id="corridor-relay-syn-l-hk"]',
    ) as SVGGElement;
    expect(relayAddBtn).not.toBeNull();
    await act(async () => relayAddBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(receivedPresets).toHaveLength(2);
    expect(receivedPresets[1]).toMatchObject({
      corridorId: "corridor-relay-syn-l-hk",
      corridorKind: "fixed-relay",
      relayMode: "existing-pool",
      existingPoolId: "pool-planned-unbound",
      initialStep: "entry-group",
    });
    expect(receivedPresets[1].egressId).toBeUndefined();

    // Read-only disabled mode disables corridor add-entry buttons and ignores activation
    await act(async () => {
      root.render(
        <RelayTopology
          inventory={inv}
          names={names}
          latencies={new Map<string, RouteLatency>()}
          now={now}
          latencyFailed={false}
          active
          disabled
          onAddEntryToCorridor={(preset) => receivedPresets.push(preset)}
        />,
      );
    });
    const disabledBtn = div.querySelector(
      '[data-corridor-action="add-entry"][data-corridor-id="corridor-direct-syn-l-la"]',
    ) as SVGGElement;
    expect(disabledBtn.getAttribute("aria-disabled")).toBe("true");
    await act(async () => disabledBtn.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(receivedPresets).toHaveLength(2);
  });
});
