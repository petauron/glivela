// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Inventory } from "./control-types";
import { latencyKey, type RouteLatency } from "./RouteLatency";
import { landingGroupTopology } from "./LandingGroups";
import { RouteOverview } from "./RouteOverview";
import {
  formatBytesCompact,
  formatTrafficActivityAge,
  formatTransportKindLabel,
} from "./RouteChainDetail";
import { PrivacyProvider } from "./PrivacyContext";
import { buildPrivacyIndex, createPrivacyMask } from "./privacy-mask";
import type { RouteLiveTraffic } from "./relay-pool-model";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("RouteChainDetail helpers", () => {
  it("formats compact byte values including 64-bit ledger counters safely", () => {
    expect(formatBytesCompact("0")).toBe("0 B");
    expect(formatBytesCompact("512")).toBe("512 B");
    expect(formatBytesCompact("15360")).toBe("15.00 KB");
    expect(formatBytesCompact(String(114 * 1024 * 1024))).toBe("114.0 MB");
    expect(formatBytesCompact(String(Math.round(1.3 * 1024 * 1024 * 1024)))).toBe("1.30 GB");
    expect(formatBytesCompact("1099511627776")).toBe("1.00 TB");
    expect(formatBytesCompact("9007199254740993")).toBe("8192.0 TB");
    expect(formatBytesCompact("invalid")).toBe("0 B");
  });

  it("maps transportKind values and safe fallbacks cleanly", () => {
    expect(formatTransportKindLabel({ transportKind: "relay-pool-eih", port: 24000 })).toBe("SS2022 EIH");
    expect(formatTransportKindLabel({ transportKind: "lan-ss2022", port: 24000 })).toBe("内网 SS2022");
    expect(formatTransportKindLabel({ transportKind: "ipv6-ss2022", port: 24010 })).toBe("IPv6 SS2022");
    expect(formatTransportKindLabel({ transportKind: "public-ss2022", port: 24012 })).toBe("SS2022 公网");
    expect(formatTransportKindLabel({ transportKind: "socks", port: 1080 })).toBe("SOCKS");
    expect(formatTransportKindLabel({ port: 24000 })).toBe("SS2022 EIH");
    expect(formatTransportKindLabel({ port: 24012 })).toBe("SS2022 直转");
    expect(
      formatTransportKindLabel(
        { transportKind: "ipv6-ss2022", ipv4TransportKind: "public-ss2022", port: 24010, ipv4Port: 24014 },
        { isIpv4Split: true },
      ),
    ).toBe("SS2022 公网");
    expect(
      formatTransportKindLabel(
        {
          transportKind: "landing-group-eih",
          port: 24000,
          landingGroup: { revision: "1", active: true, applied: true, primaryGroupId: "lg-1", primaryReadyIds: [], ipv4ReadyIds: [] },
        },
        { isIpv4Split: true },
      ),
    ).toBe("SS2022 直转");
  });

  it("formats relative traffic activity timestamps cleanly", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");
    expect(formatTrafficActivityAge(undefined, now)).toBe("");
    expect(formatTrafficActivityAge("0001-01-01T00:00:00Z", now)).toBe("");
    expect(formatTrafficActivityAge("2026-12-01T11:59:55Z", now)).toBe("刚刚有流量");
    expect(formatTrafficActivityAge("2026-12-01T11:59:30Z", now)).toBe("30秒前有流量");
    expect(formatTrafficActivityAge("2026-12-01T11:48:00Z", now)).toBe("12分钟前有流量");
    expect(formatTrafficActivityAge("2026-12-01T09:00:00Z", now)).toBe("3小时前有流量");
    expect(formatTrafficActivityAge("2026-11-29T12:00:00Z", now)).toBe("2天前有流量");
  });
});

