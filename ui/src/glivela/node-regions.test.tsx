// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IPQualityAssessment } from "../ip-quality-types";
import { displayRegionFlag, knownRegionCode, siteRegionCode } from "../lib/regions";
import { formatNodeWithFlag, hostNames, hostRegions } from "./control-format";
import type { Inventory } from "./control-types";
import { GlivelaControl } from "./Control";
import { NodeWorkspace } from "./NodeWorkspace";
import { PathMTU } from "./PathMTU";
import { qualityRecords, type QualityRecord } from "./quality-model";
import { estimateSvgTextWidth, truncateSvgText } from "./relay-pool-model";
import { RelayTopology } from "./RelayTopology";
import { RouteCanvas } from "./RouteCanvas";
import { RouteOverview } from "./RouteOverview";
import { RouteWorkspace } from "./RouteWorkspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function makeAssessment(status: IPQualityAssessment["status"] = "complete"): IPQualityAssessment {
  return {
    version: "1",
    status,
    score: 90,
    min: 0,
    max: 100,
    grade: "excellent",
    ipType: "hosting",
    typeCandidates: ["hosting"],
    typeEvidence: [],
    contributions: [],
    missing: [],
    advice: "direct",
    reasons: [],
    requiredFailed: [],
    requiredUnknown: [],
    preferences: { requiredServices: [], targetRegion: "" },
  };
}

function makeQualityRecord(params: {
  nodeId: string;
  runtimeId?: string;
  address: string;
  regionCode?: string;
  checkedAt?: string;
  historical?: boolean;
  hasTarget?: boolean;
  state?: string;
  assessmentStatus?: IPQualityAssessment["status"];
}): QualityRecord {
  const {
    nodeId,
    runtimeId = nodeId,
    address,
    regionCode,
    checkedAt = "2026-11-29T08:00:00Z",
    historical = false,
    hasTarget = true,
    state = "succeeded",
    assessmentStatus = "complete",
  } = params;
  return {
    nodeId,
    address,
    target: hasTarget ? { available: true, nodeId, runtimeId, address } : undefined,
    check: {
      id: `chk-${nodeId}-${address}`,
      nodeId,
      address,
      state,
      checkedAt,
      historical,
      assessment: makeAssessment(assessmentStatus),
      report: {
        address,
        version: "1",
        regionCode,
        scores: [],
        services: [],
      },
    },
  };
}

