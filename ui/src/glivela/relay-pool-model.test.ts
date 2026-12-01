import { describe, expect, it } from "vitest";
import { latencyKey, type RouteLatency } from "./RouteLatency";
import type { Inventory, Route, SocketCutoverPlan } from "./control-types";
import {
  ROUTE_TRAFFIC_MAX_GAP_MS,
  ROUTE_TRAFFIC_STALE_MS,
  TWO_HOP_GROUP_INLINE_LABEL_LIMIT,
  advanceRouteTrafficTracker,
  buildCorridorTopologyLayout,
  buildDefaultRelayPoolMember,
  relayHostAddressesByNode,
  buildEntryRelayConfigPayload,
  buildRelayPoolChangePayload,
  buildRouteChangePayload,
  buildRouteOverview,
  buildTopologyModel,
  canStartSocketCutover,
  createEmptyRouteTrafficTracker,
  estimateSvgTextWidth,
  evaluateObservatorySample,
  findNearestDenseTwoHopEdge,
  findNearestTwoHopGroup,
  findPoolAtSvgPoint,
  findRelayPoolLegLatencies,
  findTwoHopLatency,
  indexTwoHopLatencies,
  isEntryPoolSelectedOrConnected,
  isLegacyEdgeSelectedOrConnected,
  isPathSelectedOrConnected,
  isRelayPoolCandidateRuntime,
  isTwoHopSelectedOrConnected,
  isValidDisplayName,
  isValidIdentifier,
  resolveAllRouteTraffic,
  resolveRouteTraffic,
  routeTopologyKind,
  summarizePooledRoute,
  truncateSvgText,
  validateObservatoryDraft,
  validatePoolDraft,
} from "./relay-pool-model";
import {
  buildCorridorAddEntryPreset,
  createInitialCanvasDraft,
  evaluateEntryCandidates,
  resolveInitialCanvasStep,
} from "./route-canvas-model";