describe("RouteOverview inline hop-chain detail cards", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");

  function buildFixtureInventory(): Inventory {
    return {
      state: "owned",
      accounts: [
        {
          account: {
            id: "acct-main",
            displayName: "Synthetic Primary",
            desiredRevision: "1",
            plan: { totalBytes: "107374182400", expiryTime: "0", resetDays: 30, enabled: true },
          },
          usage: [],
          schedule: { nextResetAt: "2027-01-01T00:00:00Z" },
          traffic: {},
        },
      ],
      endpoints: [],
      nodes: [
        { id: "edge-cn", name: "CN-Edge-A" },
        { id: "relay-hk1", name: "HK-Relay-01" },
        { id: "relay-hk2", name: "HK-Relay-02" },
        { id: "exit-jp", name: "JP-Exit-A" },
        { id: "exit-sg", name: "SG-Exit-B" },
      ],
      runtimes: [
        { id: "edge-cn", role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.10", reportedAt: new Date(now - 5_000).toISOString(), peers: [] },
        { id: "relay-hk1", certificateId: "a".repeat(64), role: "landing", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.21", reportedAt: new Date(now - 5_000).toISOString(), peers: [] },
        { id: "relay-hk2", certificateId: "b".repeat(64), role: "landing", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.22", reportedAt: new Date(now - 5_000).toISOString(), peers: [] },
        { id: "exit-jp", certificateId: "c".repeat(64), role: "landing", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.31", reportedAt: new Date(now - 5_000).toISOString(), peers: [] },
        { id: "exit-sg", certificateId: "d".repeat(64), role: "landing", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.32", reportedAt: new Date(now - 5_000).toISOString(), peers: [] },
      ],
      relayPools: [
        {
          id: "pool-hk",
          name: "HK-IX Pool",
          revision: "1",
          strategy: { expected: 2, maxRttMs: 500 },
          routeIds: ["rt-pooled"],
          members: [
            { nodeId: "relay-hk1", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.21", egressIpv4: "198.51.100.21", drained: false, nodeSuspended: false, runtimeReady: true },
            { nodeId: "relay-hk2", certificateId: "b".repeat(64), ingressIpv4: "198.51.100.22", egressIpv4: "198.51.100.22", drained: false, nodeSuspended: false, runtimeReady: true },
          ],
        },
      ],
      observatoryPaths: [
        {
          entryId: "edge-cn",
          grantId: "rt-pooled",
          poolId: "pool-hk",
          relayNodeId: "relay-hk1",
          egressId: "exit-jp",
          outboundTag: "pool-hk:relay-hk1",
          alive: true,
          delayMs: 18,
          allSamples: 3,
          failedSamples: 0,
          sampledAt: new Date(now - 4_000).toISOString(),
        },
        {
          entryId: "edge-cn",
          grantId: "rt-pooled",
          poolId: "pool-hk",
          relayNodeId: "relay-hk2",
          egressId: "exit-jp",
          outboundTag: "pool-hk:relay-hk2",
          alive: true,
          delayMs: 26,
          allSamples: 3,
          failedSamples: 0,
          sampledAt: new Date(now - 4_000).toISOString(),
        },
      ],
      routes: [
        {
          id: "rt-pooled",
          name: "cn-hkpool-jp",
          accountId: "acct-main",
          entryId: "edge-cn",
          egressId: "exit-jp",
          relayPoolId: "pool-hk",
          activeRelays: 2,
          activeRelayIds: ["relay-hk1", "relay-hk2"],
          transportKind: "relay-pool-eih",
          udp: true,
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
          cumulativeTraffic: {
            uploadBytes: String(114 * 1024 * 1024),
            downloadBytes: String(Math.round(1.3 * 1024 * 1024 * 1024)),
            lastActiveAt: new Date(now - 15_000).toISOString(),
          },
        },
        {
          id: "rt-direct",
          name: "cn-sg-direct",
          accountId: "acct-main",
          entryId: "edge-cn",
          egressId: "exit-sg",
          transportKind: "lan-ss2022",
          port: 24012,
          enabled: true,
          hideNative: false,
          state: "verified",
          cumulativeTraffic: {
            uploadBytes: String(Math.round(42.6 * 1024 * 1024)),
            downloadBytes: String(Math.round(618.4 * 1024 * 1024)),
            lastActiveAt: new Date(now - 12 * 60_000).toISOString(),
          },
        },
      ],
    };
  }

  it("renders inline hop chains, per-leg TCP latencies, cumulative and live traffic, and respects privacy masking", async () => {
    const inv = buildFixtureInventory();
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const latencies = new Map<string, RouteLatency>([
      [
        latencyKey("edge-cn", "relay-hk1", 24000, "198.51.100.10", "198.51.100.21"),
        { entryId: "edge-cn", landingId: "relay-hk1", port: 24000, source: "198.51.100.10", address: "198.51.100.21", state: "ready", latencyMs: 4, samples: 3, checkedAt: new Date(now - 3_000).toISOString() },
      ],
      [
        latencyKey("relay-hk1", "exit-jp", 24000, "198.51.100.21", "198.51.100.31"),
        { entryId: "relay-hk1", landingId: "exit-jp", port: 24000, source: "198.51.100.21", address: "198.51.100.31", state: "ready", latencyMs: 2, samples: 3, checkedAt: new Date(now - 3_000).toISOString() },
      ],
      [
        latencyKey("edge-cn", "relay-hk2", 24000, "198.51.100.10", "198.51.100.22"),
        { entryId: "edge-cn", landingId: "relay-hk2", port: 24000, source: "198.51.100.10", address: "198.51.100.22", state: "ready", latencyMs: 7, samples: 3, checkedAt: new Date(now - 3_000).toISOString() },
      ],
      [
        latencyKey("relay-hk2", "exit-jp", 24000, "198.51.100.22", "198.51.100.31"),
        { entryId: "relay-hk2", landingId: "exit-jp", port: 24000, source: "198.51.100.22", address: "198.51.100.31", state: "ready", latencyMs: 5, samples: 3, checkedAt: new Date(now - 3_000).toISOString() },
      ],
      [
        latencyKey("edge-cn", "exit-sg", 24012),
        {
          entryId: "edge-cn",
          landingId: "exit-sg",
          port: 24012,
          state: "ready",
          latencyMs: 38,
          samples: 3,
          checkedAt: new Date(now - 3_000).toISOString(),
          history: [
            { checkedAt: new Date(now - 90_000).toISOString(), latencyMs: 36, samples: 3 },
            { checkedAt: new Date(now - 45_000).toISOString(), latencyMs: 41, samples: 3 },
            { checkedAt: new Date(now - 3_000).toISOString(), latencyMs: 38, samples: 3 },
          ],
        },
      ],
    ]);
    const routeTraffic = new Map<string, RouteLiveTraffic>([
      ["rt-pooled", { state: "active", uploadBytesPerSec: 212_500, downloadBytesPerSec: 3_112_500, sampledAt: new Date(now - 5_000).toISOString(), windowMs: 15_000 }],
      ["rt-direct", { state: "idle", uploadBytesPerSec: 0, downloadBytesPerSec: 0, sampledAt: new Date(now - 5_000).toISOString(), windowMs: 15_000 }],
    ]);

    const div = document.createElement("div");
    document.body.append(div);
    const root = createRoot(div);
    try {
      await act(async () => {
        root.render(
          <RouteOverview
            inventory={inv}
            names={names}
            latencies={latencies}
            now={now}
            latencyFailed={false}
            routeTraffic={routeTraffic}
            onOpenTopology={vi.fn()}
            onOpenManage={vi.fn()}
          />,
        );
      });

      // Expand pooled route card and verify inline 3-hop chain + per-leg TCP + cumulative & live traffic
      const poolCard = div.querySelector('.gl-overview-card[data-group-kind="pooled"]') as HTMLElement;
      expect(poolCard.textContent).toContain("各线路最快路径 18ms");
      await act(async () => (poolCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
      const pooledRow = poolCard.querySelector('[data-route-id="rt-pooled"]') as HTMLElement;
      expect(pooledRow).not.toBeNull();
      expect(pooledRow.textContent).toContain("cn-hkpool-jp");
      expect(pooledRow.textContent).toContain("VLESS / REALITY");
      expect(pooledRow.textContent).toContain("SS2022 EIH");
      expect(pooledRow.textContent).toContain("UDP");
      expect(pooledRow.textContent).toContain("4ms");
      expect(pooledRow.textContent).toContain("2ms");
      expect(pooledRow.textContent).toContain("★");
      expect(pooledRow.textContent).toContain("候选路径端到端 18ms");
      expect(pooledRow.textContent).toContain("候选路径端到端 26ms");
      expect(pooledRow.textContent).toContain("周期累计");
      expect(pooledRow.textContent).toContain("↑ 114.0 MB");
      expect(pooledRow.textContent).toContain("↓ 1.30 GB");
      expect(pooledRow.textContent).toContain("实时速率");
      expect(pooledRow.textContent).toContain("Synthetic Primary");
      expect(pooledRow.textContent).toContain("活跃");

      // Expand direct route card and verify inline 2-hop chain + history summary + idle & activity age
      const directCard = div.querySelector('.gl-overview-card[data-group-kind="direct"]') as HTMLElement;
      await act(async () => (directCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
      const directRow = directCard.querySelector('[data-route-id="rt-direct"]') as HTMLElement;
      expect(directRow).not.toBeNull();
      expect(directRow.textContent).toContain("cn-sg-direct");
      expect(directRow.textContent).toContain("内网 SS2022");
      expect(directRow.textContent).toContain("38ms");
      expect(directRow.textContent).toContain("近3轮 36ms–41ms");
      expect(directRow.textContent).toContain("↑ 42.60 MB");
      expect(directRow.textContent).toContain("↓ 618.4 MB");
      expect(directRow.textContent).toContain("空闲（0 B/s）");
      expect(directRow.textContent).toContain("12分钟前有流量");

      // Privacy mode masks node names, custom route names, and account display names
      const index = buildPrivacyIndex({ inventory: inv, realNames: names });
      const maskedPrivacy = createPrivacyMask({ masked: true, toggle: () => {}, setMasked: () => {}, index });
      await act(async () => {
        root.render(
          <PrivacyProvider value={maskedPrivacy}>
            <RouteOverview
              inventory={inv}
              names={names}
              latencies={latencies}
              now={now}
              latencyFailed={false}
              routeTraffic={routeTraffic}
              onOpenTopology={vi.fn()}
              onOpenManage={vi.fn()}
            />
          </PrivacyProvider>,
        );
      });
      const maskedDirect = div.querySelector('.gl-overview-card[data-group-kind="direct"]') as HTMLElement;
      await act(async () => (maskedDirect.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
      expect(maskedDirect.textContent).not.toContain("CN-Edge-A");
      expect(maskedDirect.textContent).not.toContain("SG-Exit-B");
      expect(maskedDirect.textContent).not.toContain("cn-sg-direct");
      expect(maskedDirect.textContent).not.toContain("Synthetic Primary");
      expect(maskedDirect.textContent).toContain("内网 SS2022");
      expect(maskedDirect.textContent).toContain("↑ 42.60 MB");
    } finally {
      await act(async () => root.unmount());
      div.remove();
    }
  });

  it("labels verified landing-group cards by the data they show and opens each route", async () => {
    const base = buildFixtureInventory();
    const route = base.routes.find((item) => item.id === "rt-direct")!;
    const inventory: Inventory = {
      ...base,
      landingGroups: [{ id: "lg-test", name: "Example Group", revision: "1", members: [], availableMemberIds: ["exit-sg"] }],
      routes: [{ ...route, landingGroup: { active: true, applied: true, revision: "1",
        primaryGroupId: "lg-test", primaryReadyIds: ["exit-sg"], ipv4ReadyIds: [] } }],
    };
    const names = new Map(inventory.nodes.map((node) => [node.id, node.name]));
    const topology = landingGroupTopology(inventory, names);
    const open = vi.fn();
    const div = document.createElement("div");
    document.body.append(div);
    const root = createRoot(div);
    try {
      await act(async () => root.render(<RouteOverview {...topology} latencies={new Map()} now={now}
        latencyFailed={false} onOpenTopology={vi.fn()} onOpenManage={vi.fn()} onOpenRouteDetail={open}/>));
      const card = div.querySelector('[data-group-kind="direct"]')!;
      const trigger = card.querySelector<HTMLButtonElement>(".gl-overview-card-trigger")!;
      expect(trigger.textContent).toContain("查看来源与核验状态");
      await act(async () => trigger.click());
      const detail = card.querySelector<HTMLButtonElement>('button[aria-label$="线路详情"]')!;
      expect(detail).toBeTruthy();
      await act(async () => detail.click());
      expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: "rt-direct" }), "lg-test");
    } finally {
      await act(async () => root.unmount());
      div.remove();
    }
  });

  it("handles IPv4-split leg transport/port/whole-route traffic and non-blocked empty relay states honestly", async () => {
    const base = buildFixtureInventory();
    const inv: Inventory = {
      ...base,
      routes: [
        {
          id: "rt-split",
          accountId: "acct-main",
          entryId: "edge-cn",
          egressId: "exit-jp",
          ipv4EgressId: "exit-sg",
          transportKind: "ipv6-ss2022",
          ipv4TransportKind: "public-ss2022",
          port: 24010,
          enabled: true,
          hideNative: false,
          state: "verified",
          cumulativeTraffic: {
            uploadBytes: String(10 * 1024 * 1024),
            downloadBytes: String(50 * 1024 * 1024),
          },
        },
        {
          id: "rt-pool-disabled",
          accountId: "acct-main",
          entryId: "edge-cn",
          egressId: "exit-jp",
          relayPoolId: "pool-hk",
          activeRelays: 0,
          activeRelayIds: [],
          transportKind: "relay-pool-eih",
          port: 24000,
          enabled: false,
          hideNative: false,
          state: "disabled",
        },
        {
          id: "rt-pool-blocked",
          accountId: "acct-main",
          entryId: "edge-cn",
          egressId: "exit-sg",
          relayPoolId: "pool-hk",
          activeRelays: 0,
          activeRelayIds: [],
          transportKind: "relay-pool-eih",
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "unverified",
        },
      ],
      relayPools: [
        {
          ...base.relayPools![0],
          routeIds: ["rt-pool-disabled", "rt-pool-blocked"],
        },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const div = document.createElement("div");
    document.body.append(div);
    const root = createRoot(div);
    try {
      await act(async () => {
        root.render(
          <RouteOverview
            inventory={inv}
            names={names}
            latencies={new Map()}
            now={now}
            latencyFailed={false}
            onOpenTopology={vi.fn()}
            onOpenManage={vi.fn()}
          />,
        );
      });

      // IPv4 split exit card uses ipv4TransportKind, omits missing ipv4Port (does not borrow :24010), and marks cumulative as whole-route
      const splitCard = [...div.querySelectorAll('.gl-overview-card[data-group-kind="direct"]')].find((el) =>
        el.textContent?.includes("SG-Exit-B"),
      ) as HTMLElement;
      await act(async () => (splitCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
      const splitRow = splitCard.querySelector('[data-route-id="rt-split"]') as HTMLElement;
      expect(splitRow.textContent).toContain("SS2022 公网");
      expect(splitRow.textContent).not.toContain("IPv6 SS2022");
      expect(splitRow.textContent).not.toContain(":24010");
      expect(splitRow.textContent).toContain("周期累计（整线）");

      // Pooled card distinguishes disabled empty-path route (neutral, not blocked) from genuinely blocked route
      const poolCard = div.querySelector('.gl-overview-card[data-group-kind="pooled"]') as HTMLElement;
      await act(async () => (poolCard.querySelector("button.gl-overview-card-trigger") as HTMLButtonElement).click());
      const disabledRow = poolCard.querySelector('[data-route-id="rt-pool-disabled"]') as HTMLElement;
      expect(disabledRow.querySelector('[data-blocked="true"]')).toBeNull();
      expect(disabledRow.textContent).toContain("线路已停用");
      expect(disabledRow.textContent).not.toContain("无可用中转候选");

      const blockedRow = poolCard.querySelector('[data-route-id="rt-pool-blocked"]') as HTMLElement;
      expect(blockedRow.querySelector('[data-blocked="true"]')).not.toBeNull();
      expect(blockedRow.textContent).toContain("无可用中转候选");
    } finally {
      await act(async () => root.unmount());
      div.remove();
    }
  });
});