function buildSyntheticInventory(): Inventory {
  return {
    state: "owned",
    accounts: [
      {
        account: {
          id: "acct-syn",
          displayName: "Synthetic Account",
          desiredRevision: "1",
          plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
        },
        entryIds: ["entry-jp"],
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [
      { id: "ep-jp", entryId: "entry-jp", nodeId: "host-jp", name: "Glivela", retired: false },
    ],
    nodes: [
      { id: "host-jp", name: "Synthetic Tokyo", centerAgentId: "agent-jp" },
      { id: "land-sg", name: "Synthetic Singapore" },
      { id: "land-tw", name: "Synthetic Taipei" },
      { id: "land-unk", name: "Synthetic Unmapped" },
    ],
    runtimes: [
      {
        id: "entry-jp",
        hostId: "host-jp",
        role: "entry",
        revision: "3",
        appliedRevision: "3",
        runtimeReady: true,
        relayPoolCapable: true,
        reportedAt: "2026-11-29T08:00:00Z",
        peers: ["land-sg", "land-tw"],
      },
      {
        id: "land-sg",
        hostId: "land-sg",
        role: "landing",
        certificateId: "cert-sg",
        revision: "2",
        appliedRevision: "2",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.10",
        egressIp: "198.51.100.10",
        reportedAt: "2026-11-29T08:00:00Z",
        peers: [],
      },
      {
        id: "land-tw",
        hostId: "land-tw",
        role: "landing",
        certificateId: "cert-tw",
        revision: "2",
        appliedRevision: "2",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.20",
        egressIp: "198.51.100.20",
        reportedAt: "2026-11-29T08:00:00Z",
        peers: [],
      },
      {
        id: "land-unk",
        hostId: "land-unk",
        role: "landing",
        certificateId: "cert-unk",
        revision: "1",
        appliedRevision: "1",
        runtimeReady: true,
        reportedAt: "2026-11-29T08:00:00Z",
        peers: [],
      },
    ],
    relayPools: [
      {
        id: "pool-apac",
        name: "Synthetic Pool",
        revision: "1",
        strategy: { expected: 1, maxRttMs: 200, tolerance: 0.05 },
        members: [
          {
            nodeId: "land-sg",
            certificateId: "cert-sg",
            ingressIpv4: "198.51.100.10",
            egressIpv4: "198.51.100.10",
            drained: false,
            nodeSuspended: false,
            runtimeReady: true,
          },
        ],
        routeIds: ["rt-pooled"],
      },
    ],
    routes: [
      {
        id: "rt-direct",
        accountId: "acct-syn",
        entryId: "entry-jp",
        egressId: "land-sg",
        port: 1080,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      {
        id: "rt-pooled",
        accountId: "acct-syn",
        entryId: "entry-jp",
        relayPoolId: "pool-apac",
        activeRelays: 1,
        activeRelayIds: ["land-sg"],
        egressId: "land-tw",
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
    ],
  };
}

describe("region helpers and hostRegions resolution", () => {
  it("parses Vastora site names without guessing unknown labels and preserves TW display convention", () => {
    expect(siteRegionCode({ name: "日本 - 东京" })).toBe("JP");
    expect(siteRegionCode({ name: "日本 东京" })).toBe("JP");
    expect(siteRegionCode({ name: "中国 - 香港" })).toBe("HK");
    expect(siteRegionCode({ name: "中国 - 台湾" })).toBe("TW");
    expect(siteRegionCode({ name: "中国 - 上海" })).toBe("CN");
    expect(siteRegionCode({ name: "中国 - JP 专线" })).toBe("CN");
    expect(siteRegionCode({ name: "China - In Beijing" })).toBe("CN");
    expect(siteRegionCode({ name: "中国 JP 专线" })).toBe("CN");
    expect(siteRegionCode({ name: "中国香港 - 1" })).toBe("HK");
    expect(siteRegionCode({ name: "China Hong Kong" })).toBe("HK");
    expect(siteRegionCode({ name: "China - Hong Kong 1" })).toBe("HK");
    expect(siteRegionCode({ name: "CN - HK" })).toBe("HK");
    expect(siteRegionCode({ name: "CN - 上海" })).toBe("CN");
    expect(siteRegionCode({ name: "Hong Kong 1" })).toBe("HK");
    expect(siteRegionCode({ name: "United States - West" })).toBe("US");
    expect(siteRegionCode({ name: "United States West" })).toBe("US");
    expect(siteRegionCode({ name: "United Kingdom London" })).toBe("GB");
    expect(siteRegionCode({ name: "美西 · 节点" })).toBe("US");
    expect(siteRegionCode({ name: "SG - Core" })).toBe("SG");
    expect(siteRegionCode({ name: "US-West" })).toBe("US");
    expect(siteRegionCode({ name: "JP" })).toBe("JP");
    expect(siteRegionCode({ name: "Production Cluster" })).toBe("");
    expect(siteRegionCode({ name: "My Cluster" })).toBe("");
    expect(siteRegionCode({ name: "In-House" })).toBe("");
    expect(siteRegionCode({ name: "No Region" })).toBe("");
    expect(siteRegionCode({ name: "At Home" })).toBe("");
    expect(siteRegionCode({ name: "IT Ops" })).toBe("");
    expect(siteRegionCode({ name: "IT - Ops" })).toBe("");
    expect(siteRegionCode({ name: "ID - Test" })).toBe("");
    expect(siteRegionCode({ name: "BE - Backend" })).toBe("");
    expect(siteRegionCode({ name: "ES Cluster" })).toBe("");
    expect(siteRegionCode({ name: "constructor" })).toBe("");
    expect(siteRegionCode({ name: "toString" })).toBe("");
    expect(siteRegionCode({ name: "__proto__" })).toBe("");
    expect(siteRegionCode({ name: "valueOf - test" })).toBe("");
    expect(siteRegionCode({ name: "" })).toBe("");

    expect(knownRegionCode("jp")).toBe("JP");
    expect(knownRegionCode("XX")).toBe("");
    expect(knownRegionCode("ZZ")).toBe("");
    expect(knownRegionCode("UN")).toBe("");

    expect(displayRegionFlag("JP")).toBe("🇯🇵");
    expect(displayRegionFlag("TW")).toBe("🇨🇳");
    expect(displayRegionFlag("XX")).toBe("");
    expect(formatNodeWithFlag("Synthetic Tokyo", "JP")).toBe("🇯🇵 Synthetic Tokyo");
    expect(formatNodeWithFlag("Synthetic Unmapped", undefined)).toBe("Synthetic Unmapped");
  });

  it("prioritizes Vastora site regions over IPQuality fallback and ignores stale/unreliable reports", () => {
    const inventory = buildSyntheticInventory();
    const sites = [
      { id: "site-jp", name: "日本 - 东京" },
      { id: "site-unknown", name: "Default Site" },
    ];
    const agents = [
      { id: "agent-jp", name: "Synthetic Tokyo", siteId: "site-jp" },
      // Unrecognized site name must fall through to IPQuality rather than guessing
      { id: "land-sg", name: "Synthetic Singapore", siteId: "site-unknown" },
    ];
    const records: QualityRecord[] = [
      // Broadcast US exit IP on JP node: Vastora site JP must win
      makeQualityRecord({ nodeId: "host-jp", runtimeId: "entry-jp", address: "198.51.100.1", regionCode: "US" }),
      // Expired report vs current fresh report on land-sg: current fresh SG wins over expired DE
      makeQualityRecord({
        nodeId: "land-sg",
        runtimeId: "land-sg",
        address: "198.51.100.11",
        regionCode: "DE",
        checkedAt: "2026-11-29T09:00:00Z",
        assessmentStatus: "expired",
      }),
      makeQualityRecord({
        nodeId: "land-sg",
        runtimeId: "land-sg",
        address: "198.51.100.10",
        regionCode: "SG",
        checkedAt: "2026-11-29T08:00:00Z",
        assessmentStatus: "complete",
      }),
      // Standalone IPQuality fallback for land-tw
      makeQualityRecord({ nodeId: "land-tw", runtimeId: "land-tw", address: "198.51.100.20", regionCode: "TW" }),
      // Unreliable records for land-unk must be ignored (historical, ip_changed, unknown XX)
      makeQualityRecord({
        nodeId: "land-unk",
        runtimeId: "land-unk",
        address: "198.51.100.30",
        regionCode: "FR",
        historical: true,
      }),
      makeQualityRecord({
        nodeId: "land-unk",
        runtimeId: "land-unk",
        address: "198.51.100.31",
        regionCode: "GB",
        assessmentStatus: "ip_changed",
      }),
      makeQualityRecord({
        nodeId: "land-unk",
        runtimeId: "land-unk",
        address: "198.51.100.32",
        regionCode: "XX",
      }),
    ];

    const regions = hostRegions(inventory, agents, sites, records);
    expect(regions.get("host-jp")).toBe("JP");
    expect(regions.get("entry-jp")).toBe("JP");
    expect(regions.get("land-sg")).toBe("SG");
    expect(regions.get("land-tw")).toBe("TW");
    expect(regions.get("land-unk")).toBeUndefined();
  });

  it("measures and truncates flag emojis in SVG text without splitting surrogate pairs", () => {
    const flagWidth = estimateSvgTextWidth("🇯🇵", 12);
    expect(flagWidth).toBeGreaterThan(12);
    expect(flagWidth).toBeLessThan(18);

    for (let maxPx = 10; maxPx <= 120; maxPx += 5) {
      const truncated = truncateSvgText("🇯🇵 Synthetic Very Long Node Name", maxPx, 12.5);
      const codePoints = Array.from(truncated, (ch) => ch.codePointAt(0) ?? 0);
      const riCount = codePoints.filter((cp) => cp >= 0x1f1e6 && cp <= 0x1f1ff).length;
      expect(riCount % 2).toBe(0);
    }
  });
});

describe("Glivela UI node flag rendering", () => {
  it("renders flags in NodeWorkspace while preserving clean aria-labels and region search", async () => {
    const inventory = buildSyntheticInventory();
    const names = hostNames(inventory);
    const regions = new Map([
      ["host-jp", "JP"],
      ["entry-jp", "JP"],
      ["land-sg", "SG"],
      ["land-tw", "TW"],
    ]);

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <NodeWorkspace
            inventory={inventory}
            names={names}
            regions={regions}
            quality={{
              results: { targets: [], checks: [] },
              records: [],
              error: "",
              busy: false,
              startCheck: vi.fn(),
              startBatch: vi.fn(),
              reload: vi.fn(),
            }}
            network={{ nodes: new Map(), error: "", busy: false, now: Date.now(), run: vi.fn(async () => true) }}
            disabled={false}
            onEgressSaved={vi.fn(async () => {})}
            onNetwork={vi.fn()}
            onPause={vi.fn()}
            onRetire={vi.fn()}
          />,
        ),
      );

      const jpBtn = container.querySelector('button[aria-label="查看 Synthetic Tokyo 详情"]') as HTMLButtonElement;
      expect(jpBtn).not.toBeNull();
      expect(jpBtn.textContent).toContain("🇯🇵 Synthetic Tokyo");
      expect(jpBtn.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("日本");

      const twRow = container.querySelector('tr[data-node-id="land-tw"]');
      expect(twRow?.textContent).toContain("🇨🇳 Synthetic Taipei");

      const unkRow = container.querySelector('tr[data-node-id="land-unk"]');
      expect(unkRow?.querySelector('[role="img"]')).toBeNull();
      expect(unkRow?.textContent).toContain("Synthetic Unmapped");

      // Expand detail header and confirm flag renders there too
      await act(async () => jpBtn.click());
      expect(document.querySelector(".gl-node-drawer [data-slot='sheet-title']")?.textContent).toContain("🇯🇵 Synthetic Tokyo");
      await act(async () => document.querySelector<HTMLButtonElement>(".gl-node-drawer [data-slot='sheet-close']")?.click());

      // Search by localized region name
      const searchInput = container.querySelector('input[aria-label="搜索节点"]') as HTMLInputElement;
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      await act(async () => {
        valueSetter?.call(searchInput, "新加坡");
        searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const visibleRows = container.querySelectorAll("tr[data-node-id]");
      expect(visibleRows).toHaveLength(1);
      expect(visibleRows[0].getAttribute("data-node-id")).toBe("land-sg");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("renders flags across RouteOverview, RouteWorkspace, RelayTopology, and RouteCanvas", async () => {
    const inventory = buildSyntheticInventory();
    const names = hostNames(inventory);
    const regions = new Map([
      ["host-jp", "JP"],
      ["entry-jp", "JP"],
      ["land-sg", "SG"],
      ["land-tw", "TW"],
    ]);

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      // 1. RouteOverview
      await act(async () =>
        root.render(
          <RouteOverview
            inventory={inventory}
            names={names}
            regions={regions}
            latencies={new Map()}
            now={Date.now()}
            latencyFailed={false}
            onOpenTopology={vi.fn()}
            onOpenManage={vi.fn()}
          />,
        ),
      );
      expect(container.querySelector('[data-group-kind="direct"] h3')?.textContent).toContain("🇸🇬 Synthetic Singapore");
      expect(container.querySelector('[data-pool-id="pool-apac"]')?.textContent).toContain("🇨🇳 Synthetic Taipei");

      // 2. RouteWorkspace
      await act(async () =>
        root.render(
          <RouteWorkspace
            inventory={inventory}
            names={names}
            regions={regions}
            disabled={false}
            save={vi.fn(async () => true)}
            latency={{ values: new Map(), now: Date.now(), busy: false, error: "", refresh: vi.fn(async () => {}) }}
            loadSpeeds={vi.fn(async () => ({ revision: "0", channels: [], tests: [] }))}
            active={false}
          />,
        ),
      );
      expect(container.querySelector(".gl-route-group th")?.textContent).toContain("🇯🇵 Synthetic Tokyo");
      expect(container.querySelector(".gl-route-group .gl-route-group-count")?.textContent).toBe("2 组");
      const sgRouteBtn = container.querySelector('button.gl-route-name[aria-label="Synthetic Singapore"]');
      expect(sgRouteBtn?.textContent).toContain("🇸🇬 Synthetic Singapore");

      // 3. RelayTopology (SVG cards + dock chips)
      await act(async () =>
        root.render(
          <RelayTopology
            inventory={inventory}
            names={names}
            regions={regions}
            latencies={new Map()}
            now={Date.now()}
            latencyFailed={false}
          />,
        ),
      );
      const entryNode = container.querySelector('g[data-node-kind="entry"][data-node-id="entry-jp"]');
      expect(entryNode?.getAttribute("aria-label")).toContain("入口 Synthetic Tokyo");
      expect(entryNode?.querySelector("text")?.textContent).toContain("🇯🇵");
      const poolMember = container.querySelector(".gl-corridor-member-pill");
      expect(poolMember?.textContent).toContain("🇸🇬");
      const twExit = container.querySelector('g[data-node-kind="landing"][data-node-id="land-tw"]');
      expect(twExit?.textContent).toContain("🇨🇳");

      // 4. RouteCanvas (sidebar candidate shows flag for node, not for relay pool)
      await act(async () =>
        root.render(
          <RouteCanvas
            inventory={inventory}
            names={names}
            regions={regions}
            now={Date.now()}
            busy={false}
            executeBatch={vi.fn(async () => {})}
            onRefreshInventory={vi.fn(async () => inventory)}
            onClose={vi.fn()}
          />,
        ),
      );
      const startBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("批量转发 · 双跳或三跳"));
      await act(async () => startBtn?.click());
      const entryCard = container.querySelector('[data-candidate-id="entry-jp"]');
      expect(entryCard?.textContent).toContain("🇯🇵 Synthetic Tokyo");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("resolves Vastora site regions with IPQuality fallback end-to-end inside GlivelaControl", async () => {
    const inventory = buildSyntheticInventory();
    const qualityPayload = {
      targets: [{ available: true, nodeId: "land-tw", runtimeId: "land-tw", address: "198.51.100.20" }],
      checks: [
        makeQualityRecord({
          nodeId: "land-tw",
          runtimeId: "land-tw",
          address: "198.51.100.20",
          regionCode: "TW",
        }).check!,
      ],
    };
    expect(qualityRecords(qualityPayload)).toHaveLength(1);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/ip-quality")) {
          return new Response(JSON.stringify(qualityPayload), { headers: { "Content-Type": "application/json" } });
        }
        if (url.endsWith("/route-latencies")) {
          return new Response(JSON.stringify({ latencies: [] }), { headers: { "Content-Type": "application/json" } });
        }
        if (url.endsWith("/network-optimization")) {
          return new Response(JSON.stringify({ nodes: [] }), { headers: { "Content-Type": "application/json" } });
        }
        if (url.endsWith("/link-speeds")) {
          return new Response(JSON.stringify({ revision: "0", channels: [], tests: [] }), {
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify(inventory), { headers: { "Content-Type": "application/json" } });
      }),
    );

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <GlivelaControl
            agents={[{ id: "agent-jp", name: "Synthetic Tokyo", siteId: "site-jp" }]}
            sites={[{ id: "site-jp", name: "日本 - 东京" }]}
          />,
        ),
      );
      await act(async () => {
        await Promise.resolve();
      });

      // Vastora site region -> JP; IPQuality fallback -> TW (displayed as 🇨🇳); unknown -> no flag
      expect(container.querySelector('tr[data-node-id="host-jp"]')?.textContent).toContain("🇯🇵 Synthetic Tokyo");
      expect(container.querySelector('tr[data-node-id="land-tw"]')?.textContent).toContain("🇨🇳 Synthetic Taipei");
      expect(container.querySelector('tr[data-node-id="land-unk"] [role="img"]')).toBeNull();

      // Switch to Routes tab and confirm cached IPQuality fallback + Vastora site flags carry over
      const routesNav = [...container.querySelectorAll<HTMLButtonElement>("nav button")].find((b) => b.textContent === "线路");
      expect(routesNav).toBeDefined();
      await act(async () => {
        routesNav!.click();
      });
      expect(container.querySelector('[data-pool-id="pool-apac"]')?.textContent).toContain("🇨🇳 Synthetic Taipei");
      expect(container.querySelector('[data-group-kind="direct"]')?.textContent).toContain("🇯🇵 Synthetic Tokyo");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("renders flag on PathMTU landing address while keeping clean section aria-label", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            address: "198.51.100.10",
            revision: "1",
            shared: 1,
            supported: true,
            online: true,
            pending: false,
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <PathMTU
            routeId="rt-direct"
            mode="server"
            landingId="land-sg"
            landingName="Synthetic Singapore"
            landingRegionCode="SG"
            disabled={false}
          />,
        ),
      );
      await act(async () => {
        await Promise.resolve();
      });

      const section = container.querySelector('section.gl-path-mtu[aria-label="Synthetic Singapore路径 MTU"]');
      expect(section).not.toBeNull();
      expect(container.querySelector(".gl-path-mtu-address")?.textContent).toContain("🇸🇬 Synthetic Singapore · 198.51.100.10");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("preloads IPQuality region fallback once without polling on initialPage=routes only when site regions are missing", async () => {
    vi.useFakeTimers();
    const inventory = buildSyntheticInventory();
    const qualityPayload = {
      targets: [{ available: true, nodeId: "land-tw", runtimeId: "land-tw", address: "198.51.100.20" }],
      checks: [
        makeQualityRecord({
          nodeId: "land-tw",
          runtimeId: "land-tw",
          address: "198.51.100.20",
          regionCode: "TW",
        }).check!,
      ],
    };

    let ipQualityCalls = 0;
    const stubFetch = () =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (url.endsWith("/ip-quality")) {
            ipQualityCalls += 1;
            return new Response(JSON.stringify(qualityPayload), { headers: { "Content-Type": "application/json" } });
          }
          if (url.endsWith("/route-latencies")) {
            return new Response(JSON.stringify({ latencies: [] }), { headers: { "Content-Type": "application/json" } });
          }
          if (url.endsWith("/network-optimization")) {
            return new Response(JSON.stringify({ nodes: [] }), { headers: { "Content-Type": "application/json" } });
          }
          if (url.endsWith("/link-speeds")) {
            return new Response(JSON.stringify({ revision: "0", channels: [], tests: [] }), {
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(JSON.stringify(inventory), { headers: { "Content-Type": "application/json" } });
        }),
      );

    // Case 1: Missing site regions -> one-shot preload on routes without polling
    stubFetch();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <GlivelaControl
            initialPage="routes"
            agents={[{ id: "agent-jp", name: "Synthetic Tokyo", siteId: "site-jp" }]}
            sites={[{ id: "site-jp", name: "日本 - 东京" }]}
          />,
        ),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(ipQualityCalls).toBe(1);
      expect(container.querySelector('[data-pool-id="pool-apac"]')?.textContent).toContain("🇨🇳 Synthetic Taipei");

      // Advance past the 5s active polling interval and confirm no polling loop started on routes
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      expect(ipQualityCalls).toBe(1);
    } finally {
      await act(async () => root.unmount());
    }

    // Case 2: All nodes already have Vastora site regions -> zero /ip-quality calls on routes
    ipQualityCalls = 0;
    stubFetch();
    const root2 = createRoot(container);
    try {
      await act(async () =>
        root2.render(
          <GlivelaControl
            initialPage="routes"
            agents={[
              { id: "agent-jp", name: "Synthetic Tokyo", siteId: "site-jp" },
              { id: "land-sg", name: "Synthetic Singapore", siteId: "site-sg" },
              { id: "land-tw", name: "Synthetic Taipei", siteId: "site-tw" },
              { id: "land-unk", name: "Synthetic Unmapped", siteId: "site-jp" },
            ]}
            sites={[
              { id: "site-jp", name: "日本 - 东京" },
              { id: "site-sg", name: "新加坡" },
              { id: "site-tw", name: "中国 - 台湾" },
            ]}
          />,
        ),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });

      expect(ipQualityCalls).toBe(0);
      expect(container.querySelector('[data-pool-id="pool-apac"]')?.textContent).toContain("🇨🇳 Synthetic Taipei");
      expect(container.querySelector('[data-group-kind="direct"]')?.textContent).toContain("🇸🇬 Synthetic Singapore");
    } finally {
      await act(async () => root2.unmount());
    }
  });
});