const sampleInventory = (nowMs: number): Inventory => ({
  state: "owned",
  accounts: [
    {
      account: { id: "acct-1", displayName: "Demo Account", desiredRevision: "7", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } },
      usage: [],
      schedule: { nextResetAt: "" },
      traffic: {},
    },
  ],
  endpoints: [{ id: "ep-1", entryId: "entry-a", nodeId: "entry-a", name: "Entry A", retired: false }],
  nodes: [
    { id: "entry-a", name: "Entry A" },
    { id: "relay-1", name: "Relay One" },
    { id: "relay-2", name: "Relay Two" },
    { id: "landing-direct", name: "Landing Direct" },
    { id: "landing-fixed", name: "Landing Fixed" },
  ],
  runtimes: [
    { id: "entry-a", role: "entry", revision: "5", appliedRevision: "5", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.2", reportedAt: new Date(nowMs - 5_000).toISOString(), peers: ["landing-direct"] },
    { id: "relay-1", certificateId: "a".repeat(64), role: "landing", revision: "3", appliedRevision: "3", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.11", egressIp: "198.51.100.11", reportedAt: new Date(nowMs - 5_000).toISOString(), peers: [] },
    { id: "relay-2", certificateId: "b".repeat(64), role: "landing", revision: "4", appliedRevision: "2", runtimeReady: false, relayPoolCapable: true, publicIpv4: "198.51.100.12", egressIp: "198.51.100.12", reportedAt: new Date(nowMs - 300_000).toISOString(), peers: [] },
    { id: "landing-direct", certificateId: "c".repeat(64), role: "landing", revision: "2", appliedRevision: "2", runtimeReady: true, publicIpv4: "198.51.100.20", egressIp: "203.0.113.20", reportedAt: new Date(nowMs - 5_000).toISOString(), peers: [] },
    { id: "landing-fixed", certificateId: "d".repeat(64), role: "landing", revision: "6", appliedRevision: "6", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.30", egressIp: "203.0.113.30", reportedAt: new Date(nowMs - 5_000).toISOString(), peers: [] },
  ],
  relayPools: [
    {
      id: "pool-east",
      name: "East Pool",
      revision: "3",
      strategy: { expected: 2, maxRttMs: 400, tolerance: 0.05 },
      members: [
        { nodeId: "relay-1", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.11", egressIpv4: "198.51.100.11", drained: false, nodeSuspended: false, runtimeReady: true },
        { nodeId: "relay-2", certificateId: "b".repeat(64), ingressIpv4: "198.51.100.12", egressIpv4: "198.51.100.12", drained: false, nodeSuspended: false, runtimeReady: false },
      ],
      routeIds: ["route-pooled"],
      revocation: { pendingEntries: [], pendingLandings: [], complete: true },
    },
  ],
  entryRelayConfigs: {
    "entry-a": {
      revision: "2",
      sourceIpv4: "198.51.100.2",
      observatory: { destination: "https://www.gstatic.com/generate_204", intervalSec: 20, sampling: 3, timeoutSec: 5 },
    },
  },
  observatoryPaths: [
    {
      entryId: "entry-a",
      grantId: "route-pooled",
      poolId: "pool-east",
      relayNodeId: "relay-1",
      egressId: "landing-fixed",
      outboundTag: "pool-0-0",
      alive: true,
      delayMs: 38,
      averageMs: 40,
      minMs: 35,
      maxMs: 46,
      allSamples: 3,
      failedSamples: 0,
      sampledAt: new Date(nowMs - 10_000).toISOString(),
    },
  ],
  routes: [
    {
      id: "route-twohop",
      accountId: "acct-1",
      entryId: "entry-a",
      egressId: "landing-direct",
      port: 1080,
      enabled: true,
      hideNative: false,
      state: "verified",
    },
    {
      id: "route-pooled",
      accountId: "acct-1",
      entryId: "entry-a",
      egressId: "landing-fixed",
      relayPoolId: "pool-east",
      activeRelays: 1,
      activeRelayIds: ["relay-1"],
      landingAddress: "198.51.100.30",
      expectedExit: "203.0.113.30",
      egressIp: "203.0.113.30",
      name: "Fixed Pooled",
      port: 24000,
      enabled: true,
      hideNative: true,
      udp: true,
      state: "verified",
    },
  ],
});

describe("relay-pool-model payloads and validation", () => {
  it("strips view-only BusinessRoute fields in buildRouteChangePayload while preserving explicit udp boolean", () => {
    const route: Route = {
      id: "route-pooled",
      accountId: "acct-1",
      entryId: "entry-a",
      egressId: "landing-fixed",
      relayPoolId: "pool-east",
      pendingRelayPoolId: "pool-east",
      pendingLegacyCutover: false,
      retiringLegacyTransport: true,
      relayId: "relay-legacy",
      activeRelays: 2,
      activeRelayIds: ["relay-1", "relay-2"],
      landingAddress: "198.51.100.30",
      expectedExit: "203.0.113.30",
      egressIp: "203.0.113.30",
      ingressFamily: "ipv4",
      name: "Fixed Pooled",
      port: 24000,
      ipv4Port: 0,
      enabled: true,
      hideNative: true,
      udp: true,
      state: "verified",
    };
    const payload = buildRouteChangePayload(route, { enabled: false, expectedRevision: "7" });
    expect(payload).toEqual({
      id: "route-pooled",
      accountId: "acct-1",
      entryId: "entry-a",
      egressId: "landing-fixed",
      relayPoolId: "pool-east",
      udp: true,
      hideNative: true,
      enabled: false,
      expectedRevision: "7",
    });
    expect("activeRelays" in payload).toBe(false);
    expect("activeRelayIds" in payload).toBe(false);
    expect("state" in payload).toBe(false);
    expect("port" in payload).toBe(false);
    expect("retiringLegacyTransport" in payload).toBe(false);
    expect(buildRouteChangePayload(route, { udp: false, expectedRevision: "7" }).udp).toBe(false);
  });

  it("aligns identifier and display-name validation with Go model.go contract", () => {
    // Go ValidIdentifier: 1..128 ASCII [A-Za-z0-9_-], no dots, leading - or _ allowed
    expect(isValidIdentifier("_pool-1")).toBe(true);
    expect(isValidIdentifier("-leading-dash")).toBe(true);
    expect(isValidIdentifier("a".repeat(128))).toBe(true);
    expect(isValidIdentifier("a".repeat(129))).toBe(false);
    expect(isValidIdentifier("pool.with.dot")).toBe(false);
    expect(isValidIdentifier("")).toBe(false);

    // Go validDisplayName: non-empty trimmed, <= 512 runes, no CR/LF/NUL
    expect(isValidDisplayName("东".repeat(80))).toBe(true);
    expect(isValidDisplayName("a".repeat(512))).toBe(true);
    expect(isValidDisplayName("a".repeat(513))).toBe(false);
    expect(isValidDisplayName("bad\nname")).toBe(false);

    expect(validatePoolDraft({ id: "pool.dot", name: "Pool", strategy: { expected: 1, maxRttMs: 500 }, members: [] })).not.toBe("");
    expect(validatePoolDraft({ id: "_existing-pool_128", name: "东".repeat(80), strategy: { expected: 1, maxRttMs: 500 }, members: [] })).toBe("");
  });

  it("omits drain metadata when undrained and preserves RFC3339 drain fields when drained", () => {
    const payload = buildRelayPoolChangePayload({
      id: "pool-east",
      name: "East Pool",
      revision: "3",
      expectedRevision: "3",
      strategy: { expected: 2, maxRttMs: 500, tolerance: 0.05 },
      members: [
        {
          nodeId: "relay-1",
          certificateId: "a".repeat(64),
          ingressIpv4: "198.51.100.11",
          egressIpv4: "198.51.100.11",
          drained: false,
          drainReason: "stale reason",
          drainResumeAt: "0001-01-01T00:00:00Z",
          nodeSuspended: false,
          runtimeReady: true,
        },
        {
          nodeId: "relay-2",
          certificateId: "b".repeat(64),
          ingressIpv4: "198.51.100.12",
          egressIpv4: "198.51.100.12",
          drained: true,
          drainReason: "maintenance",
          drainResumeAt: "2026-12-01T00:00:00Z",
          nodeSuspended: false,
          runtimeReady: false,
        },
      ],
    }) as { pool: { members: Record<string, unknown>[] } };
    expect(payload.pool.members[0]).toEqual({
      nodeId: "relay-1",
      certificateId: "a".repeat(64),
      ingressIpv4: "198.51.100.11",
      egressIpv4: "198.51.100.11",
    });
    expect(payload.pool.members[1]).toEqual({
      nodeId: "relay-2",
      certificateId: "b".repeat(64),
      ingressIpv4: "198.51.100.12",
      egressIpv4: "198.51.100.12",
      drained: true,
      drainReason: "maintenance",
      drainResumeAt: "2026-12-01T00:00:00Z",
    });
  });

  it("enforces intervalSec >= 10, strategy expected >= 1, and includes expectedConfigRevision CAS token", () => {
    expect(validateObservatoryDraft({ destination: "https://www.gstatic.com/generate_204", intervalSec: 9, sampling: 3, timeoutSec: 5 })).not.toBe("");
    expect(validateObservatoryDraft({ destination: "https://www.gstatic.com/generate_204", intervalSec: 15, sampling: 3, timeoutSec: 20 })).not.toBe("");
    expect(validateObservatoryDraft({ destination: "https://www.gstatic.com/generate_204", intervalSec: 15, sampling: 3, timeoutSec: 5 })).toBe("");
    expect(validatePoolDraft({ id: "pool-1", name: "Pool 1", strategy: { expected: 0, maxRttMs: 500 }, members: [] })).not.toBe("");
    expect(validatePoolDraft({ id: "pool-1", name: "Pool 1", strategy: { expected: 1, maxRttMs: 500 }, members: [] })).toBe("");
    expect(
      buildEntryRelayConfigPayload("entry-a", "5", "2", {
        revision: "2",
        sourceIpv4: "198.51.100.2",
        observatory: { destination: "https://www.gstatic.com/generate_204", intervalSec: 15, sampling: 3, timeoutSec: 5 },
      }),
    ).toEqual({
      entryId: "entry-a",
      expectedRevision: "5",
      expectedConfigRevision: "2",
      config: {
        sourceIpv4: "198.51.100.2",
        observatory: { destination: "https://www.gstatic.com/generate_204", intervalSec: 15, sampling: 3, timeoutSec: 5 },
      },
    });
  });

  it("gates socket cutover start strictly on completed current-revision inspect with scopeDigest, migratable consumers, and zero blockers", () => {
    const validPlan: SocketCutoverPlan = {
      targetNodeId: "landing-1",
      address: "198.51.100.30",
      port: 24000,
      occupied: true,
      deferred: false,
      scopeDigest: "a".repeat(64),
      blockingConsumers: [],
      consumers: [{ kind: "two-hop-source", entryId: "entry-a", entryCertificateId: "a".repeat(64), source: "198.51.100.2" }],
    };
    expect(canStartSocketCutover(undefined, "4").allowed).toBe(false);
    expect(canStartSocketCutover({ seq: 1, pending: true }, "4").allowed).toBe(false);
    expect(canStartSocketCutover({ seq: 1, pending: false, failed: "timeout" }, "4").allowed).toBe(false);
    expect(canStartSocketCutover({ seq: 1, pending: false, plan: { ...validPlan, scopeDigest: undefined }, inspectedRevision: "4" }, "4").allowed).toBe(false);
    expect(canStartSocketCutover({ seq: 1, pending: false, plan: validPlan, inspectedRevision: "3" }, "4").allowed).toBe(false);
    expect(canStartSocketCutover({ seq: 1, pending: false, plan: { ...validPlan, occupied: false }, inspectedRevision: "4" }, "4").allowed).toBe(false);
    expect(canStartSocketCutover({ seq: 1, pending: false, plan: { ...validPlan, deferred: true, blockingConsumers: ["entry-a"] }, inspectedRevision: "4" }, "4").allowed).toBe(false);
    expect(
      canStartSocketCutover(
        { seq: 1, pending: false, plan: { ...validPlan, consumers: [{ kind: "pooled-route-landing", entryId: "entry-a", entryCertificateId: "a".repeat(64) }] }, inspectedRevision: "4" },
        "4",
      ).allowed,
    ).toBe(false);
    expect(canStartSocketCutover({ seq: 1, pending: false, plan: validPlan, inspectedRevision: "4" }, "4")).toEqual({ allowed: true, reason: "", migratableCount: 1 });
  });
});

describe("observatory evaluation and three-column topology model", () => {
  it("distinguishes healthy, unhealthy, stale, and no-sample states accurately", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const configs = {
      "entry-a": { observatory: { destination: "https://www.gstatic.com/generate_204", intervalSec: 20, sampling: 3, timeoutSec: 5 } },
    };
    const fresh = evaluateObservatorySample(
      { entryId: "entry-a", poolId: "p", relayNodeId: "r1", egressId: "l1", outboundTag: "t1", alive: true, delayMs: 42, sampledAt: new Date(now - 10_000).toISOString() },
      "entry-a",
      configs,
      now,
    );
    expect(fresh.state).toBe("healthy");
    expect(fresh.delayMs).toBe(42);

    const stale = evaluateObservatorySample(
      { entryId: "entry-a", poolId: "p", relayNodeId: "r1", egressId: "l1", outboundTag: "t1", alive: true, delayMs: 42, sampledAt: new Date(now - 90_000).toISOString() },
      "entry-a",
      configs,
      now,
    );
    expect(stale.state).toBe("stale");
    expect(stale.stale).toBe(true);

    const failed = evaluateObservatorySample(
      { entryId: "entry-a", poolId: "p", relayNodeId: "r1", egressId: "l1", outboundTag: "t1", alive: false, delayMs: 0, lastErrorReason: "context deadline exceeded", sampledAt: new Date(now - 5_000).toISOString() },
      "entry-a",
      configs,
      now,
    );
    expect(failed.state).toBe("unhealthy");
    expect(failed.lastErrorReason).toBe("context deadline exceeded");

    const none = evaluateObservatorySample(undefined, "entry-a", configs, now);
    expect(none.state).toBe("no-sample");
  });

  it("separates pending legacy three-hop from two-hop before cutover and transitions to pooled after cutover", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const base = sampleInventory(now);
    const names = new Map(base.nodes.map((n) => [n.id, n.name]));
    const legacyRoute: Route = {
      id: "route-legacy-3hop",
      accountId: "acct-1",
      entryId: "entry-a",
      egressId: "landing-fixed",
      relayId: "relay-1",
      pendingRelayPoolId: "pool-east",
      pendingLegacyCutover: true,
      port: 24000,
      enabled: true,
      hideNative: false,
      state: "verified",
    };

    expect(routeTopologyKind(legacyRoute)).toBe("legacy-three-hop");
    const preInv: Inventory = { ...base, routes: [base.routes[0], legacyRoute] };
    const preAll = buildTopologyModel({ inventory: preInv, names, latencies: new Map(), now, latencyFailed: false, filter: "all" });
    expect(preAll.twoHopEdges).toHaveLength(1);
    expect(preAll.twoHopEdges[0].route.id).toBe("route-twohop");
    expect(preAll.legacyRelays).toHaveLength(1);
    expect(preAll.legacyRelays[0].pendingPoolIds).toEqual(["pool-east"]);
    expect(preAll.legacyEdges).toHaveLength(1);
    expect(preAll.legacyBranches.map((branch) => [branch.side, branch.pendingCount])).toEqual([["entry", 1], ["landing", 1]]);
    expect(preAll.entries[0].twoHopRouteCount).toBe(1);
    expect(preAll.entries[0].legacyThreeHopCount).toBe(1);
    expect(isLegacyEdgeSelectedOrConnected({ kind: "pool", id: "pool-east" }, preAll.legacyEdges[0])).toBe(true);

    // Filter "two-hop" strictly excludes pending legacy three-hop
    const preTwoHopOnly = buildTopologyModel({ inventory: preInv, names, latencies: new Map(), now, latencyFailed: false, filter: "two-hop" });
    expect(preTwoHopOnly.twoHopEdges).toHaveLength(1);
    expect(preTwoHopOnly.legacyEdges).toHaveLength(0);
    expect(preTwoHopOnly.legacyRelays).toHaveLength(0);
    const anotherLegacy = { ...legacyRoute, id: "route-legacy-again" };
    const threeHopOnly = buildTopologyModel({
      inventory: { ...preInv, routes: [...preInv.routes, anotherLegacy] },
      names, latencies: new Map(), now, latencyFailed: false, filter: "pooled",
    });
    expect(threeHopOnly.entries.map((entry) => entry.id)).toEqual(["entry-a"]);
    expect(threeHopOnly.legacyBranches.map((branch) => branch.edges.length)).toEqual([2, 2]);

    // Post-cutover: route switches to relayPoolId and leaves legacyRelays/legacyEdges empty
    const postRoute: Route = {
      ...legacyRoute,
      relayId: undefined,
      pendingRelayPoolId: undefined,
      pendingLegacyCutover: false,
      relayPoolId: "pool-east",
      activeRelays: 1,
      activeRelayIds: ["relay-1"],
    };
    const postInv: Inventory = { ...base, routes: [base.routes[0], postRoute] };
    const postAll = buildTopologyModel({ inventory: postInv, names, latencies: new Map(), now, latencyFailed: false, filter: "all" });
    expect(postAll.legacyRelays).toHaveLength(0);
    expect(postAll.legacyEdges).toHaveLength(0);
    expect(postAll.entryPoolEdges).toHaveLength(1);
    expect(postAll.poolLandingEdges).toHaveLength(2);
  });

  it("keeps multi-row two-hop segmented bridge lanes strictly inside the top corridor above every pool card", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [],
      endpoints: [],
      nodes: [
        { id: "e1", name: "Entry 1" },
        { id: "e2", name: "Entry 2" },
        { id: "e3", name: "Entry 3" },
        { id: "e4", name: "Entry 4" },
        { id: "r1", name: "Relay 1" },
        { id: "l1", name: "Landing 1" },
        { id: "l2", name: "Landing 2" },
        { id: "l3", name: "Landing 3" },
        { id: "l4", name: "Landing 4" },
      ],
      runtimes: [
        ...["e1", "e2", "e3", "e4"].map((id) => ({ id, role: "entry", revision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
        ...["r1", "l1", "l2", "l3", "l4"].map((id) => ({ id, certificateId: "a".repeat(64), role: "landing", revision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
      ],
      relayPools: [
        {
          id: "pool-1",
          name: "Pool 1",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          members: [{ nodeId: "r1", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.11", egressIpv4: "198.51.100.11", drained: false, nodeSuspended: false, runtimeReady: true }],
          routeIds: [],
        },
        {
          id: "pool-2",
          name: "Pool 2",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          members: [{ nodeId: "r1", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.11", egressIpv4: "198.51.100.11", drained: false, nodeSuspended: false, runtimeReady: true }],
          routeIds: [],
        },
      ],
      routes: [
        { id: "rt1", accountId: "a1", entryId: "e1", egressId: "l1", port: 1080, enabled: true, hideNative: false, state: "verified" },
        { id: "rt2", accountId: "a1", entryId: "e2", egressId: "l2", port: 1080, enabled: true, hideNative: false, state: "verified" },
        { id: "rt3", accountId: "a1", entryId: "e3", egressId: "l3", port: 1080, enabled: true, hideNative: false, state: "verified" },
        { id: "rt4", accountId: "a1", entryId: "e4", egressId: "l4", port: 1080, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const model = buildTopologyModel({ inventory: inv, names, latencies: new Map(), now, latencyFailed: false, filter: "all" });
    const minPoolY = Math.min(...model.pools.map((p) => p.y));
    const minPoolX = Math.min(...model.pools.map((p) => p.x));
    const maxPoolRightX = Math.max(...model.pools.map((p) => p.x + p.width));

    expect(model.twoHopEdges).toHaveLength(4);
    for (const edge of model.twoHopEdges) {
      expect(edge.corridorY).toBeLessThan(minPoolY);
      expect(edge.corridorLeftX).toBeLessThan(minPoolX);
      expect(edge.corridorRightX).toBeGreaterThan(maxPoolRightX);
      expect(edge.d).toContain(`L ${edge.corridorRightX} ${edge.corridorY}`);
    }
  });

  it("builds 3-column topology separating two-hop direct bridges from three-hop pooled paths", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const inv = sampleInventory(now);
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const latencies = new Map<string, RouteLatency>([
      [latencyKey("entry-a", "landing-direct", 1080), { entryId: "entry-a", landingId: "landing-direct", port: 1080, state: "ready", latencyMs: 24, samples: 3, checkedAt: new Date(now - 5_000).toISOString() }],
    ]);

    const summary = summarizePooledRoute(inv.routes[1], inv, now);
    expect(summary.admittedCount).toBe(1);
    expect(summary.healthyCount).toBe(1);
    expect(summary.bestDelayMs).toBe(38);
    expect(summary.blockedByEmptyPool).toBe(false);

    const model = buildTopologyModel({ inventory: inv, names, latencies, now, latencyFailed: false, filter: "all" });
    expect(model.entries).toHaveLength(1);
    expect(model.pools).toHaveLength(1);
    expect(model.pools[0].members).toHaveLength(2);
    expect(model.landings.map((l) => l.id).sort()).toEqual(["landing-direct", "landing-fixed"]);
    expect(model.twoHopEdges).toHaveLength(1);
    expect(model.entryPoolEdges).toHaveLength(1);
    expect(model.poolLandingEdges).toHaveLength(2);

    const memberSelection = { kind: "member" as const, poolId: "pool-east", nodeId: "relay-1" };
    expect(isPathSelectedOrConnected(memberSelection, model.poolLandingEdges[0].path)).toBe(true);
    expect(isPathSelectedOrConnected(memberSelection, model.poolLandingEdges[1].path)).toBe(false);
    expect(isTwoHopSelectedOrConnected(memberSelection, model.twoHopEdges[0])).toBe(false);
    expect(isEntryPoolSelectedOrConnected(memberSelection, model.entryPoolEdges[0], model.allFullPaths)).toBe(true);
  });

  it("bounds dense two-hop corridor height and sorts pool-bound entries and landings to the top", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const entryNodes = Array.from({ length: 18 }, (_, i) => ({
      id: `entry-${String(i + 1).padStart(2, "0")}`,
      name: `Alpha Entry ${String(i + 1).padStart(2, "0")}`,
    }));
    // Alphabetically last entry & landing participate in the relay pool and must sort FIRST
    entryNodes.push({ id: "entry-z-pooled", name: "Zulu Pooled Entry" });
    const landingNodes = Array.from({ length: 10 }, (_, i) => ({
      id: `landing-${String(i + 1).padStart(2, "0")}`,
      name: `Alpha Exit ${String(i + 1).padStart(2, "0")}`,
    }));
    landingNodes.push({ id: "landing-z-pooled", name: "Zulu Pooled Exit" });

    const inv: Inventory = {
      state: "owned",
      accounts: [],
      endpoints: [],
      nodes: [...entryNodes, { id: "relay-1", name: "Relay One" }, ...landingNodes],
      runtimes: [
        ...entryNodes.map((n) => ({ id: n.id, role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
        { id: "relay-1", certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        ...landingNodes.map((n) => ({ id: n.id, certificateId: "b".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
      ],
      relayPools: [
        {
          id: "pool-z",
          name: "synth-ap-relay-pool-2026",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          members: [{ nodeId: "relay-1", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.11", egressIpv4: "198.51.100.11", drained: false, nodeSuspended: false, runtimeReady: true }],
          routeIds: ["rt-pooled"],
        },
      ],
      routes: [
        ...Array.from({ length: 16 }, (_, i) => ({
          id: `rt-twohop-${i + 1}`,
          accountId: "a1",
          entryId: entryNodes[i].id,
          egressId: landingNodes[i % 10].id,
          port: 1080,
          enabled: true,
          hideNative: false,
          state: "verified",
        })),
        {
          id: "rt-pooled",
          accountId: "a1",
          entryId: "entry-z-pooled",
          egressId: "landing-z-pooled",
          relayPoolId: "pool-z",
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
    const latencies = new Map<string, RouteLatency>(
      Array.from({ length: 10 }, (_, i) => [
        latencyKey(entryNodes[i].id, landingNodes[i % 10].id, 1080),
        { entryId: entryNodes[i].id, landingId: landingNodes[i % 10].id, port: 1080, state: "ready", latencyMs: 2 + i, samples: 3, checkedAt: new Date(now - 3_000).toISOString() },
      ]),
    );
    const model = buildTopologyModel({ inventory: inv, names, latencies, now, latencyFailed: false, filter: "all" });

    expect(model.corridor.dense).toBe(true);
    expect(model.corridor.tracksCollapsed).toBe(false);
    expect(model.corridor.totalCount).toBe(16);
    expect(model.twoHopGroups).toHaveLength(10);
    expect(model.twoHopGroups.reduce((sum, group) => sum + group.edges.length, 0)).toBe(16);
    expect(model.corridor.healthyCount).toBe(10);
    expect(model.corridor.staleOrEmptyCount).toBe(6);
    // 10 exits get readable 14px horizontal track pitch (not crushed into 44px) while keeping middle cards visible
    expect(model.corridorBottomY).toBeLessThanOrEqual(210);

    const minPoolY = Math.min(...model.pools.map((p) => p.y));
    const minPoolX = Math.min(...model.pools.map((p) => p.x));
    const maxPoolRightX = Math.max(...model.pools.map((p) => p.x + p.width));
    expect(minPoolY).toBeLessThanOrEqual(226);
    for (const edge of model.twoHopEdges) {
      expect(edge.corridorY).toBeLessThan(minPoolY);
      expect(edge.corridorLeftX).toBeLessThan(minPoolX);
      expect(edge.corridorRightX).toBeGreaterThan(maxPoolRightX);
      expect(edge.d).toContain(`L ${edge.corridorRightX} ${edge.corridorY}`);
    }

    // Pool-participating entry and landing sort to the very top of left and right columns
    expect(model.entries[0].id).toBe("entry-z-pooled");
    expect(model.landings[0].id).toBe("landing-z-pooled");

    // Multi-exit group tracks maintain >=12px vertical separation, readable "Exit · N 条" pills,
    // clear the summary pill, and have zero 2D pill bounding-box overlaps using actual pillWidth
    for (let i = 0; i < model.twoHopGroups.length; i++) {
      const a = model.twoHopGroups[i];
      expect(a.labelText).toContain(`${a.edges.length} 条`);
      expect(a.labelY - 9).toBeGreaterThanOrEqual(model.corridor.summaryY + 9 + 4);
      if (i > 0) {
        expect(a.corridorY - model.twoHopGroups[i - 1].corridorY).toBeGreaterThanOrEqual(12);
      }
      for (let j = i + 1; j < model.twoHopGroups.length; j++) {
        const b = model.twoHopGroups[j];
        const minHorizontalGap = (a.pillWidth + b.pillWidth) / 2;
        const overlaps = Math.abs(a.labelX - b.labelX) < minHorizontalGap && Math.abs(a.labelY - b.labelY) < 18;
        expect(overlaps).toBe(false);
      }
    }

    // Nearest group resolution applies strictly inside the shared horizontal corridor span
    expect(findNearestTwoHopGroup(model.twoHopGroups, 520, model.twoHopGroups[0].corridorY)?.landingId).toBe(
      model.twoHopGroups[0].landingId,
    );
    expect(findNearestTwoHopGroup(model.twoHopGroups, 520, model.twoHopGroups[9].corridorY)?.landingId).toBe(
      model.twoHopGroups[9].landingId,
    );
    expect(findNearestTwoHopGroup(model.twoHopGroups, 100, model.twoHopGroups[0].corridorY)).toBeNull();
    expect(findNearestTwoHopGroup(model.twoHopGroups, 320, model.twoHopGroups[5].corridorY)).toBeNull();
    expect(findNearestTwoHopGroup(model.twoHopGroups, 720, model.twoHopGroups[5].corridorY)).toBeNull();
  });

  it("keeps 12-exit two-hop group pills non-overlapping and anchors legacy branch pills along their Bézier endpoints", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const entries = Array.from({ length: TWO_HOP_GROUP_INLINE_LABEL_LIMIT }, (_, i) => ({
      id: `e-${i + 1}`,
      name: `Entry ${i + 1}`,
    }));
    const landings = Array.from({ length: TWO_HOP_GROUP_INLINE_LABEL_LIMIT }, (_, i) => ({
      id: `l-${i + 1}`,
      name: `Exit ${i + 1}`,
    }));
    const legacyRelay = { id: "legacy-r1", name: "Legacy Relay 1" };
    const inv: Inventory = {
      state: "owned",
      accounts: [],
      endpoints: [],
      nodes: [...entries, legacyRelay, ...landings],
      runtimes: [
        ...entries.map((e) => ({ id: e.id, role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
        { id: legacyRelay.id, role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] },
        ...landings.map((l) => ({ id: l.id, role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
      ],
      routes: [
        ...entries.map((e, i): Route => ({
          id: `rt-2h-${i + 1}`,
          accountId: "a1",
          entryId: e.id,
          egressId: landings[i].id,
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        })),
        ...entries.slice(0, 6).flatMap((e, ei) =>
          landings.slice(0, 3).map((l, li): Route => ({
            id: `rt-leg-${ei + 1}-${li + 1}`,
            accountId: "a1",
            entryId: e.id,
            egressId: l.id,
            relayId: legacyRelay.id,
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
    const model = buildTopologyModel({ inventory: inv, names, latencies: new Map(), now, latencyFailed: false, filter: "all" });

    expect(model.twoHopGroups).toHaveLength(TWO_HOP_GROUP_INLINE_LABEL_LIMIT);
    for (let i = 0; i < model.twoHopGroups.length; i++) {
      const a = model.twoHopGroups[i];
      for (let j = i + 1; j < model.twoHopGroups.length; j++) {
        const b = model.twoHopGroups[j];
        const minHorizontalGap = (a.pillWidth + b.pillWidth) / 2;
        const overlaps = Math.abs(a.labelX - b.labelX) < minHorizontalGap && Math.abs(a.labelY - b.labelY) < 18;
        expect(overlaps).toBe(false);
      }
    }

    // Legacy entry-side branch count pills sit near their entry cards (not bunched at mid-gutter)
    const entryBranches = model.legacyBranches.filter((b) => b.side === "entry").sort((a, b) => a.labelY - b.labelY);
    expect(entryBranches).toHaveLength(6);
    for (let i = 1; i < entryBranches.length; i++) {
      expect(entryBranches[i].labelY - entryBranches[i - 1].labelY).toBeGreaterThanOrEqual(40);
    }
    const landingBranches = model.legacyBranches.filter((b) => b.side === "landing").sort((a, b) => a.labelY - b.labelY);
    expect(landingBranches).toHaveLength(3);
    for (let i = 1; i < landingBranches.length; i++) {
      expect(landingBranches[i].labelY - landingBranches[i - 1].labelY).toBeGreaterThanOrEqual(40);
    }

    // 3 fixed exits get spacious 26px centered tracks; >12 fixed exits collapse inline tracks in favor of the group picker
    const threeExitInv: Inventory = {
      ...inv,
      routes: entries.slice(0, 9).map((e, i): Route => ({
        id: `rt-3x-${i + 1}`,
        accountId: "a1",
        entryId: e.id,
        egressId: landings[i < 4 ? 0 : i < 7 ? 1 : 2].id,
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      })),
    };
    const threeExitModel = buildTopologyModel({ inventory: threeExitInv, names, latencies: new Map(), now, latencyFailed: false, filter: "all" });
    expect(threeExitModel.corridor.tracksCollapsed).toBe(false);
    expect(threeExitModel.twoHopGroups).toHaveLength(3);
    expect(threeExitModel.twoHopGroups[1].corridorY - threeExitModel.twoHopGroups[0].corridorY).toBe(26);
    expect(threeExitModel.twoHopGroups[2].corridorY - threeExitModel.twoHopGroups[1].corridorY).toBe(26);
    // Round-robin lane assignment spreads exit 0's 4 edges across >70% of the corridor height
    const exit0Edges = threeExitModel.twoHopEdges.filter((e) => e.landingId === landings[0].id);
    const exit0Span = Math.max(...exit0Edges.map((e) => e.corridorY)) - Math.min(...exit0Edges.map((e) => e.corridorY));
    expect(exit0Span).toBeGreaterThanOrEqual(40);

    const manyLandings = Array.from({ length: TWO_HOP_GROUP_INLINE_LABEL_LIMIT + 3 }, (_, i) => ({
      id: `ml-${i + 1}`,
      name: `Many Exit ${i + 1}`,
    }));
    const manyInv: Inventory = {
      state: "owned",
      accounts: [],
      endpoints: [],
      nodes: [entries[0], ...manyLandings],
      runtimes: [
        { id: entries[0].id, role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] },
        ...manyLandings.map((l) => ({ id: l.id, role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
      ],
      routes: manyLandings.map((l, i): Route => ({
        id: `rt-many-${i + 1}`,
        accountId: "a1",
        entryId: entries[0].id,
        egressId: l.id,
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      })),
    };
    const manyModel = buildTopologyModel({
      inventory: manyInv,
      names: new Map(manyInv.nodes.map((n) => [n.id, n.name])),
      latencies: new Map(),
      now,
      latencyFailed: false,
      filter: "all",
    });
    expect(manyModel.corridor.tracksCollapsed).toBe(true);
    expect(manyModel.twoHopGroups).toHaveLength(TWO_HOP_GROUP_INLINE_LABEL_LIMIT + 3);
    expect(manyModel.corridorBottomY).toBeLessThanOrEqual(112);
  });

  it("categorizes mixed two-hop states accurately, resolves nearest dense centerline, and bounds wide ASCII truncation", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const entries = Array.from({ length: 8 }, (_, i) => ({ id: `e${i + 1}`, name: `Entry ${i + 1}` }));
    const inv: Inventory = {
      state: "owned",
      accounts: [],
      endpoints: [],
      availability: {
        revision: "1",
        nodes: {
          e7: { reason: "maintenance", changedAt: new Date(now - 60_000).toISOString() },
        },
      },
      nodes: [...entries, { id: "l1", name: "Landing One" }],
      runtimes: [
        ...entries.map((e) => ({ id: e.id, role: "entry", revision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
        { id: "l1", certificateId: "a".repeat(64), role: "landing", revision: "1", runtimeReady: true, reportedAt: "", peers: [] },
      ],
      routes: [
        // 1: ready (healthy), 2: slow (healthy), 3: unreachable (unhealthy), 4: stale (staleOrEmpty),
        // 5: no-sample (staleOrEmpty), 6: unavailable (inactive), 7: node-suspended (inactive), 8: disabled (inactive)
        ...entries.map((e, i) => ({
          id: `rt-${i + 1}`,
          accountId: "a1",
          entryId: e.id,
          egressId: "l1",
          port: 1080,
          enabled: i !== 7,
          hideNative: false,
          state: i === 6 ? "temporarily-suspended" : "verified",
        })),
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const latencies = new Map<string, RouteLatency>([
      [latencyKey("e1", "l1", 1080), { entryId: "e1", landingId: "l1", port: 1080, state: "ready", latencyMs: 12, samples: 3, checkedAt: new Date(now - 5_000).toISOString() }],
      [latencyKey("e2", "l1", 1080), { entryId: "e2", landingId: "l1", port: 1080, state: "ready", latencyMs: 140, samples: 3, checkedAt: new Date(now - 5_000).toISOString() }],
      [latencyKey("e3", "l1", 1080), { entryId: "e3", landingId: "l1", port: 1080, state: "unreachable", samples: 0, checkedAt: new Date(now - 5_000).toISOString() }],
      [latencyKey("e4", "l1", 1080), { entryId: "e4", landingId: "l1", port: 1080, state: "ready", latencyMs: 15, samples: 3, checkedAt: new Date(now - 240_000).toISOString() }],
      [latencyKey("e6", "l1", 1080), { entryId: "e6", landingId: "l1", port: 1080, state: "unavailable", samples: 0 }],
    ]);

    const model = buildTopologyModel({ inventory: inv, names, latencies, now, latencyFailed: false, filter: "all" });
    expect(model.corridor.dense).toBe(true);
    expect(model.corridor.totalCount).toBe(8);
    expect(model.corridor.healthyCount).toBe(2);
    expect(model.corridor.unhealthyCount).toBe(1);
    expect(model.corridor.staleOrEmptyCount).toBe(2);
    expect(model.corridor.inactiveCount).toBe(3);
    expect(
      model.corridor.healthyCount +
        model.corridor.unhealthyCount +
        model.corridor.staleOrEmptyCount +
        model.corridor.inactiveCount,
    ).toBe(model.corridor.totalCount);

    // Nearest centerline selection is restricted strictly to the common horizontal corridor span
    const first = model.twoHopEdges[0];
    const middle = model.twoHopEdges[4];
    expect(findNearestDenseTwoHopEdge(model.twoHopEdges, 520, first.corridorY)?.id).toBe(first.id);
    expect(findNearestDenseTwoHopEdge(model.twoHopEdges, 520, middle.corridorY)?.id).toBe(middle.id);
    expect(findNearestDenseTwoHopEdge(model.twoHopEdges, 100, first.corridorY)).toBeNull();
    // Fanned left/right transition curves (e.g. x=324, inside edge[4].corridorLeftX=316 but left of commonLeftX=332) return null
    expect(findNearestDenseTwoHopEdge(model.twoHopEdges, 324, middle.corridorY)).toBeNull();
    expect(findNearestDenseTwoHopEdge(model.twoHopEdges, 716, middle.corridorY)).toBeNull();

    // Wide uppercase ASCII names are conservatively truncated within pixel budget
    const wide = "W".repeat(26);
    const truncatedEntry = truncateSvgText(wide, 183, 12.5);
    expect(truncatedEntry.endsWith("…")).toBe(true);
    expect(estimateSvgTextWidth(truncatedEntry, 12.5)).toBeLessThanOrEqual(183);
    expect(truncateSvgText("synth-ap-relay-pool-2026", 258, 12.5)).toBe("synth-ap-relay-pool-2026");
  });

  it("matches full-key sourced IPv6 two-hop probes in production shape (bare IPv6, no landingAddress/ingressFamily) including unknown/pending attention consistency", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const entries = Array.from({ length: 6 }, (_, i) => ({ id: `e${i + 1}`, name: `Entry ${i + 1}` }));
    const inv: Inventory = {
      state: "owned",
      accounts: [],
      endpoints: [],
      nodes: [...entries, { id: "l-v6", name: "IPv6 Exit" }],
      runtimes: [
        ...entries.map((e) => ({ id: e.id, role: "entry", revision: "1", runtimeReady: true, reportedAt: "", peers: [] })),
        { id: "l-v6", certificateId: "a".repeat(64), role: "landing", revision: "1", runtimeReady: true, reportedAt: "", peers: [] },
      ],
      // Production shape: ordinary two-hop BusinessRoutes omit landingAddress and ingressFamily
      routes: entries.map((e, i) => ({
        id: `rt-v6-${i + 1}`,
        accountId: "a1",
        entryId: e.id,
        egressId: "l-v6",
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      })),
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const latencies = new Map<string, RouteLatency>([
      // Online sourced IPv6 probe with bare IPv6 address (real control/route_latency.go shape)
      [
        latencyKey("e1", "l-v6", 24000, "2001:db8::1", "2001:db8::20"),
        { entryId: "e1", landingId: "l-v6", port: 24000, source: "2001:db8::1", address: "2001:db8::20", state: "ready", latencyMs: 18, samples: 3, checkedAt: new Date(now - 3_000).toISOString() },
      ],
      // Slow (>100ms) sourced IPv6 probe
      [
        latencyKey("e2", "l-v6", 24000, "2001:db8::2", "2001:db8::20"),
        { entryId: "e2", landingId: "l-v6", port: 24000, source: "2001:db8::2", address: "2001:db8::20", state: "ready", latencyMs: 135, samples: 3, checkedAt: new Date(now - 3_000).toISOString() },
      ],
      // Offline sourced IPv6 probe
      [
        latencyKey("e3", "l-v6", 24000, "2001:db8::3", "2001:db8::20"),
        { entryId: "e3", landingId: "l-v6", port: 24000, source: "2001:db8::3", address: "2001:db8::20", state: "unavailable", samples: 0 },
      ],
      // Matched sourced IPv6 probes still waiting for first sample (unknown / pending)
      [
        latencyKey("e4", "l-v6", 24000, "2001:db8::4", "2001:db8::20"),
        { entryId: "e4", landingId: "l-v6", port: 24000, source: "2001:db8::4", address: "2001:db8::20", state: "unknown", samples: 0 },
      ],
      [
        latencyKey("e5", "l-v6", 24000, "2001:db8::5", "2001:db8::20"),
        { entryId: "e5", landingId: "l-v6", port: 24000, source: "2001:db8::5", address: "2001:db8::20", state: "pending", samples: 0 },
      ],
      // e6 has no latency entry at all
    ]);

    const model = buildTopologyModel({ inventory: inv, names, latencies, now, latencyFailed: false, filter: "all" });
    expect(model.corridor.dense).toBe(true);
    expect(model.corridor.totalCount).toBe(6);
    expect(model.corridor.healthyCount).toBe(2);
    expect(model.corridor.inactiveCount).toBe(1);
    expect(model.corridor.staleOrEmptyCount).toBe(3);
    expect(model.twoHopEdges[0].latencyState).toBe("ready");
    expect(model.twoHopEdges[0].latencyMs).toBe(18);
    expect(model.twoHopEdges[1].latencyState).toBe("slow");
    expect(model.twoHopEdges[2].latencyState).toBe("unavailable");
    expect(model.twoHopEdges[3].latencyState).toBe("no-sample");
    expect(model.twoHopEdges[4].latencyState).toBe("no-sample");
    expect(model.twoHopEdges[5].latencyState).toBe("no-sample");

    // Attention filter shares evaluateTwoHopLatencyState: healthy e1/e2 are excluded, while offline e3,
    // waiting-for-first-sample e4 (unknown) / e5 (pending), and missing e6 are ALL included consistently!
    const attention = buildTopologyModel({ inventory: inv, names, latencies, now, latencyFailed: false, filter: "attention" });
    expect(attention.twoHopEdges.map((e) => e.entryId)).toEqual(["e3", "e4", "e5", "e6"]);
  });

  it("avoids 2D pill collisions for multi-legacy-relay endpoints, preserves full pool counts under attention, and aligns group status counts", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const entries = Array.from({ length: 5 }, (_, i) => ({ id: `e${i + 1}`, name: `Entry ${i + 1}` }));
    const landings = [
      { id: "l1", name: "Landing 1" },
      { id: "l2", name: "Landing 2" },
    ];
    const relays = [
      { id: "r-leg-1", name: "Legacy Relay 1" },
      { id: "r-leg-2", name: "Legacy Relay 2" },
      { id: "r-leg-3", name: "Legacy Relay 3" },
      { id: "r-pool-ok", name: "Pool Relay Ready" },
      { id: "r-pool-drained", name: "Pool Relay Drained" },
    ];
    const inv: Inventory = {
      state: "owned",
      accounts: [],
      endpoints: [],
      nodes: [...entries, ...relays, ...landings],
      runtimes: [
        ...entries.map((e) => ({ id: e.id, role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
        ...relays.map((r) => ({ id: r.id, certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
        ...landings.map((l) => ({ id: l.id, certificateId: "b".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
      ],
      relayPools: [
        {
          id: "pool-mixed",
          name: "Mixed Alert Pool",
          revision: "2",
          strategy: { expected: 1, maxRttMs: 500 },
          routeIds: ["rt-pooled-healthy"],
          revocation: { pendingEntries: ["e1"], pendingLandings: [], complete: false },
          members: [
            { nodeId: "r-pool-ok", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true },
            { nodeId: "r-pool-drained", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.2", egressIpv4: "198.51.100.2", drained: true, drainReason: "maintenance", nodeSuspended: false, runtimeReady: true },
          ],
        },
      ],
      observatoryPaths: [
        {
          entryId: "e1",
          grantId: "rt-pooled-healthy",
          poolId: "pool-mixed",
          relayNodeId: "r-pool-ok",
          egressId: "l1",
          outboundTag: "pool-mixed:r-pool-ok",
          alive: true,
          delayMs: 22,
          allSamples: 3,
          failedSamples: 0,
          sampledAt: new Date(now - 3_000).toISOString(),
        },
      ],
      routes: [
        // 5 two-hop routes to l1 with mixed exact states: ready, slow, unreachable, no-sample, unavailable
        ...entries.map((e, i): Route => ({
          id: `rt-2h-${i + 1}`,
          accountId: "a1",
          entryId: e.id,
          egressId: "l1",
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        })),
        // Healthy admitted pooled route on a pool that also has an independent revocation/drained alert
        {
          id: "rt-pooled-healthy",
          accountId: "a1",
          entryId: "e1",
          egressId: "l1",
          relayPoolId: "pool-mixed",
          activeRelays: 1,
          activeRelayIds: ["r-pool-ok"],
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
        // Same entry e1 -> two adjacent legacy relays r-leg-1 & r-leg-2, both -> same landing l2
        { id: "rt-leg-a", accountId: "a1", entryId: "e1", egressId: "l2", relayId: "r-leg-1", port: 24001, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-leg-b", accountId: "a1", entryId: "e1", egressId: "l2", relayId: "r-leg-2", port: 24001, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const latencies = new Map<string, RouteLatency>([
      [latencyKey("e1", "l1", 24000), { entryId: "e1", landingId: "l1", port: 24000, state: "ready", latencyMs: 14, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
      [latencyKey("e2", "l1", 24000), { entryId: "e2", landingId: "l1", port: 24000, state: "ready", latencyMs: 145, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
      [latencyKey("e3", "l1", 24000), { entryId: "e3", landingId: "l1", port: 24000, state: "unreachable", samples: 0, checkedAt: new Date(now - 2_000).toISOString() }],
      // e4: no-sample
      [latencyKey("e5", "l1", 24000), { entryId: "e5", landingId: "l1", port: 24000, state: "unavailable", samples: 0 }],
    ]);

    const allModel = buildTopologyModel({ inventory: inv, names, latencies, now, latencyFailed: false, filter: "all" });

    // Same-endpoint dual legacy relay branches separate cleanly in 2D without overlapping click areas
    for (const side of ["entry", "landing"] as const) {
      const sideBranches = allModel.legacyBranches.filter((b) => b.side === side);
      expect(sideBranches).toHaveLength(2);
      expect(sideBranches.every((b) => !b.labelHidden)).toBe(true);
      const [a, b] = sideBranches;
      expect(Math.abs(a.labelX - b.labelX) < 46 && Math.abs(a.labelY - b.labelY) < 20).toBe(false);
    }

    // Group status counts match corridor classification exactly (slow counted in healthy + slowCount, unavailable in inactive)
    expect(allModel.twoHopGroups).toHaveLength(1);
    expect(allModel.twoHopGroups[0].status).toEqual({
      healthyCount: 2,
      slowCount: 1,
      unhealthyCount: 1,
      staleOrEmptyCount: 1,
      inactiveCount: 1,
    });
    expect(allModel.corridor.healthyCount).toBe(2);
    expect(allModel.corridor.slowCount).toBe(1);
    expect(allModel.corridor.inactiveCount).toBe(1);

    // Dense 3x3 legacy bipartite mesh guarantees zero overlaps among all visible pills and hides colliding extras
    const denseInv: Inventory = {
      ...inv,
      routes: [
        ...["e1", "e2", "e3"].flatMap((eid) =>
          ["r-leg-1", "r-leg-2", "r-leg-3"].map((rid): Route => ({
            id: `mesh-${eid}-${rid}`,
            accountId: "a1",
            entryId: eid,
            egressId: "l2",
            relayId: rid,
            port: 24001,
            enabled: true,
            hideNative: false,
            state: "verified",
          })),
        ),
      ],
    };
    const denseModel = buildTopologyModel({ inventory: denseInv, names, latencies: new Map(), now, latencyFailed: false, filter: "all" });
    const entryDenseBranches = denseModel.legacyBranches.filter((b) => b.side === "entry");
    const hiddenEntryBranches = entryDenseBranches.filter((b) => b.labelHidden);
    expect(hiddenEntryBranches.length).toBeGreaterThan(0);
    const visibleEntryBranches = entryDenseBranches.filter((b) => !b.labelHidden);
    for (let i = 0; i < visibleEntryBranches.length; i++) {
      for (let j = i + 1; j < visibleEntryBranches.length; j++) {
        const a = visibleEntryBranches[i];
        const b = visibleEntryBranches[j];
        expect(Math.abs(a.labelX - b.labelX) < 46 && Math.abs(a.labelY - b.labelY) < 20).toBe(false);
      }
    }

    // Attention filter: healthy admitted route is excluded from allFullPaths, while pool stays visible due to revocation/drained member;
    // pool node preserves full admittedRouteCount = 1 instead of falsely dropping to 0.
    const attention = buildTopologyModel({ inventory: inv, names, latencies, now, latencyFailed: false, filter: "attention" });
    expect(attention.allFullPaths).toHaveLength(0);
    expect(attention.pools).toHaveLength(1);
    expect(attention.pools[0].admittedRouteCount).toBe(1);
    expect(attention.pools[0].pendingCutoverCount).toBe(0);

    // Compatibility: activeRelays-only route (without activeRelayIds) outside entryFilter still counts via lightweight full-pool check
    const compatInv: Inventory = {
      ...inv,
      routes: [
        {
          id: "rt-pooled-compat-e1",
          accountId: "a1",
          entryId: "e1",
          egressId: "l1",
          relayPoolId: "pool-mixed",
          activeRelays: 1,
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
        {
          id: "rt-pooled-unadmitted-e2",
          accountId: "a1",
          entryId: "e2",
          egressId: "l1",
          relayPoolId: "pool-mixed",
          activeRelays: 0,
          activeRelayIds: [],
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
      ],
    };
    const scopedModel = buildTopologyModel({
      inventory: compatInv,
      names,
      latencies: new Map(),
      now,
      latencyFailed: false,
      filter: "all",
      entryFilter: "e2",
    });
    expect(scopedModel.pools).toHaveLength(1);
    expect(scopedModel.pools[0].admittedRouteCount).toBe(1);
  });

  it("buildRouteOverview derives direct, active pooled, and legacy groups from TopologyModel without listing unused target pools as active routes", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const entries = Array.from({ length: 16 }, (_, i) => ({ id: `ov-e${i + 1}`, name: `入口 ${i + 1}` }));
    const landings = [
      { id: "ov-hk", name: "模拟香港" },
      { id: "ov-la", name: "模拟 LA" },
      { id: "ov-sjc", name: "模拟 SJC" },
      { id: "ov-jp", name: "模拟日本" },
      { id: "ov-sg", name: "模拟新加坡" },
      { id: "ov-tw", name: "模拟台湾" },
    ];
    const inv: Inventory = {
      state: "owned",
      accounts: [],
      endpoints: [],
      nodes: [...entries, ...landings],
      runtimes: [
        ...entries.map((e) => ({ id: e.id, role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
        ...landings.map((l) => ({ id: l.id, certificateId: "a".repeat(64), role: "landing", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
      ],
      relayPools: [
        {
          id: "pool-target-zero",
          name: "待切入目标池",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          routeIds: [],
          members: [{ nodeId: "ov-hk", certificateId: "a".repeat(64), ingressIpv6: "2001:db8::1", egressIpv6: "2001:db8::1", drained: false, nodeSuspended: false, runtimeReady: true }],
        },
        {
          id: "pool-standby-empty",
          name: "闲置备用池",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          routeIds: [],
          members: [],
        },
      ],
      routes: [
        ...entries.map((e, i): Route => ({
          id: `ov-2h-${i + 1}`,
          accountId: "a1",
          entryId: e.id,
          egressId: i < 7 ? "ov-hk" : i < 13 ? "ov-la" : "ov-sjc",
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        })),
        ...entries.slice(0, 6).flatMap((e, ei) =>
          ["ov-jp", "ov-sg", "ov-tw"].map((lid, li): Route => ({
            id: `ov-leg-${ei + 1}-${li + 1}`,
            accountId: "a1",
            entryId: e.id,
            egressId: lid,
            relayId: "ov-hk",
            pendingRelayPoolId: "pool-target-zero",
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
      entries.slice(0, 15).map((e, i) => {
        const lid = i < 7 ? "ov-hk" : i < 13 ? "ov-la" : "ov-sjc";
        return [
          latencyKey(e.id, lid, 24000),
          { entryId: e.id, landingId: lid, port: 24000, state: "ready", latencyMs: 10 + i * 2, samples: 3, checkedAt: new Date(now - 2_000).toISOString() },
        ];
      }),
    );

    const model = buildTopologyModel({ inventory: inv, names, latencies, now, latencyFailed: false, filter: "all" });
    const overview = buildRouteOverview(model, names, inv);

    // 3 direct exit groups (7 / 6 / 3) + 1 legacy relay group (18 = 6+6+6); 0-admitted target pool is NOT a 5th active group!
    expect(overview.directGroupCount).toBe(3);
    expect(overview.pooledGroupCount).toBe(0);
    expect(overview.legacyGroupCount).toBe(1);
    expect(overview.groups).toHaveLength(4);
    expect(overview.totalRouteCount).toBe(34);
    expect(overview.unusedStandbyPoolCount).toBe(1);

    // Configured pools expose EVERY configured pool exactly once with factual status & counts (never counting pending as switched)
    expect(overview.configuredPools).toHaveLength(2);
    const pendingPool = overview.configuredPools.find((p) => p.poolId === "pool-target-zero")!;
    expect(pendingPool.statusKind).toBe("pending-cutover");
    expect(pendingPool.availableMemberCount).toBe(1);
    expect(pendingPool.switchedRouteCount).toBe(0);
    expect(pendingPool.pendingCutoverCount).toBe(18);
    expect(pendingPool.pendingDestinations).toHaveLength(3);
    expect(pendingPool.pendingDestinations.map((d) => [d.landingId, d.edges.length])).toEqual(expect.arrayContaining([
      ["ov-jp", 6],
      ["ov-sg", 6],
      ["ov-tw", 6],
    ]));
    const standbyPool = overview.configuredPools.find((p) => p.poolId === "pool-standby-empty")!;
    expect(standbyPool.statusKind).toBe("unbound");
    expect(standbyPool.totalMemberCount).toBe(0);
    expect(standbyPool.switchedRouteCount).toBe(0);
    expect(standbyPool.pendingCutoverCount).toBe(0);

    const directGroups = overview.groups.filter((g) => g.kind === "direct");
    expect(directGroups.map((g) => [g.landingId, g.edges.length])).toEqual([
      ["ov-hk", 7],
      ["ov-la", 6],
      ["ov-sjc", 3],
    ]);
    // Unprobed SJC route stays staleOrEmptyCount=1 (never fabricated healthy)
    expect(directGroups[2].status.healthyCount).toBe(2);
    expect(directGroups[2].status.staleOrEmptyCount).toBe(1);

    const legacyGroup = overview.groups.find((g) => g.kind === "legacy")!;
    expect(legacyGroup.relayNodeId).toBe("ov-hk");
    expect(legacyGroup.edges).toHaveLength(18);
    expect(legacyGroup.pendingCount).toBe(18);
    expect(legacyGroup.pendingPoolNames).toEqual(["待切入目标池"]);
    expect(legacyGroup.destinations).toHaveLength(3);
    expect(legacyGroup.destinations.map((d) => [d.landingId, d.edges.length])).toEqual(expect.arrayContaining([
      ["ov-jp", 6],
      ["ov-sg", 6],
      ["ov-tw", 6],
    ]));

    // When a pool DOES carry an active admitted route AND also receives pending legacy cutovers,
    // both cards appear cleanly with no double-counting.
    const coexInv: Inventory = {
      ...inv,
      observatoryPaths: [
        {
          entryId: "ov-e1",
          grantId: "ov-pooled-1",
          poolId: "pool-target-zero",
          relayNodeId: "ov-hk",
          egressId: "ov-jp",
          outboundTag: "pool-target-zero:ov-hk",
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
          accountId: "a1",
          entryId: "ov-e1",
          egressId: "ov-jp",
          relayPoolId: "pool-target-zero",
          activeRelays: 1,
          activeRelayIds: ["ov-hk"],
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
      ],
    };
    const coexModel = buildTopologyModel({ inventory: coexInv, names, latencies, now, latencyFailed: false, filter: "all" });
    const coexOverview = buildRouteOverview(coexModel, names, coexInv);
    expect(coexOverview.pooledGroupCount).toBe(1);
    expect(coexOverview.totalRouteCount).toBe(35);
    const pooledGroup = coexOverview.groups.find((g) => g.kind === "pooled")!;
    expect(pooledGroup.routes).toHaveLength(1);
    expect(pooledGroup.healthyRouteCount).toBe(1);
    expect(pooledGroup.minLatencyMs).toBe(28);
    expect(pooledGroup.pendingCutoverCount).toBe(18);
    const coexConfigured = coexOverview.configuredPools.find((p) => p.poolId === "pool-target-zero")!;
    expect(coexConfigured.statusKind).toBe("active");
    expect(coexConfigured.switchedRouteCount).toBe(1);
    expect(coexConfigured.pendingCutoverCount).toBe(18);
    expect(coexConfigured.destinations).toEqual([{ landingId: "ov-jp", name: "模拟日本", count: 1 }]);
  });

  it("buildRouteOverview enforces route readiness over probe telemetry, derives admitted relay union, and deduplicates IPv4 split grants", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [],
      endpoints: [],
      nodes: [
        { id: "e-quota", name: "Entry Quota" },
        { id: "e-split", name: "Entry Split" },
        { id: "r-compat", name: "Relay Compat" },
        { id: "r-incompat", name: "Relay Incompat" },
        { id: "r-leg", name: "Legacy Relay" },
        { id: "l-v6", name: "Exit Primary V6" },
        { id: "l-v4", name: "Exit Split V4" },
        { id: "l-pool", name: "Exit Pooled" },
        { id: "l-leg", name: "Exit Legacy" },
      ],
      runtimes: [
        { id: "e-quota", role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "e-split", role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        ...["r-compat", "r-incompat", "r-leg", "l-v6", "l-v4", "l-pool", "l-leg"].map((id) => ({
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
          id: "pool-partial",
          name: "Partial Compat Pool",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          routeIds: ["rt-pool-compat", "rt-pool-susp"],
          members: [
            { nodeId: "r-compat", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true },
            { nodeId: "r-incompat", certificateId: "a".repeat(64), ingressIpv6: "2001:db8::99", egressIpv6: "2001:db8::99", drained: false, nodeSuspended: false, runtimeReady: true },
          ],
        },
        {
          id: "pool-blocked-online",
          name: "Online Member Empty Candidate Pool",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          routeIds: ["rt-pool-blocked"],
          members: [
            { nodeId: "r-incompat", certificateId: "a".repeat(64), ingressIpv6: "2001:db8::99", egressIpv6: "2001:db8::99", drained: false, nodeSuspended: false, runtimeReady: true },
          ],
        },
      ],
      observatoryPaths: [
        {
          entryId: "e-split",
          grantId: "rt-pool-compat",
          poolId: "pool-partial",
          relayNodeId: "r-compat",
          egressId: "l-pool",
          outboundTag: "pool-partial:r-compat",
          alive: true,
          delayMs: 30,
          allSamples: 3,
          failedSamples: 0,
          sampledAt: new Date(now - 2_000).toISOString(),
        },
        // Visible observatory sample on a temporarily-suspended pooled route MUST NOT report healthy
        {
          entryId: "e-quota",
          grantId: "rt-pool-susp",
          poolId: "pool-partial",
          relayNodeId: "r-compat",
          egressId: "l-pool",
          outboundTag: "pool-partial:r-compat",
          alive: true,
          delayMs: 19,
          allSamples: 3,
          failedSamples: 0,
          sampledAt: new Date(now - 2_000).toISOString(),
        },
      ],
      routes: [
        // 1. Quota-exhausted policy-disabled direct route sharing a healthy peer RTT
        { id: "rt-quota-2h", accountId: "a-quota", entryId: "e-quota", egressId: "l-v6", port: 24000, enabled: true, hideNative: false, state: "policy-disabled" },
        // 2. Cross-exit IPv4 split grant (1 grant, 2 landing edges: l-v6 + l-v4)
        { id: "rt-split-2h", accountId: "a-ok", entryId: "e-split", egressId: "l-v6", ipv4EgressId: "l-v4", port: 24000, ipv4Port: 24000, enabled: true, hideNative: false, state: "verified" },
        // 3. Verified pooled route admitting ONLY r-compat (NOT online r-incompat)
        { id: "rt-pool-compat", accountId: "a-ok", entryId: "e-split", egressId: "l-pool", relayPoolId: "pool-partial", activeRelays: 1, activeRelayIds: ["r-compat"], port: 24000, enabled: true, hideNative: false, state: "verified" },
        // 4. Temporarily-suspended pooled route with visible observatory sample
        { id: "rt-pool-susp", accountId: "a-ok", entryId: "e-quota", egressId: "l-pool", relayPoolId: "pool-partial", activeRelays: 1, activeRelayIds: ["r-compat"], port: 24000, enabled: true, hideNative: false, state: "temporarily-suspended" },
        // 5. Blocked pooled route (online member r-incompat, yet 0 admitted candidates; control/business.go emits state="unverified")
        { id: "rt-pool-blocked", accountId: "a-ok", entryId: "e-split", egressId: "l-pool", relayPoolId: "pool-blocked-online", activeRelays: 0, activeRelayIds: [], port: 24000, enabled: true, hideNative: false, state: "unverified" },
        // 6. Legacy 3-hop unverified grant even though all 3 hosts are runtimeReady=true
        { id: "rt-leg-unverified", accountId: "a-ok", entryId: "e-split", egressId: "l-leg", relayId: "r-leg", port: 24001, enabled: true, hideNative: false, state: "unverified" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const latencies = new Map<string, RouteLatency>([
      // Shared peer healthy RTT for quota-policy-disabled route MUST NOT count as healthy!
      [latencyKey("e-quota", "l-v6", 24000), { entryId: "e-quota", landingId: "l-v6", port: 24000, state: "ready", latencyMs: 11, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
      [latencyKey("e-split", "l-v6", 24000), { entryId: "e-split", landingId: "l-v6", port: 24000, state: "ready", latencyMs: 25, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
      [latencyKey("e-split", "l-v4", 24000), { entryId: "e-split", landingId: "l-v4", port: 24000, state: "ready", latencyMs: 31, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
    ]);

    const model = buildTopologyModel({ inventory: inv, names, latencies, now, latencyFailed: false, filter: "all" });
    const overview = buildRouteOverview(model, names, inv);

    // Deduplicated totalRouteCount = 6 unique grants (NOT 7 from IPv4 split grant double-counting!)
    expect(overview.totalRouteCount).toBe(6);
    expect(overview.splitPathCount).toBe(1);

    // Direct exit l-v6: 1 verified healthy (25ms) + 1 policy-disabled (11ms ignored!)
    const v6Group = overview.groups.find((g) => g.kind === "direct" && g.landingId === "l-v6");
    expect(v6Group && v6Group.kind === "direct").toBe(true);
    if (v6Group?.kind === "direct") {
      expect(v6Group.overviewStatus.healthyCount).toBe(1);
      expect(v6Group.overviewStatus.policyDisabledCount).toBe(1);
      expect(v6Group.minLatencyMs).toBe(25);
      expect(v6Group.maxLatencyMs).toBe(25);
      expect(v6Group.needsAttention).toBe(true);
    }

    // Direct split exit l-v4 marks splitEdgeCount=1
    const v4Group = overview.groups.find((g) => g.kind === "direct" && g.landingId === "l-v4");
    expect(v4Group?.kind === "direct" && v4Group.splitEdgeCount === 1).toBe(true);

    // Partial compat pool: admittedRelayNames contains ONLY r-compat (NOT online incompatible r-incompat),
    // and suspended route's 19ms sample is NOT counted as healthy!
    const partialPool = overview.groups.find((g) => g.kind === "pooled" && g.poolId === "pool-partial");
    expect(partialPool && partialPool.kind === "pooled").toBe(true);
    if (partialPool?.kind === "pooled") {
      expect(partialPool.admittedRelayNames).toEqual(["Relay Compat"]);
      expect(partialPool.healthyRouteCount).toBe(1);
      expect(partialPool.suspendedRouteCount).toBe(1);
      expect(partialPool.minLatencyMs).toBe(30);
      expect(partialPool.maxLatencyMs).toBe(30);
      expect(partialPool.needsAttention).toBe(true);
    }

    // Blocked pool with online incompatible member keeps admittedRelayNames=[] and blockedRouteCount=1
    const blockedPool = overview.groups.find((g) => g.kind === "pooled" && g.poolId === "pool-blocked-online");
    expect(blockedPool && blockedPool.kind === "pooled").toBe(true);
    if (blockedPool?.kind === "pooled") {
      expect(blockedPool.poolNode.activeMemberCount).toBe(1);
      expect(blockedPool.admittedRelayNames).toEqual([]);
      expect(blockedPool.blockedRouteCount).toBe(1);
      expect(blockedPool.unverifiedRouteCount).toBe(0);
    }
    const blockedConfigured = overview.configuredPools.find((p) => p.poolId === "pool-blocked-online")!;
    expect(blockedConfigured.statusKind).toBe("unavailable");
    expect(blockedConfigured.availableMemberCount).toBe(1);
    expect(blockedConfigured.switchedRouteCount).toBe(1);

    const offlineInventory: Inventory = {
      ...inv,
      relayPools: inv.relayPools?.map((pool) => pool.id === "pool-blocked-online"
        ? { ...pool, members: pool.members.map((member) => ({ ...member, runtimeReady: false })) }
        : pool),
      runtimes: inv.runtimes.map((node) => node.id === "r-incompat" ? { ...node, runtimeReady: false } : node),
    };
    const offlineRoute = offlineInventory.routes.find((route) => route.id === "rt-pool-blocked")!;
    expect(summarizePooledRoute(offlineRoute, offlineInventory, now)).toMatchObject({
      blockedByEmptyPool: true, awaitingAdmission: false,
    });
    const offlineTopology = buildTopologyModel({ inventory: offlineInventory, names, latencies, now, latencyFailed: false, filter: "all" });
    const offlinePool = buildRouteOverview(offlineTopology, names, offlineInventory)
      .configuredPools.find((pool) => pool.poolId === "pool-blocked-online");
    expect(offlinePool).toMatchObject({ statusKind: "unavailable", availableMemberCount: 0 });

    const syncingInventory = {
      ...inv,
      routes: inv.routes.map((route) => route.id === "rt-pool-blocked" ? { ...route, state: "reconciling" } : route),
    };
    const syncingTopology = buildTopologyModel({ inventory: syncingInventory, names, latencies, now, latencyFailed: false, filter: "all" });
    const syncingPool = buildRouteOverview(syncingTopology, names, syncingInventory)
      .groups.find((group) => group.kind === "pooled" && group.poolId === "pool-blocked-online");
    expect(syncingPool).toMatchObject({ blockedRouteCount: 0, unverifiedRouteCount: 1 });

    for (const excluded of [{ drained: true }, { nodeSuspended: true }]) {
      const blockedInventory = {
        ...syncingInventory,
        relayPools: (syncingInventory.relayPools ?? []).map((pool) => pool.id === "pool-blocked-online"
          ? { ...pool, members: pool.members.map((member) => ({ ...member, ...excluded })) }
          : pool),
      };
      const blockedTopology = buildTopologyModel({ inventory: blockedInventory, names, latencies, now, latencyFailed: false, filter: "all" });
      const excludedPool = buildRouteOverview(blockedTopology, names, blockedInventory)
        .groups.find((group) => group.kind === "pooled" && group.poolId === "pool-blocked-online");
      expect(excludedPool).toMatchObject({ blockedRouteCount: 1, unverifiedRouteCount: 0 });
    }

    const partialConfigured = overview.configuredPools.find((p) => p.poolId === "pool-partial")!;
    expect(partialConfigured.statusKind).toBe("active");
    expect(partialConfigured.members.map((m) => [m.slot.nodeId, m.status, m.admittedByRoutes])).toEqual([
      ["r-compat", "available", true],
      ["r-incompat", "available", false],
    ]);

    // Legacy 3-hop unverified grant does NOT count as activeRunning even with all 3 hosts runtimeReady=true
    const legacyGroup = overview.groups.find((g) => g.kind === "legacy");
    expect(legacyGroup && legacyGroup.kind === "legacy").toBe(true);
    if (legacyGroup?.kind === "legacy") {
      expect(legacyGroup.activeRunningCount).toBe(0);
      expect(legacyGroup.unverifiedCount).toBe(1);
      expect(legacyGroup.needsAttention).toBe(true);
    }

    // Existing route whose host/receipt later times out (state="unverified" + probe="unavailable")
    // reports offline/not-ready evidence instead of misclassifying as unverified/never-activated.
    const offlineInv: Inventory = {
      ...inv,
      routes: [
        { id: "rt-dropped-2h", accountId: "a-ok", entryId: "e-split", egressId: "l-v6", port: 24000, enabled: true, hideNative: false, state: "unverified" },
      ],
    };
    const offlineLatencies = new Map<string, RouteLatency>([
      [latencyKey("e-split", "l-v6", 24000), { entryId: "e-split", landingId: "l-v6", port: 24000, state: "unavailable", samples: 0 }],
    ]);
    const offlineOverview = buildRouteOverview(
      buildTopologyModel({ inventory: offlineInv, names, latencies: offlineLatencies, now, latencyFailed: false, filter: "all" }),
      names,
      offlineInv,
    );
    const droppedGroup = offlineOverview.groups[0];
    expect(droppedGroup.kind).toBe("direct");
    if (droppedGroup.kind === "direct") {
      expect(droppedGroup.overviewStatus.offlineCount).toBe(1);
      expect(droppedGroup.overviewStatus.unverifiedCount).toBe(0);
      expect(droppedGroup.overviewStatus.healthyCount).toBe(0);
    }
  });
});

describe("topology drag-to-pool candidate helpers", () => {
  it("uses public interface addresses of the exact managed host and leaves ambiguous families unset", () => {
    const runtime = {
      id: "relay-runtime", hostId: "relay-host", role: "landing",
      revision: "1", runtimeReady: true, reportedAt: "", peers: [], certificateId: "b".repeat(64),
      egressIp: "203.0.113.10",
    };
    const publicV4 = { address: "198.51.100.10", kind: "public" as const, interface: "eth0", observedAt: "" };
    const publicV6 = { ...publicV4, address: "2001:db8::10" };
    const inventory = {
      nodes: [{ id: "relay-host", name: "Test relay", centerAgentId: "managed-relay" }],
      runtimes: [runtime, { ...runtime, id: "unbound", hostId: "unbound" }],
    };
    const addresses = relayHostAddressesByNode(inventory, [
      { id: "relay-runtime", networkCandidates: [{ ...publicV4, address: "198.51.100.20" }] },
      { id: "managed-relay", networkCandidates: [
        publicV4, publicV4, publicV6, { ...publicV6, address: "2001:db8::11" },
        { ...publicV4, address: "100.64.0.10", kind: "headscale" },
      ] },
    ]);
    expect(addresses.has("unbound")).toBe(false);
    expect(addresses.get(runtime.id)).toEqual({ ipv4: ["198.51.100.10"], ipv6: ["2001:db8::10", "2001:db8::11"] });
    expect(buildDefaultRelayPoolMember(runtime, addresses.get(runtime.id))).toEqual({
      nodeId: runtime.id,
      certificateId: runtime.certificateId,
      ingressIpv4: "198.51.100.10",
      ingressIpv6: undefined,
      egressIpv4: "203.0.113.10",
      egressIpv6: undefined,
    });
    expect(buildDefaultRelayPoolMember(
      { ...runtime, publicIpv4: "198.51.100.30" },
      addresses.get(runtime.id),
    )?.ingressIpv4).toBe("198.51.100.30");
    expect(relayHostAddressesByNode(inventory, [
      { id: "managed-relay", credentialRevoked: true, networkCandidates: [publicV4] },
    ]).size).toBe(0);
  });

  it("validates candidate runtimes and builds shared default member addresses consistently", () => {
    const entryRt = { id: "e-1", role: "entry", revision: "1", runtimeReady: true, reportedAt: "", peers: [], certificateId: "a".repeat(64) };
    const uncertifiedLanding = { id: "l-0", role: "landing", revision: "1", runtimeReady: true, reportedAt: "", peers: [] };
    const v4EgressLanding = {
      id: "l-1",
      role: "landing",
      certificateId: "b".repeat(64),
      revision: "2",
      runtimeReady: true,
      reportedAt: "",
      peers: [],
      publicIpv4: "198.51.100.10",
      publicIpv6: "2001:db8::10",
      egressIp: "203.0.113.10",
    };
    const v6EgressLanding = {
      id: "l-2",
      role: "landing",
      certificateId: "c".repeat(64),
      revision: "2",
      runtimeReady: true,
      reportedAt: "",
      peers: [],
      publicIpv4: "198.51.100.20",
      publicIpv6: "2001:db8::20",
      egressIp: "2001:db8::200",
    };

    expect(isRelayPoolCandidateRuntime(undefined)).toBe(false);
    expect(isRelayPoolCandidateRuntime(entryRt)).toBe(false);
    expect(isRelayPoolCandidateRuntime(uncertifiedLanding)).toBe(false);
    expect(isRelayPoolCandidateRuntime(v4EgressLanding)).toBe(true);
    expect(buildDefaultRelayPoolMember(entryRt)).toBeNull();
    expect(buildDefaultRelayPoolMember(uncertifiedLanding)).toBeNull();

    expect(buildDefaultRelayPoolMember(v4EgressLanding)).toEqual({
      nodeId: "l-1",
      certificateId: "b".repeat(64),
      ingressIpv4: "198.51.100.10",
      ingressIpv6: "2001:db8::10",
      egressIpv4: "203.0.113.10",
      egressIpv6: "2001:db8::10",
    });
    expect(buildDefaultRelayPoolMember(v6EgressLanding)).toEqual({
      nodeId: "l-2",
      certificateId: "c".repeat(64),
      ingressIpv4: "198.51.100.20",
      ingressIpv6: "2001:db8::20",
      egressIpv4: "198.51.100.20",
      egressIpv6: "2001:db8::200",
    });
  });

  it("hit-tests pool rectangles accurately within padding and rejects outside points", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv = sampleInventory(now);
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const model = buildTopologyModel({ inventory: inv, names, latencies: new Map(), now, latencyFailed: false, filter: "all" });
    expect(model.pools.length).toBeGreaterThan(0);
    const pool = model.pools[0];
    expect(findPoolAtSvgPoint(model.pools, pool.x + pool.width / 2, pool.y + pool.height / 2)?.id).toBe(pool.id);
    expect(findPoolAtSvgPoint(model.pools, pool.x - 4, pool.y + 4, 6)?.id).toBe(pool.id);
    expect(findPoolAtSvgPoint(model.pools, pool.x - 20, pool.y - 20, 6)).toBeNull();
  });
});

describe("buildCorridorTopologyLayout", () => {
  it("counts unique hosts and dual-role hosts accurately, folds same-host direct-out cleanly, excludes unbound pools, and deduplicates multi-account pairs", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const entrySpecs = Array.from({ length: 19 }, (_, idx) => {
      const id = `c-e${idx + 1}`;
      const isDual = idx === 18;
      return {
        id,
        nodeId: isDual ? "c-l-sg" : id,
        name: isDual ? "合成新加坡双角色主机" : `合成入口 ${idx + 1}`,
      };
    });
    const landingSpecs = [
      { id: "c-l-hk", name: "合成香港中转枢纽" },
      { id: "c-l-la", name: "合成美西直连 A" },
      { id: "c-l-sv", name: "合成美西直连 B" },
      { id: "c-l-sg", name: "合成新加坡双角色主机" },
      { id: "c-l-tw", name: "合成台北出口" },
      { id: "c-l-jp", name: "合成东京出口" },
      { id: "c-l-sb1", name: "合成备选 1" },
      { id: "c-l-sb2", name: "合成备选 2" },
      { id: "c-l-sb3", name: "合成备选 3" },
      { id: "c-l-sb4", name: "合成备选 4" },
      { id: "c-l-sb5", name: "合成备选 5" },
    ];
    const routes: Route[] = [];
    let seq = 1;
    for (let i = 0; i < 6; i += 1) {
      const eid = entrySpecs[i].id;
      routes.push({ id: `r-${seq++}`, accountId: "a1", entryId: eid, egressId: "c-l-hk", port: 24000, enabled: true, hideNative: false, state: "verified" });
      for (const lid of ["c-l-sg", "c-l-tw", "c-l-jp"]) {
        routes.push({
          id: `r-${seq++}`,
          accountId: "a1",
          entryId: eid,
          relayId: "c-l-hk",
          egressId: lid,
          pendingRelayPoolId: "c-pool-unbound",
          pendingLegacyCutover: true,
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        });
      }
    }
    // Direct-only entry to HK hub
    routes.push({ id: `r-${seq++}`, accountId: "a1", entryId: entrySpecs[6].id, egressId: "c-l-hk", port: 24000, enabled: true, hideNative: false, state: "verified" });
    // 5 direct to LA + 4 direct to SV
    for (let i = 7; i < 12; i += 1) {
      routes.push({ id: `r-${seq++}`, accountId: "a1", entryId: entrySpecs[i].id, egressId: "c-l-la", port: 24000, enabled: true, hideNative: false, state: "verified" });
    }
    for (let i = 12; i < 16; i += 1) {
      routes.push({ id: `r-${seq++}`, accountId: "a1", entryId: entrySpecs[i].id, egressId: "c-l-sv", port: 24000, enabled: true, hideNative: false, state: "verified" });
    }
    // Duplicate pair across second account on LA should NOT duplicate entry cards or paths
    routes.push({ id: `r-${seq++}`, accountId: "a2", entryId: entrySpecs[7].id, egressId: "c-l-la", port: 24000, enabled: true, hideNative: false, state: "verified" });

    const inv: Inventory = {
      state: "owned",
      accounts: [
        { account: { id: "a1", displayName: "账户一", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
        { account: { id: "a2", displayName: "账户二", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
      ],
      endpoints: entrySpecs.map((e, i) => ({ id: `ep-${i + 1}`, entryId: e.id, nodeId: e.nodeId, name: e.name, retired: false })),
      nodes: [...entrySpecs.map((e) => ({ id: e.id, name: e.name })), ...landingSpecs],
      runtimes: [
        ...entrySpecs.map((e) => ({ id: e.id, role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
        ...landingSpecs.map((l) => ({ id: l.id, certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
      ],
      relayPools: [
        {
          id: "c-pool-unbound",
          name: "未绑定规划池",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          members: [{ nodeId: "c-l-hk", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true }],
          routeIds: [],
        },
      ],
      routes,
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const layout = buildCorridorTopologyLayout({ inventory: inv, names, latencies: new Map(), now, latencyFailed: false });

    // 29 unique physical hosts (22 active in corridors + 7 idle hosts; c-e19/c-l-sg is counted once as active)
    expect(layout.summary.uniqueHostCount).toBe(29);
    expect(layout.summary.activeHostCount).toBe(22);
    expect(layout.summary.idleHostCount).toBe(7);
    expect(layout.idleHosts).toHaveLength(7);
    expect(layout.idleHosts.some((h) => h.hostId === "c-l-sg")).toBe(false);

    // Unbound pool is excluded from active corridors; HK fixed-relay and HK direct-out split into two independent corridors
    expect(layout.summary.activePoolCount).toBe(0);
    expect(layout.corridors.map((c) => c.kind)).toEqual(["fixed-relay", "direct", "direct", "direct"]);
    expect(layout.corridors.map((c) => c.id)).toEqual([
      "corridor-relay-c-l-hk",
      "corridor-direct-c-l-hk",
      "corridor-direct-c-l-la",
      "corridor-direct-c-l-sv",
    ]);

    const hkRelayCorridor = layout.corridors[0];
    expect(hkRelayCorridor.hub?.transitCount).toBe(18);
    expect(hkRelayCorridor.hub?.hostId).toBe("c-l-hk");
    expect(hkRelayCorridor.hub?.pendingCutoverNote?.title).toContain("未绑定规划池");
    expect(hkRelayCorridor.headerBadge?.text).toContain("18 条待切换");
    expect(hkRelayCorridor.headerBadge?.text).toContain("0 条接入");
    expect(hkRelayCorridor.entries).toHaveLength(6);
    expect(hkRelayCorridor.exits).toHaveLength(3);
    expect(hkRelayCorridor.paths.every((p) => p.flowEligible)).toBe(true);

    const hkDirectCorridor = layout.corridors[1];
    expect(hkDirectCorridor.hub).toBeUndefined();
    expect(hkDirectCorridor.entries).toHaveLength(7);
    expect(hkDirectCorridor.entries.filter((e) => e.isHostRef)).toHaveLength(6);
    expect(hkDirectCorridor.entries.filter((e) => !e.isHostRef)).toHaveLength(1);
    const hkDirectExit = hkDirectCorridor.exits[0];
    expect(hkDirectExit).toMatchObject({
      landingId: "c-l-hk",
      hostId: "c-l-hk",
      name: "合成香港中转枢纽",
      sameHostDirectOut: true,
      isHostRef: true,
    });
    expect(hkDirectCorridor.paths.filter((p) => p.segment === "branch")).toHaveLength(7);
    expect(hkDirectCorridor.paths.filter((p) => p.segment === "trunk")).toHaveLength(1);
    expect(hkDirectCorridor.paths.filter((p) => p.arrowEnd)).toHaveLength(1);
    expect(hkDirectCorridor.paths.find((p) => p.segment === "trunk")).toMatchObject({
      id: "corridor-direct-out-c-l-hk",
      arrowEnd: true,
      landingIds: ["c-l-hk"],
    });

    // Multi-account duplicate pair on LA deduplicates entry cards to 5 (5 branches + 1 single right trunk = 6 paths, 1 arrowEnd)
    const laCorridor = layout.corridors.find((c) => c.id === "corridor-direct-c-l-la")!;
    expect(laCorridor.entries).toHaveLength(5);
    expect(laCorridor.paths.filter((p) => p.segment === "branch")).toHaveLength(5);
    expect(laCorridor.paths.filter((p) => p.segment === "trunk")).toHaveLength(1);
    expect(laCorridor.paths.filter((p) => p.arrowEnd)).toHaveLength(1);
    expect(laCorridor.paths).toHaveLength(6);
  });

  it("pairs fixed-relay and companion direct corridors by verified physical hostId even when runtime IDs differ", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [
        { account: { id: "a1", displayName: "A1", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
      ],
      endpoints: [
        { id: "ep-1", entryId: "e-shared", nodeId: "host-e-shared", name: "共享入口", retired: false },
        { id: "ep-2", entryId: "e-direct-only", nodeId: "host-e-direct", name: "仅直出入口", retired: false },
        { id: "ep-3", entryId: "e-us", nodeId: "host-e-us", name: "北美入口", retired: false },
      ],
      nodes: [
        { id: "host-e-shared", name: "共享入口" },
        { id: "host-e-direct", name: "仅直出入口" },
        { id: "host-e-us", name: "北美入口" },
        { id: "host-hub", name: "合成枢纽主机" },
        { id: "l-jp", name: "合成日本出口" },
        { id: "l-us", name: "合成北美直连" },
      ],
      runtimes: [
        { id: "e-shared", hostId: "host-e-shared", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: ["l-hub-direct"] },
        { id: "e-direct-only", hostId: "host-e-direct", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: ["l-hub-direct"] },
        { id: "e-us", hostId: "host-e-us", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: ["l-us"] },
        { id: "r-hub-relay", hostId: "host-hub", certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-hub-direct", hostId: "host-hub", certificateId: "b".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-jp", certificateId: "c".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-us", certificateId: "d".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
      ],
      relayPools: [],
      routes: [
        { id: "rt-relay", accountId: "a1", entryId: "e-shared", relayId: "r-hub-relay", egressId: "l-jp", port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-dir-shared", accountId: "a1", entryId: "e-shared", egressId: "l-hub-direct", port: 24000, enabled: true, hideNative: true, state: "verified" },
        { id: "rt-dir-only", accountId: "a1", entryId: "e-direct-only", egressId: "l-hub-direct", port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-us-1", accountId: "a1", entryId: "e-us", egressId: "l-us", port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-us-2", accountId: "a1", entryId: "e-direct-only", egressId: "l-us", port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-us-3", accountId: "a1", entryId: "e-shared", egressId: "l-us", port: 24000, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const layout = buildCorridorTopologyLayout({ inventory: inv, names, latencies: new Map(), now, latencyFailed: false });

    // Companion direct corridor for host-hub stays paired right after r-hub-relay even though l-us has more routes
    expect(layout.corridors.map((c) => c.id)).toEqual([
      "corridor-relay-r-hub-relay",
      "corridor-direct-l-hub-direct",
      "corridor-direct-l-us",
    ]);
    const companion = layout.corridors[1];
    expect(companion.exits[0]).toMatchObject({
      landingId: "l-hub-direct",
      hostId: "host-hub",
      sameHostDirectOut: true,
      isHostRef: true,
      badgeText: "同机落地",
    });
    // Shared entry from the relay corridor appears first and is marked as a host reference with hideNative preserved
    expect(companion.entries.map((e) => e.entryId)).toEqual(["e-shared", "e-direct-only"]);
    expect(companion.entries[0]).toMatchObject({ isHostRef: true, hideNative: true });
    expect(companion.entries[0].sublabel).toContain("隐藏单跳 VLESS");
    expect(companion.entries[1]).toMatchObject({ isHostRef: false });
  });

  it("models direct corridor partial availability, single-trunk traffic aggregation, and deduplicated global summary", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [
        { account: { id: "a1", displayName: "A1", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
      ],
      endpoints: [],
      nodes: [
        { id: "e-ready", name: "就绪入口" },
        { id: "e-unv", name: "待核验入口" },
        { id: "l-mix", name: "合成混态落地" },
      ],
      runtimes: [
        { id: "e-ready", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: ["l-mix"] },
        { id: "e-unv", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: ["l-mix"] },
        { id: "l-mix", certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
      ],
      relayPools: [],
      routes: [
        { id: "rt-ok", accountId: "a1", entryId: "e-ready", egressId: "l-mix", port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-unv", accountId: "a1", entryId: "e-unv", egressId: "l-mix", port: 24000, enabled: true, hideNative: false, state: "pending" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const routeTraffic = new Map([
      ["rt-ok", { state: "active" as const, uploadBytesPerSec: 1200, downloadBytesPerSec: 4800, sampledAt: new Date(now).toISOString(), windowMs: 10_000 }],
      ["rt-unv", { state: "active" as const, uploadBytesPerSec: 999, downloadBytesPerSec: 999, sampledAt: new Date(now).toISOString(), windowMs: 10_000 }],
    ]);
    const layout = buildCorridorTopologyLayout({ inventory: inv, names, latencies: new Map(), now, latencyFailed: false, routeTraffic });
    const corridor = layout.corridors[0];
    expect(corridor.directBadge).toMatchObject({ tone: "warning", partial: true });
    expect(corridor.directBadge?.text).toBe("双跳（2 条 · 1 可用）");
    expect(corridor.paths.filter((p) => p.arrowEnd)).toHaveLength(1);
    const okBranch = corridor.paths.find((p) => p.id === "corridor-direct-l-mix-e-ready")!;
    const unvBranch = corridor.paths.find((p) => p.id === "corridor-direct-l-mix-e-unv")!;
    const trunk = corridor.paths.find((p) => p.id === "corridor-direct-out-l-mix")!;
    expect(okBranch).toMatchObject({ segment: "branch", arrowEnd: false, flowEligible: true, tone: "direct" });
    expect(unvBranch).toMatchObject({ segment: "branch", arrowEnd: false, flowEligible: false, tone: "warning", dashed: true });
    expect(trunk).toMatchObject({
      segment: "trunk",
      arrowEnd: true,
      flowEligible: true,
      partial: true,
      tone: "direct",
      routeIds: ["rt-ok", "rt-unv"],
    });
    expect(trunk.traffic).toMatchObject({ state: "active", uploadBytesPerSec: 1200, downloadBytesPerSec: 4800, attributableRouteCount: 1 });
    // Global traffic deduplicates rt-ok across branch + trunk and excludes unverified rt-unv
    expect(layout.summary.traffic).toMatchObject({ state: "active", uploadBytesPerSec: 1200, downloadBytesPerSec: 4800 });
  });

  it("builds safe add-entry RouteCanvas presets across direct, pool, and fixed-relay corridors without silently downgrading relay to direct", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [
        {
          account: {
            id: "acct-1",
            displayName: "合成账户",
            desiredRevision: "2",
            plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
          },
          entryIds: ["e-1", "e-2", "e-new"],
          usage: [],
          schedule: { nextResetAt: "" },
          traffic: {},
        },
      ],
      endpoints: [
        { id: "ep-1", entryId: "e-1", nodeId: "e-1", name: "入口一", retired: false },
        { id: "ep-2", entryId: "e-2", nodeId: "e-2", name: "入口二", retired: false },
        { id: "ep-new", entryId: "e-new", nodeId: "e-new", name: "新入口", retired: false },
      ],
      nodes: [
        { id: "e-1", name: "入口一" },
        { id: "e-2", name: "入口二" },
        { id: "e-new", name: "新入口" },
        { id: "r-hk", name: "香港中转" },
        { id: "r-sg", name: "新加坡中转" },
        { id: "l-jp", name: "日本出口" },
        { id: "l-tw", name: "台湾出口" },
        { id: "l-us", name: "美西直连" },
      ],
      runtimes: [
        { id: "e-1", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: ["l-us"] },
        { id: "e-2", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "e-new", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: ["l-us"] },
        { id: "r-hk", certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "r-sg", certificateId: "b".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-jp", certificateId: "c".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-tw", certificateId: "d".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-us", certificateId: "e".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
      ],
      relayPools: [
        {
          id: "pool-hk",
          name: "香港预置池",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          members: [{ nodeId: "r-hk", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true }],
          routeIds: [],
        },
        {
          id: "pool-sg",
          name: "新加坡活跃池",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          members: [{ nodeId: "r-sg", certificateId: "b".repeat(64), ingressIpv4: "198.51.100.2", egressIpv4: "198.51.100.2", drained: false, nodeSuspended: false, runtimeReady: true }],
          routeIds: ["rt-pool-1"],
        },
      ],
      routes: [
        { id: "rt-dir", accountId: "acct-1", entryId: "e-1", egressId: "l-us", port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-pool-1", accountId: "acct-1", entryId: "e-1", relayPoolId: "pool-sg", egressId: "l-jp", activeRelayIds: ["r-sg"], port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-leg-1", accountId: "acct-1", entryId: "e-1", relayId: "r-hk", egressId: "l-jp", pendingRelayPoolId: "pool-hk", pendingLegacyCutover: true, port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-leg-2", accountId: "acct-1", entryId: "e-1", relayId: "r-hk", egressId: "l-tw", pendingRelayPoolId: "pool-hk", pendingLegacyCutover: true, port: 24000, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const layout = buildCorridorTopologyLayout({ inventory: inv, names, latencies: new Map(), now, latencyFailed: false });

    // 1. Direct corridor -> relayMode=direct, preselected egressId=l-us, entry candidates enforce direct peer authorization
    const directCorridor = layout.corridors.find((c) => c.id === "corridor-direct-l-us")!;
    const directPreset = buildCorridorAddEntryPreset(directCorridor, inv, names);
    expect(directPreset).toMatchObject({ relayMode: "direct", egressId: "l-us", initialStep: "entry-group" });
    const directDraft = createInitialCanvasDraft(inv, { preset: directPreset });
    expect(directDraft).toMatchObject({ started: true, relayMode: "direct", egressId: "l-us", rows: [] });
    const directEntries = evaluateEntryCandidates(inv, names, directDraft, now);
    expect(directEntries.find((c) => c.id === "e-new")?.eligible).toBe(true);
    expect(directEntries.find((c) => c.id === "e-2")?.eligible).toBe(false);

    // 2. Pool corridor with single unique compatible exit -> preselects pool + egressId
    const poolCorridor = layout.corridors.find((c) => c.id === "corridor-pool-pool-sg")!;
    const poolPreset = buildCorridorAddEntryPreset(poolCorridor, inv, names);
    expect(poolPreset).toMatchObject({ relayMode: "existing-pool", existingPoolId: "pool-sg", egressId: "l-jp", initialStep: "entry-group" });

    // 3. Fixed-relay with single deterministic pendingRelayPoolId & multiple exits -> preselects pending pool, leaves egressId empty
    const relayCorridor = layout.corridors.find((c) => c.id === "corridor-relay-r-hk")!;
    const relayPreset = buildCorridorAddEntryPreset(relayCorridor, inv, names);
    expect(relayPreset).toMatchObject({ relayMode: "existing-pool", existingPoolId: "pool-hk", initialStep: "entry-group" });
    expect(relayPreset.egressId).toBeUndefined();

    // 4. Fixed-relay with multiple pending pools -> never downgrades to direct; focuses relay step for explicit user choice
    const multiPendingInv: Inventory = {
      ...inv,
      routes: inv.routes.map((r) => (r.id === "rt-leg-2" ? { ...r, pendingRelayPoolId: "pool-sg" } : r)),
    };
    const multiPendingPreset = buildCorridorAddEntryPreset(relayCorridor, multiPendingInv, names);
    expect(multiPendingPreset).toMatchObject({ relayMode: "existing-pool", initialStep: "relay" });
    expect(multiPendingPreset.existingPoolId).toBeUndefined();
    expect(resolveInitialCanvasStep(multiPendingPreset)).toBe("relay");

    // 5. Fixed-relay with all-drained or empty pending pool -> never auto-binds unusable pool; focuses relay step
    const drainedPendingInv: Inventory = {
      ...inv,
      relayPools: inv.relayPools!.map((p) =>
        p.id === "pool-hk" ? { ...p, members: p.members.map((m) => ({ ...m, drained: true })) } : p,
      ),
    };
    const drainedPendingPreset = buildCorridorAddEntryPreset(relayCorridor, drainedPendingInv, names);
    expect(drainedPendingPreset).toMatchObject({ relayMode: "existing-pool", initialStep: "relay" });
    expect(drainedPendingPreset.existingPoolId).toBeUndefined();
    expect(drainedPendingPreset.contextNote).toContain("暂无可用未排空成员");

    const emptyPendingOnlyInv: Inventory = {
      ...inv,
      relayPools: [{ ...inv.relayPools![0], members: [] }],
    };
    const emptyPendingPreset = buildCorridorAddEntryPreset(relayCorridor, emptyPendingOnlyInv, names);
    expect(emptyPendingPreset).toMatchObject({ relayMode: "new-pool", initialStep: "relay" });
    expect(emptyPendingPreset.existingPoolId).toBeUndefined();

    // 6. Fixed-relay with no relay pools at all -> falls back to new-pool on relay step (never silent direct)
    const noPoolInv: Inventory = { ...inv, relayPools: [] };
    const noPoolPreset = buildCorridorAddEntryPreset(relayCorridor, noPoolInv, names);
    expect(noPoolPreset).toMatchObject({ relayMode: "new-pool", initialStep: "relay" });
    const noPoolDraft = createInitialCanvasDraft(noPoolInv, { preset: noPoolPreset });
    expect(noPoolDraft).toMatchObject({ started: true, relayMode: "new-pool", existingPoolId: "", egressId: "" });
  });

  it("keeps one primary card per verified physical hostId across corridors, marks secondary positions as refs, and never merges distinct hosts by display name", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [{ account: { id: "a1", displayName: "A1", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} }],
      endpoints: [{ id: "ep-sg", entryId: "e-sg", nodeId: "host-sg", name: "新加坡主机", retired: false }],
      nodes: [
        { id: "e-in", name: "上海入口" },
        { id: "host-sg", name: "新加坡主机" },
        { id: "l-sg-other", name: "新加坡主机" },
      ],
      runtimes: [
        { id: "e-in", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "e-sg", hostId: "host-sg", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-sg", hostId: "host-sg", role: "landing", certificateId: "a".repeat(64), revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "l-sg-other", role: "landing", certificateId: "b".repeat(64), revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
      ],
      relayPools: [],
      routes: [
        { id: "rt-1", accountId: "a1", entryId: "e-in", egressId: "l-sg", port: 1080, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-2", accountId: "a1", entryId: "e-sg", egressId: "l-sg-other", port: 1080, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map([
      ["e-in", "上海入口"],
      ["host-sg", "新加坡主机"],
      ["l-sg-other", "新加坡主机"],
    ]);
    const layout = buildCorridorTopologyLayout({ inventory: inv, names, latencies: new Map(), now, latencyFailed: false });

    // 3 unique physical hosts: e-in, host-sg (e-sg + l-sg), and l-sg-other (distinct despite identical display name)
    expect(layout.summary.uniqueHostCount).toBe(3);
    expect(layout.summary.activeHostCount).toBe(3);
    expect(layout.summary.idleHostCount).toBe(0);

    const sgExit = layout.corridors.flatMap((c) => c.exits).find((ex) => ex.landingId === "l-sg");
    const sgEntry = layout.corridors.flatMap((c) => c.entries).find((e) => e.entryId === "e-sg");
    const otherExit = layout.corridors.flatMap((c) => c.exits).find((ex) => ex.landingId === "l-sg-other");
    expect(sgExit).toMatchObject({ hostId: "host-sg", name: "新加坡主机", isHostRef: false });
    expect(sgEntry).toMatchObject({ hostId: "host-sg", name: "新加坡主机", isHostRef: true });
    expect(otherExit).toMatchObject({ hostId: "l-sg-other", name: "新加坡主机", isHostRef: false });
  });

  it("enforces shared inbound/outbound pooled flow eligibility and Fail-Closed blocked semantics", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [],
      endpoints: [],
      nodes: [
        { id: "pe-1", name: "池入口 1" },
        { id: "pr-ok", name: "池中转可用" },
        { id: "pl-ok", name: "池出口就绪" },
        { id: "pl-off", name: "池出口离线" },
      ],
      runtimes: [
        { id: "pe-1", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "pr-ok", certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "pl-ok", certificateId: "b".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        { id: "pl-off", certificateId: "c".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: false, relayPoolCapable: true, reportedAt: "", peers: [] },
      ],
      relayPools: [
        {
          id: "pool-ok",
          name: "在线池",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          members: [{ nodeId: "pr-ok", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true }],
          routeIds: ["rt-ok", "rt-off-egress"],
        },
        {
          id: "pool-empty-blocked",
          name: "空池阻断",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          members: [],
          routeIds: ["rt-blocked"],
        },
      ],
      routes: [
        // Offline egress MUST make BOTH inbound and outbound legs flowEligible=false when sole route on pool
        { id: "rt-off-egress", accountId: "a1", entryId: "pe-1", egressId: "pl-off", relayPoolId: "pool-ok", activeRelays: 1, activeRelayIds: ["pr-ok"], port: 24000, enabled: true, hideNative: false, state: "verified" },
        // Empty pool Fail-Closed blocked route
        { id: "rt-blocked", accountId: "a1", entryId: "pe-1", egressId: "pl-ok", relayPoolId: "pool-empty-blocked", activeRelays: 0, activeRelayIds: [], port: 24000, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const layout = buildCorridorTopologyLayout({ inventory: inv, names, latencies: new Map(), now, latencyFailed: false });

    const okPoolCorridor = layout.corridors.find((c) => c.id === "corridor-pool-pool-ok")!;
    // Both inbound AND outbound segments agree: flowEligible === false because pl-off is not runtimeReady!
    expect(okPoolCorridor.paths.every((p) => p.flowEligible === false)).toBe(true);

    const blockedCorridor = layout.corridors.find((c) => c.id === "corridor-pool-pool-empty-blocked")!;
    expect(blockedCorridor.hub?.blocked).toBe(true);
    expect(blockedCorridor.paths.every((p) => p.tone === "blocked" && p.dashed && !p.flowEligible)).toBe(true);
    expect(layout.summary.blockedPooledRouteCount).toBe(1);
  });

  it("distinguishes mixed blocked/eligible pooled branches from pure-blocked branches and scopes memberNodeIds to actual admitted paths", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [
        { account: { id: "a1", displayName: "账户一", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
        { account: { id: "a2", displayName: "账户二", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
      ],
      endpoints: [],
      nodes: [
        { id: "e-1", name: "入口一" },
        { id: "e-2", name: "入口二" },
        { id: "e-blk", name: "纯阻断入口" },
        { id: "r-a", name: "成员 A" },
        { id: "r-b", name: "成员 B" },
        { id: "r-idle", name: "未准入成员 C" },
        { id: "l-1", name: "混合出口一" },
        { id: "l-2", name: "出口二" },
        { id: "l-blk", name: "纯阻断出口" },
      ],
      runtimes: [
        ...["e-1", "e-2", "e-blk"].map((id) => ({ id, role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
        ...["r-a", "r-b", "r-idle", "l-1", "l-2", "l-blk"].map((id) => ({ id, certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] })),
      ],
      relayPools: [
        {
          id: "pool-mix",
          name: "混合候选池",
          revision: "2",
          strategy: { expected: 1, maxRttMs: 500 },
          members: [
            { nodeId: "r-a", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.1", egressIpv4: "198.51.100.1", drained: false, nodeSuspended: false, runtimeReady: true },
            { nodeId: "r-b", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.2", egressIpv4: "198.51.100.2", drained: false, nodeSuspended: false, runtimeReady: true },
            { nodeId: "r-idle", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.3", egressIpv4: "198.51.100.3", drained: false, nodeSuspended: false, runtimeReady: true },
          ],
          routeIds: ["rt-1-ok", "rt-1-blk", "rt-2-ok", "rt-pure-blk"],
        },
      ],
      routes: [
        // Shared branch (e-1 -> l-1): 1 verified admitted on r-a + 1 enabled blocked (0 admitted)
        { id: "rt-1-ok", accountId: "a1", entryId: "e-1", egressId: "l-1", relayPoolId: "pool-mix", activeRelays: 1, activeRelayIds: ["r-a"], port: 24000, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-1-blk", accountId: "a2", entryId: "e-1", egressId: "l-1", relayPoolId: "pool-mix", activeRelays: 0, activeRelayIds: [], port: 24000, enabled: true, hideNative: false, state: "verified" },
        // Separate branch (e-2 -> l-2): admits ONLY r-b
        { id: "rt-2-ok", accountId: "a1", entryId: "e-2", egressId: "l-2", relayPoolId: "pool-mix", activeRelays: 1, activeRelayIds: ["r-b"], port: 24000, enabled: true, hideNative: false, state: "verified" },
        // Pure blocked branch (e-blk -> l-blk): 0 admitted
        { id: "rt-pure-blk", accountId: "a1", entryId: "e-blk", egressId: "l-blk", relayPoolId: "pool-mix", activeRelays: 0, activeRelayIds: [], port: 24000, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const layout = buildCorridorTopologyLayout({ inventory: inv, names, latencies: new Map(), now, latencyFailed: false });
    const c = layout.corridors.find((item) => item.id === "corridor-pool-pool-mix")!;
    expect(c.hub?.blocked).toBe(false);
    expect(c.hub?.badgeText).toContain("2 条受阻");

    // Mixed branch (e-1 -> l-1): stays pooled indigo + flowEligible=true (never red blocked with dots!), badge shows "2 条 · 1 条受阻"
    const mixedIn = c.paths.find((p) => p.id === "corridor-pool-in-pool-mix-e-1")!;
    const mixedOut = c.paths.find((p) => p.id === "corridor-pool-out-pool-mix-l-1")!;
    const mixedExit = c.exits.find((e) => e.landingId === "l-1")!;
    expect(mixedIn.tone).toBe("pooled");
    expect(mixedIn.flowEligible).toBe(true);
    expect(mixedOut.tone).toBe("pooled");
    expect(mixedOut.flowEligible).toBe(true);
    expect(mixedOut.badge?.text).toBe("2 条 · 1 条受阻");
    expect(mixedOut.badge?.tone).toBe("warning");
    expect(mixedExit.blocked).toBe(false);
    expect(mixedExit.badgeText).toBe("部分受阻");

    // Pure blocked branch (e-blk -> l-blk): red blocked, dashed, flowEligible=false, zero admitted members
    const pureIn = c.paths.find((p) => p.id === "corridor-pool-in-pool-mix-e-blk")!;
    const pureOut = c.paths.find((p) => p.id === "corridor-pool-out-pool-mix-l-blk")!;
    const pureExit = c.exits.find((e) => e.landingId === "l-blk")!;
    expect(pureIn.tone).toBe("blocked");
    expect(pureIn.dashed).toBe(true);
    expect(pureIn.flowEligible).toBe(false);
    expect(pureOut.tone).toBe("blocked");
    expect(pureOut.flowEligible).toBe(false);
    expect(pureOut.badge?.text).toBe("1 条 · 阻断");
    expect(pureExit.blocked).toBe(true);
    expect(pureExit.badgeText).toBe("已阻断");

    // Per-branch memberNodeIds reflect ONLY actually admitted relays on each branch (never all pool members)
    const b2In = c.paths.find((p) => p.id === "corridor-pool-in-pool-mix-e-2")!;
    const b2Out = c.paths.find((p) => p.id === "corridor-pool-out-pool-mix-l-2")!;
    expect(mixedIn.memberNodeIds).toEqual(["r-a"]);
    expect(mixedOut.memberNodeIds).toEqual(["r-a"]);
    expect(b2In.memberNodeIds).toEqual(["r-b"]);
    expect(b2Out.memberNodeIds).toEqual(["r-b"]);
    expect(pureIn.memberNodeIds).toEqual([]);
    expect(pureOut.memberNodeIds).toEqual([]);
  });

  it("diffs same-generation 64-bit route traffic samples, preserves duplicates until 35s expiry, and re-baselines on gap/rollback/restart", () => {
    const t0 = Date.parse("2026-11-29T00:00:00Z");
    const startedA = "2026-11-28T23:00:00Z";
    const startedB = "2026-11-29T00:01:00Z";
    const makeRoute = (trafficSample?: Route["trafficSample"]): Route => ({
      id: "rt-1",
      accountId: "a1",
      entryId: "e-1",
      egressId: "l-1",
      port: 1080,
      enabled: true,
      hideNative: false,
      state: "verified",
      trafficSample,
    });

    // 1. First sample -> waiting
    let tracker = createEmptyRouteTrafficTracker();
    const s1 = {
      startedAt: startedA,
      sampledAt: new Date(t0).toISOString(),
      revision: "3",
      uploadBytes: "9007199254740993",
      downloadBytes: "9007199254741000",
    };
    tracker = advanceRouteTrafficTracker(tracker, [makeRoute(s1)], t0);
    expect(resolveRouteTraffic(tracker, "rt-1", t0).state).toBe("waiting");

    // 2. Second sample 15s later -> active with exact BigInt delta rate
    const t1 = t0 + 15_000;
    const s2 = {
      startedAt: startedA,
      sampledAt: new Date(t1).toISOString(),
      revision: "3",
      uploadBytes: "9007199254755993", // +15000 B -> 1000 B/s
      downloadBytes: "9007199254801000", // +60000 B -> 4000 B/s
    };
    tracker = advanceRouteTrafficTracker(tracker, [makeRoute(s2)], t1);
    const active = resolveRouteTraffic(tracker, "rt-1", t1);
    expect(active.state).toBe("active");
    expect(active.uploadBytesPerSec).toBe(1000);
    expect(active.downloadBytesPerSec).toBe(4000);

    // 3. Exact duplicate sample preserves prior measurement until 35s expiry
    const dupTracker = advanceRouteTrafficTracker(tracker, [makeRoute(s2)], t1 + 10_000);
    expect(dupTracker).toBe(tracker);
    expect(resolveRouteTraffic(dupTracker, "rt-1", t1 + 10_000)).toMatchObject({
      state: "active",
      uploadBytesPerSec: 1000,
      downloadBytesPerSec: 4000,
    });
    expect(resolveRouteTraffic(dupTracker, "rt-1", t1 + ROUTE_TRAFFIC_STALE_MS + 1).state).toBe("stale");

    // 4. Newer timestamp with unchanged counters -> idle (0 B/s)
    const t2 = t1 + 15_000;
    const s3 = { ...s2, sampledAt: new Date(t2).toISOString() };
    tracker = advanceRouteTrafficTracker(tracker, [makeRoute(s3)], t2);
    expect(resolveRouteTraffic(tracker, "rt-1", t2)).toMatchObject({
      state: "idle",
      uploadBytesPerSec: 0,
      downloadBytesPerSec: 0,
    });

    // 5. Counter rollback within same generation -> re-baseline (waiting)
    const t3 = t2 + 15_000;
    const sRollback = { ...s3, sampledAt: new Date(t3).toISOString(), uploadBytes: "100" };
    tracker = advanceRouteTrafficTracker(tracker, [makeRoute(sRollback)], t3);
    expect(resolveRouteTraffic(tracker, "rt-1", t3).state).toBe("waiting");

    // 6. Core restart (startedAt changed) -> re-baseline (waiting)
    const t4 = t3 + 15_000;
    const sRestart = {
      startedAt: startedB,
      sampledAt: new Date(t4).toISOString(),
      revision: "3",
      uploadBytes: "5000",
      downloadBytes: "9000",
    };
    tracker = advanceRouteTrafficTracker(tracker, [makeRoute(sRestart)], t4);
    expect(resolveRouteTraffic(tracker, "rt-1", t4).state).toBe("waiting");

    // 7. Sampling gap exceeding ROUTE_TRAFFIC_MAX_GAP_MS (35s) -> re-baseline (waiting)
    const t5 = t4 + ROUTE_TRAFFIC_MAX_GAP_MS + 5_000;
    const sGap = {
      ...sRestart,
      sampledAt: new Date(t5).toISOString(),
      uploadBytes: "25000",
      downloadBytes: "49000",
    };
    tracker = advanceRouteTrafficTracker(tracker, [makeRoute(sGap)], t5);
    expect(resolveRouteTraffic(tracker, "rt-1", t5).state).toBe("waiting");

    // 8. Missing sample -> unavailable
    tracker = advanceRouteTrafficTracker(tracker, [makeRoute(undefined)], t5 + 15_000);
    expect(resolveRouteTraffic(tracker, "rt-1", t5 + 15_000).state).toBe("unavailable");
  });

  it("attributes real traffic honestly without splitting IPv4 composite legs, deduplicates summary totals, simplifies direct copy, and preserves exact RouteLatency on two-hop edges", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [
        { account: { id: "a1", displayName: "A1", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
        { account: { id: "a2", displayName: "A2", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
      ],
      endpoints: [],
      nodes: [
        { id: "e-1", name: "入口一" },
        { id: "l-direct", name: "直连出口" },
        { id: "l-split-v6", name: "分流主出口" },
        { id: "l-split-v4", name: "分流IPv4出口" },
        { id: "r-hub", name: "固定中转" },
        { id: "l-relay", name: "中转出口" },
      ],
      runtimes: [
        { id: "e-1", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, reportedAt: "", peers: [] },
        ...["l-direct", "l-split-v6", "l-split-v4", "r-hub", "l-relay"].map((id) => ({
          id,
          certificateId: "a".repeat(64),
          role: "landing",
          revision: "1",
          appliedRevision: "1",
          runtimeReady: true,
          relayPoolCapable: true,
          reportedAt: "",
          peers: [],
        })),
      ],
      relayPools: [],
      routes: [
        { id: "rt-d1", accountId: "a1", entryId: "e-1", egressId: "l-direct", port: 1080, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-d2", accountId: "a2", entryId: "e-1", egressId: "l-direct", port: 1080, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-split", accountId: "a1", entryId: "e-1", egressId: "l-split-v6", ipv4EgressId: "l-split-v4", port: 1080, ipv4Port: 1080, enabled: true, hideNative: false, state: "verified" },
        { id: "rt-relay", accountId: "a1", entryId: "e-1", relayId: "r-hub", egressId: "l-relay", port: 24000, enabled: true, hideNative: false, state: "verified" },
      ],
    };
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const latKey = latencyKey("e-1", "l-direct", 1080);
    const latSample: RouteLatency = {
      entryId: "e-1",
      landingId: "l-direct",
      port: 1080,
      state: "ready",
      latencyMs: 28,
      checkedAt: new Date(now - 5_000).toISOString(),
      samples: 3,
      history: [{ checkedAt: new Date(now - 5_000).toISOString(), latencyMs: 28, samples: 3 }],
    };
    const latencies = new Map<string, RouteLatency>([[latKey, latSample]]);
    const routeTraffic = resolveAllRouteTraffic(
      advanceRouteTrafficTracker(
        advanceRouteTrafficTracker(
          createEmptyRouteTrafficTracker(),
          inv.routes.map((r) => ({
            ...r,
            trafficSample: { startedAt: "2026-11-28T23:00:00Z", sampledAt: new Date(now - 15_000).toISOString(), revision: "1", uploadBytes: "0", downloadBytes: "0" },
          })),
          now - 15_000,
        ),
        inv.routes.map((r) => ({
          ...r,
          trafficSample: {
            startedAt: "2026-11-28T23:00:00Z",
            sampledAt: new Date(now).toISOString(),
            revision: "1",
            uploadBytes: r.id === "rt-d1" ? "15000" : r.id === "rt-d2" ? "30000" : r.id === "rt-split" ? "90000" : "45000",
            downloadBytes: r.id === "rt-d1" ? "0" : r.id === "rt-d2" ? "15000" : r.id === "rt-split" ? "90000" : "60000",
          },
        })),
        now,
      ),
      inv.routes,
      now,
    );

    const layout = buildCorridorTopologyLayout({ inventory: inv, names, latencies, now, latencyFailed: false, routeTraffic });

    // Aggregated direct path sums rt-d1 (1000/0) + rt-d2 (2000/1000) once -> 3000/1000
    const directCorridor = layout.corridors.find((c) => c.id === "corridor-direct-l-direct")!;
    expect(directCorridor.title).toBe("双跳代理 · 直连出口");
    expect(directCorridor.directBadge?.text).toBe("双跳（2 条）");
    expect(directCorridor.exits[0].badgeText).toBe("落地");
    expect(directCorridor.subtitle).not.toContain("无中转");
    const directPath = directCorridor.paths[0];
    expect(directPath.traffic).toMatchObject({ state: "active", uploadBytesPerSec: 3000, downloadBytesPerSec: 1000 });

    // IPv4 split legs must NOT attribute route total to either split exit
    const splitV6Path = layout.corridors.find((c) => c.id === "corridor-direct-l-split-v6")!.paths[0];
    const splitV4Path = layout.corridors.find((c) => c.id === "corridor-direct-l-split-v4")!.paths[0];
    expect(splitV6Path.traffic).toMatchObject({ state: "unattributable", uploadBytesPerSec: 0, downloadBytesPerSec: 0, unattributableRouteCount: 1 });
    expect(splitV4Path.traffic).toMatchObject({ state: "unattributable", uploadBytesPerSec: 0, downloadBytesPerSec: 0, unattributableRouteCount: 1 });

    // Fixed relay in/out carry rt-relay (3000/4000), while summary.traffic deduplicates rt-relay once (3000+3000=6000 up, 1000+4000=5000 down)
    const relayCorridor = layout.corridors.find((c) => c.id === "corridor-relay-r-hub")!;
    expect(relayCorridor.paths.find((p) => p.id === "corridor-relay-in-r-hub-e-1")?.traffic).toMatchObject({ state: "active", uploadBytesPerSec: 3000, downloadBytesPerSec: 4000 });
    expect(relayCorridor.paths.find((p) => p.id === "corridor-relay-out-r-hub-l-relay")?.traffic).toMatchObject({ state: "active", uploadBytesPerSec: 3000, downloadBytesPerSec: 4000 });
    expect(layout.summary.traffic).toMatchObject({ state: "active", uploadBytesPerSec: 6000, downloadBytesPerSec: 5000, unattributableRouteCount: 1 });

    // Two-hop edges preserve exact RouteLatency + latencyProbeKey
    const d1Edge = layout.topologyModel.twoHopEdges.find((e) => e.route.id === "rt-d1")!;
    expect(d1Edge.latency).toBe(latSample);
    expect(d1Edge.latencyProbeKey).toBe(latKey);
  });

  it("matches RelayPool per-leg TCP latencies deterministically without guessing on ambiguity", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    const inv: Inventory = {
      state: "owned",
      accounts: [
        { account: { id: "a1", displayName: "A1", desiredRevision: "1", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } }, usage: [], schedule: { nextResetAt: "" }, traffic: {} },
      ],
      endpoints: [],
      nodes: [
        { id: "e-1", name: "入口一" },
        { id: "r-1", name: "中转一" },
        { id: "l-1", name: "落地一" },
      ],
      runtimes: [
        { id: "e-1", role: "entry", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.1", publicIpv6: "2001:db8::1", reportedAt: "", peers: [] },
        { id: "r-1", certificateId: "a".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.2", publicIpv6: "2001:db8::2", reportedAt: "", peers: [] },
        { id: "l-1", certificateId: "b".repeat(64), role: "landing", revision: "1", appliedRevision: "1", runtimeReady: true, relayPoolCapable: true, publicIpv4: "203.0.113.10", publicIpv6: "2001:db8::10", reportedAt: "", peers: [] },
      ],
      entryRelayConfigs: {
        "e-1": { revision: "1", sourceIpv4: "198.51.100.1", sourceIpv6: "2001:db8::1" },
      },
      relayPools: [
        {
          id: "pool-1",
          name: "测试池",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 400 },
          members: [
            {
              nodeId: "r-1",
              certificateId: "a".repeat(64),
              ingressIpv4: "198.51.100.2",
              ingressIpv6: "2001:db8::2",
              egressIpv4: "198.51.100.20",
              egressIpv6: "2001:db8::20",
              drained: false,
              nodeSuspended: false,
              runtimeReady: true,
            },
          ],
          routeIds: ["rt-auto", "rt-v4"],
        },
      ],
      routes: [
        {
          id: "rt-auto",
          accountId: "a1",
          entryId: "e-1",
          egressId: "l-1",
          relayPoolId: "pool-1",
          activeRelayIds: ["r-1"],
          landingAddress: "203.0.113.10",
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
        {
          id: "rt-v4",
          accountId: "a1",
          entryId: "e-1",
          egressId: "l-1",
          relayPoolId: "pool-1",
          activeRelayIds: ["r-1"],
          ingressFamily: "ipv4",
          landingAddress: "2001:db8::10",
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
      ],
    };

    const leg1V6Key = latencyKey("e-1", "r-1", 24000, "2001:db8::1", "2001:db8::2");
    const leg1V4Key = latencyKey("e-1", "r-1", 24000, "198.51.100.1", "198.51.100.2");
    const leg2V4Key = latencyKey("r-1", "l-1", 24000, "198.51.100.20", "203.0.113.10");
    const leg2V6Key = latencyKey("r-1", "l-1", 24000, "2001:db8::20", "2001:db8::10");
    const unsourcedKey = latencyKey("e-1", "r-1", 24000);
    const latencies = new Map<string, RouteLatency>([
      [unsourcedKey, { entryId: "e-1", landingId: "r-1", port: 24000, state: "ready", latencyMs: 999, samples: 3 }],
      [leg1V6Key, { entryId: "e-1", landingId: "r-1", port: 24000, source: "2001:db8::1", address: "2001:db8::2", state: "ready", latencyMs: 12, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
      [leg1V4Key, { entryId: "e-1", landingId: "r-1", port: 24000, source: "198.51.100.1", address: "198.51.100.2", state: "ready", latencyMs: 19, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
      [leg2V4Key, { entryId: "r-1", landingId: "l-1", port: 24000, source: "198.51.100.20", address: "203.0.113.10", state: "ready", latencyMs: 25, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
      [leg2V6Key, { entryId: "r-1", landingId: "l-1", port: 24000, source: "2001:db8::20", address: "2001:db8::10", state: "ready", latencyMs: 21, samples: 3, checkedAt: new Date(now - 2_000).toISOString() }],
    ]);
    const idx = indexTwoHopLatencies(latencies);

    // Route with empty ingressFamily prefers IPv6 Leg 1 and matches IPv4 Leg 2 for its IPv4 landingAddress
    const autoSummary = summarizePooledRoute(inv.routes[0], inv, now, latencies, idx);
    expect(autoSummary.paths[0].leg1ProbeKey).toBe(leg1V6Key);
    expect(autoSummary.paths[0].leg1Latency?.latencyMs).toBe(12);
    expect(autoSummary.paths[0].leg2ProbeKey).toBe(leg2V4Key);
    expect(autoSummary.paths[0].leg2Latency?.latencyMs).toBe(25);

    // Route with ingressFamily="ipv4" picks IPv4 Leg 1 and IPv6 Leg 2 for its IPv6 landingAddress
    const v4Summary = summarizePooledRoute(inv.routes[1], inv, now, latencies, idx);
    expect(v4Summary.paths[0].leg1ProbeKey).toBe(leg1V4Key);
    expect(v4Summary.paths[0].leg1Latency?.latencyMs).toBe(19);
    expect(v4Summary.paths[0].leg2ProbeKey).toBe(leg2V6Key);
    expect(v4Summary.paths[0].leg2Latency?.latencyMs).toBe(21);

    // Wrong landingAddress or mismatched egress IP yields undefined for BOTH legs (hop-incompatible member cannot borrow Leg 1)
    const wrongLanding = findRelayPoolLegLatencies(
      latencies,
      { ...inv.routes[0], landingAddress: "203.0.113.99" },
      inv.relayPools![0].members[0],
      inv.entryRelayConfigs,
      idx,
    );
    expect(wrongLanding.leg1ProbeKey).toBe(leg1V6Key);
    expect(wrongLanding.leg2).toBeUndefined();

    const missingEgressForLanding = findRelayPoolLegLatencies(
      latencies,
      inv.routes[0],
      { ...inv.relayPools![0].members[0], egressIpv4: undefined },
      inv.entryRelayConfigs,
      idx,
    );
    expect(missingEgressForLanding.leg1).toBeUndefined();
    expect(missingEgressForLanding.leg2).toBeUndefined();

    // IPv4-only entry with unrelated IPv6 port-24000 probe on dual-stack relay must enforce effective entry sources
    // before preferring IPv6, and must reject mismatched runtime-only sources.
    const v4OnlyEntryCfg = { "e-1": { revision: "1", sourceIpv4: "198.51.100.1" } };
    const v4OnlyMatch = findRelayPoolLegLatencies(
      latencies,
      inv.routes[0],
      inv.relayPools![0].members[0],
      v4OnlyEntryCfg,
      idx,
      { publicIpv4: "198.51.100.1" },
    );
    expect(v4OnlyMatch.leg1ProbeKey).toBe(leg1V4Key);
    expect(v4OnlyMatch.leg2ProbeKey).toBe(leg2V4Key);

    const runtimeMismatch = findRelayPoolLegLatencies(
      new Map([[leg1V4Key, latencies.get(leg1V4Key)!], [leg2V4Key, latencies.get(leg2V4Key)!]]),
      inv.routes[0],
      inv.relayPools![0].members[0],
      undefined,
      undefined,
      { publicIpv4: "198.51.100.99" },
    );
    expect(runtimeMismatch.leg1).toBeUndefined();

    // Two-hop lookup on dual-role node must ignore IPv4-sourced RelayPool port-24000 probes.
    const twoHopV6Key = latencyKey("e-1", "r-1", 24000, "2001:db8::1", "2001:db8::2");
    const dualRoleRoute: Route = {
      id: "rt-2hop-v6",
      accountId: "a1",
      entryId: "e-1",
      egressId: "r-1",
      port: 24000,
      enabled: true,
      hideNative: false,
      state: "verified",
    };
    const dualRoleLatencies = new Map<string, RouteLatency>([
      [twoHopV6Key, latencies.get(leg1V6Key)!],
      [leg1V4Key, latencies.get(leg1V4Key)!],
    ]);
    expect(findTwoHopLatency(dualRoleLatencies, dualRoleRoute, "r-1", 24000, indexTwoHopLatencies(dualRoleLatencies))).toBe(
      latencies.get(leg1V6Key),
    );
    const leg1OnlyLatencies = new Map<string, RouteLatency>([[leg1V4Key, latencies.get(leg1V4Key)!]]);
    expect(findTwoHopLatency(leg1OnlyLatencies, dualRoleRoute, "r-1", 24000, indexTwoHopLatencies(leg1OnlyLatencies))).toBeUndefined();

    // Disabled routes, drained members, suspended members, and unadmitted paths must never borrow live probes.
    const disabledSummary = summarizePooledRoute({ ...inv.routes[0], enabled: false }, inv, now, latencies, idx);
    expect(disabledSummary.paths[0].leg1Latency).toBeUndefined();
    expect(disabledSummary.paths[0].leg2Latency).toBeUndefined();

    const drainedInv: Inventory = {
      ...inv,
      relayPools: [{ ...inv.relayPools![0], members: [{ ...inv.relayPools![0].members[0], drained: true }] }],
    };
    const drainedSummary = summarizePooledRoute(inv.routes[0], drainedInv, now, latencies, idx);
    expect(drainedSummary.paths[0].leg1Latency).toBeUndefined();
    expect(drainedSummary.paths[0].leg2Latency).toBeUndefined();

    const unadmittedSummary = summarizePooledRoute({ ...inv.routes[0], activeRelayIds: [] }, inv, now, latencies, idx);
    expect(unadmittedSummary.paths[0].leg1Latency).toBeUndefined();
    expect(unadmittedSummary.paths[0].leg2Latency).toBeUndefined();

    // Ambiguous duplicate source for same family without entryRelayConfigs/runtime disambiguation returns undefined
    const dupLatencies = new Map<string, RouteLatency>([
      [latencyKey("e-1", "r-1", 24000, "198.51.100.1", "198.51.100.2"), { entryId: "e-1", landingId: "r-1", port: 24000, source: "198.51.100.1", address: "198.51.100.2", state: "ready", latencyMs: 19, samples: 3 }],
      [latencyKey("e-1", "r-1", 24000, "198.51.100.9", "198.51.100.2"), { entryId: "e-1", landingId: "r-1", port: 24000, source: "198.51.100.9", address: "198.51.100.2", state: "ready", latencyMs: 29, samples: 3 }],
    ]);
    const ambiguous = findRelayPoolLegLatencies(
      dupLatencies,
      { ...inv.routes[1] },
      inv.relayPools![0].members[0],
    );
    expect(ambiguous.leg1).toBeUndefined();
  });
});
