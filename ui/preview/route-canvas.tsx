import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CheckCircle2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlivelaControl } from "../src/glivela/Control";
import type { RouteLatency } from "../src/glivela/RouteLatency";
import type { RouteWorkspaceView } from "../src/glivela/RelayPoolWorkspace";
import type {
  AccountChangeResult,
  Inventory,
  RelayPoolMember,
  RelayPoolStrategy,
  RelayPoolView,
  Route,
} from "../src/glivela/control-types";
import type { SubscriptionOrderItem, SubscriptionOrderView } from "../src/glivela/route-delivery";
import "../src/style.css";
import "../src/glivela/Panel.css";

type AccountScenario = "single" | "multi" | "empty-routes" | "no-accounts" | "empty-controller" | "awaiting-handover" | "local-snapshot";
type SnapshotBannerState =
  | { kind: "synthetic" }
  | { kind: "loading" }
  | { kind: "loaded"; capturedAt: string }
  | { kind: "fallback"; reason: string };

type LocalSnapshotPayload = {
  capturedAtSGT?: string;
  capturedAt?: string;
  business?: Inventory;
  latencies?: RouteLatency[];
};

function parseInitialParams(): { scenario: AccountScenario; view: RouteWorkspaceView } {
  const params = new URLSearchParams(window.location.search);
  const rawSource = params.get("source");
  const scenario: AccountScenario =
    rawSource === "local-snapshot" ||
    rawSource === "single" ||
    rawSource === "multi" ||
    rawSource === "empty-routes" ||
    rawSource === "no-accounts" ||
    rawSource === "empty-controller" ||
    rawSource === "awaiting-handover"
      ? rawSource
      : "single";
  const rawView = params.get("view");
  const view: RouteWorkspaceView =
    rawView === "overview" || rawView === "list" || rawView === "topology" || rawView === "manage"
      ? rawView
      : "overview";
  return { scenario, view };
}
type FaultMode =
  | "normal"
  | "post-write-refresh-fail"
  | "fail-second-route"
  | "lost-response-saved"
  | "pool-reconcile-fail"
  | "external-revision"
  | "empty-pool-before-retry"
  | "sub-order-fail-once";

type OpLogEntry = {
  id: number;
  time: string;
  operation: string;
  summary: string;
  outcome: "ok" | "error";
};

function syntheticCert(seed: number): string {
  return seed.toString(16).padStart(64, "a");
}

function buildSyntheticInventory(accountScenario: AccountScenario): Inventory {
  const nowIso = new Date().toISOString();
  if (accountScenario === "empty-controller") {
    return {
      state: "empty",
      availability: { revision: "0", nodes: {} },
      accounts: [],
      endpoints: [],
      nodes: [],
      runtimes: [],
      relayPools: [],
      routes: [],
    };
  }
  const baseAccounts = [
    {
      account: {
        id: "acct-demo-1",
        displayName: "演示主账户",
        desiredRevision: "12",
        plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
      },
      entryIds: ["entry-sh", "entry-gd", "entry-bj-legacy", "entry-hz-pending"],
      usage: [],
      schedule: { nextResetAt: "" },
      traffic: {},
    },
  ];
  const accounts =
    accountScenario === "no-accounts"
      ? []
      : accountScenario === "multi"
      ? [
          ...baseAccounts,
          {
            account: {
              id: "acct-demo-1b",
              displayName: "演示主账户",
              desiredRevision: "12",
              plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
            },
            entryIds: ["entry-sh", "entry-gd"],
            usage: [],
            schedule: { nextResetAt: "" },
            traffic: {},
          },
          {
            account: {
              id: "acct-demo-2",
              displayName: "协作备用账户",
              desiredRevision: "4",
              plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
            },
            entryIds: ["entry-sh", "entry-gd", "entry-unauth"],
            usage: [],
            schedule: { nextResetAt: "" },
            traffic: {},
          },
        ]
      : baseAccounts;

  const isEmptyScenario = accountScenario === "no-accounts" || accountScenario === "empty-routes";
  const routes: Route[] = isEmptyScenario
    ? []
    : [
        {
          id: "seed-route-1",
          accountId: "acct-demo-1",
          entryId: "entry-sh",
          egressId: "landing-jp",
          relayPoolId: "pool-hk-shared",
          activeRelays: 2,
          activeRelayIds: ["relay-hk-1", "relay-hk-2"],
          port: 24001,
          enabled: true,
          udp: false,
          hideNative: false,
          state: "verified",
        },
        {
          id: "seed-route-direct",
          accountId: "acct-demo-1",
          entryId: "entry-gd",
          egressId: "landing-sg",
          port: 24000,
          enabled: true,
          udp: false,
          hideNative: false,
          state: "verified",
        },
        {
          id: "seed-route-legacy-pending",
          accountId: "acct-demo-1",
          entryId: "entry-bj-legacy",
          relayId: "relay-hk-1",
          egressId: "landing-jp",
          pendingRelayPoolId: "pool-hk-shared",
          pendingLegacyCutover: true,
          port: 24000,
          enabled: true,
          udp: false,
          hideNative: false,
          state: "verified",
        },
      ];
  if (accountScenario === "multi") {
    routes.push({
      id: "seed-route-same-pair",
      accountId: "acct-demo-1b",
      entryId: "entry-sh",
      egressId: "landing-jp",
      relayPoolId: "pool-hk-shared",
      activeRelays: 2,
      activeRelayIds: ["relay-hk-1", "relay-hk-2"],
      port: 24001,
      enabled: true,
      udp: false,
      hideNative: false,
      state: "verified",
    });
  }

  return {
    state: accountScenario === "awaiting-handover" ? "awaiting-handover" : "owned",
    availability: { revision: "1", nodes: {} },
    accounts,
    endpoints: [
      { id: "ep-sh", entryId: "entry-sh", nodeId: "entry-sh", name: "模拟上海入口", retired: false },
      { id: "ep-gd", entryId: "entry-gd", nodeId: "entry-gd", name: "模拟广州入口", retired: false },
      { id: "ep-bj", entryId: "entry-bj-legacy", nodeId: "entry-bj-legacy", name: "模拟北京旧版入口", retired: false },
      { id: "ep-hz", entryId: "entry-hz-pending", nodeId: "entry-hz-pending", name: "模拟杭州待同步入口", retired: false },
      { id: "ep-unauth", entryId: "entry-unauth", nodeId: "entry-unauth", name: "模拟未授权入口", retired: false },
    ],
    nodes: [
      { id: "entry-sh", name: "模拟上海入口" },
      { id: "entry-gd", name: "模拟广州入口" },
      { id: "entry-bj-legacy", name: "模拟北京旧版入口" },
      { id: "entry-hz-pending", name: "模拟杭州待同步入口" },
      { id: "entry-unauth", name: "模拟未授权入口" },
      { id: "landing-jp", name: "模拟东京固定出口" },
      { id: "landing-sg", name: "模拟新加坡固定出口" },
      { id: "landing-us-v4", name: "模拟美西仅 IPv4 出口" },
      { id: "relay-hk-1", name: "模拟香港中转 A" },
      { id: "relay-hk-2", name: "模拟香港中转 B" },
      { id: "relay-v6-1", name: "模拟欧洲纯 IPv6 中转" },
      { id: "landing-nocert", name: "模拟未登记证书落地" },
    ],
    runtimes: [
      {
        id: "entry-sh",
        role: "entry",
        revision: "10",
        appliedRevision: "10",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.11",
        publicIpv6: "2001:db8::11",
        reportedAt: nowIso,
        peers: ["landing-jp", "landing-sg", "landing-us-v4"],
      },
      {
        id: "entry-gd",
        role: "entry",
        revision: "10",
        appliedRevision: "10",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.12",
        publicIpv6: "2001:db8::12",
        reportedAt: nowIso,
        peers: ["landing-jp", "landing-sg"],
      },
      {
        id: "entry-bj-legacy",
        role: "entry",
        revision: "4",
        appliedRevision: "4",
        runtimeReady: true,
        relayPoolCapable: false,
        publicIpv4: "198.51.100.13",
        reportedAt: nowIso,
        peers: ["landing-jp"],
      },
      {
        id: "entry-hz-pending",
        role: "entry",
        revision: "8",
        appliedRevision: "7",
        runtimeReady: false,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.14",
        reportedAt: nowIso,
        peers: ["landing-jp", "landing-sg"],
      },
      {
        id: "entry-unauth",
        role: "entry",
        revision: "9",
        appliedRevision: "9",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.15",
        reportedAt: nowIso,
        peers: ["landing-jp", "landing-sg"],
      },
      {
        id: "landing-jp",
        certificateId: syntheticCert(1),
        role: "landing",
        revision: "6",
        appliedRevision: "6",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "203.0.113.21",
        publicIpv6: "2001:db8::21",
        egressIp: "203.0.113.21",
        reportedAt: nowIso,
        peers: [],
      },
      {
        id: "landing-sg",
        certificateId: syntheticCert(2),
        role: "landing",
        revision: "6",
        appliedRevision: "6",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "203.0.113.22",
        publicIpv6: "2001:db8::22",
        egressIp: "203.0.113.22",
        reportedAt: nowIso,
        peers: [],
      },
      {
        id: "landing-us-v4",
        certificateId: syntheticCert(3),
        role: "landing",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "203.0.113.23",
        egressIp: "203.0.113.23",
        reportedAt: nowIso,
        peers: [],
      },
      {
        id: "relay-hk-1",
        certificateId: syntheticCert(4),
        role: "landing",
        revision: "7",
        appliedRevision: "7",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.41",
        publicIpv6: "2001:db8::41",
        egressIp: "198.51.100.41",
        reportedAt: nowIso,
        peers: [],
      },
      {
        id: "relay-hk-2",
        certificateId: syntheticCert(5),
        role: "landing",
        revision: "7",
        appliedRevision: "7",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.42",
        egressIp: "198.51.100.42",
        reportedAt: nowIso,
        peers: [],
      },
      {
        id: "relay-v6-1",
        certificateId: syntheticCert(6),
        role: "landing",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv6: "2001:db8::61",
        reportedAt: nowIso,
        peers: [],
      },
      {
        id: "landing-nocert",
        role: "landing",
        revision: "3",
        appliedRevision: "3",
        runtimeReady: true,
        relayPoolCapable: false,
        publicIpv4: "203.0.113.99",
        egressIp: "203.0.113.99",
        reportedAt: nowIso,
        peers: [],
      },
    ],
    relayPools: isEmptyScenario
      ? []
      : [
      {
        id: "pool-hk-shared",
        name: "香港双线共享中转池",
        revision: "3",
        strategy: { expected: 1, maxRttMs: 500, tolerance: 0.1 },
        members: [
          {
            nodeId: "relay-hk-1",
            certificateId: syntheticCert(4),
            ingressIpv4: "198.51.100.41",
            ingressIpv6: "2001:db8::41",
            egressIpv4: "198.51.100.41",
            egressIpv6: "2001:db8::41",
            drained: false,
            nodeSuspended: false,
            runtimeReady: true,
          },
          {
            nodeId: "relay-hk-2",
            certificateId: syntheticCert(5),
            ingressIpv4: "198.51.100.42",
            egressIpv4: "198.51.100.42",
            drained: false,
            nodeSuspended: false,
            runtimeReady: true,
          },
        ],
        routeIds: routes.filter((r) => r.relayPoolId === "pool-hk-shared").map((r) => r.id),
      },
      {
        id: "pool-v6-only",
        name: "纯 IPv6 实验池",
        revision: "1",
        strategy: { expected: 1, maxRttMs: 500, tolerance: 0 },
        members: [
          {
            nodeId: "relay-v6-1",
            certificateId: syntheticCert(6),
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
    routes,
  };
}

function buildProductionScaleSyntheticInventory(): { inventory: Inventory; latencies: RouteLatency[] } {
  const nowIso = new Date().toISOString();
  const staleIso = new Date(Date.now() - 42 * 60_000).toISOString();

  // 100% synthetic 29-host / 30-role / 34-route fallback mirroring large topology scale
  // (zero real display names, IPs, credentials, or production identifiers)
  const entrySpecs = Array.from({ length: 19 }, (_, idx) => {
    const num = String(idx + 1).padStart(2, "0");
    const isDual = idx === 18;
    return {
      id: `syn-entry-${num}`,
      endpointId: `syn-ep-${num}`,
      nodeId: isDual ? "syn-landing-sg" : `syn-entry-${num}`,
      name: isDual ? "模拟新加坡双角色节点" : `模拟入口节点 ${num}`,
      ipv4: `198.51.100.${101 + idx}`,
      ipv6: `2001:db8:1::${101 + idx}`,
    };
  });

  const landingSpecs = [
    { id: "syn-landing-hk-hub", name: "模拟香港中转枢纽", ip: "203.0.113.10", cert: 10 },
    { id: "syn-landing-us-a", name: "模拟美西直连出口 A", ip: "203.0.113.11", cert: 11 },
    { id: "syn-landing-us-b", name: "模拟美西直连出口 B", ip: "203.0.113.12", cert: 12 },
    { id: "syn-landing-sg", name: "模拟新加坡双角色节点", ip: "203.0.113.13", cert: 13 },
    { id: "syn-landing-tw", name: "模拟台北固定出口", ip: "203.0.113.14", cert: 14 },
    { id: "syn-landing-jp", name: "模拟东京固定出口", ip: "203.0.113.15", cert: 15 },
    { id: "syn-landing-sb-1", name: "模拟备选落地 01", ip: "203.0.113.21", cert: 21 },
    { id: "syn-landing-sb-2", name: "模拟备选落地 02", ip: "203.0.113.22", cert: 22 },
    { id: "syn-landing-sb-3", name: "模拟备选落地 03", ip: "203.0.113.23", cert: 23 },
    { id: "syn-landing-sb-4", name: "模拟备选落地 04", ip: "203.0.113.24", cert: 24 },
    { id: "syn-landing-sb-5", name: "模拟备选落地 05", ip: "203.0.113.25", cert: 25 },
  ];

  const routes: Route[] = [];
  const latencies: RouteLatency[] = [];
  let seq = 1;
  const addDirect = (entryId: string, egressId: string, ms: number) => {
    const id = `syn-route-d-${seq++}`;
    routes.push({
      id,
      accountId: "syn-acct-main",
      entryId,
      egressId,
      port: 24000,
      enabled: true,
      udp: false,
      hideNative: false,
      state: "verified",
    });
    latencies.push({
      routeId: id,
      entryId,
      landingId: egressId,
      port: 24000,
      state: "stale",
      latencyMs: ms,
      checkedAt: staleIso,
    });
  };
  const addFixedRelay = (entryId: string, relayId: string, egressId: string) => {
    routes.push({
      id: `syn-route-r-${seq++}`,
      accountId: "syn-acct-main",
      entryId,
      relayId,
      egressId,
      pendingRelayPoolId: "syn-pool-unbound",
      pendingLegacyCutover: true,
      port: 24000,
      enabled: true,
      udp: false,
      hideNative: false,
      state: "verified",
    });
  };

  // 6 multi-route entries -> HK hub direct (6) + 3 fixed-relay exits (18)
  for (let i = 0; i < 6; i += 1) {
    const eid = entrySpecs[i].id;
    addDirect(eid, "syn-landing-hk-hub", 0.4 + i * 0.2);
    addFixedRelay(eid, "syn-landing-hk-hub", "syn-landing-sg");
    addFixedRelay(eid, "syn-landing-hk-hub", "syn-landing-tw");
    addFixedRelay(eid, "syn-landing-hk-hub", "syn-landing-jp");
  }
  // 1 direct-only entry to HK hub (1 -> total 7 direct to HK hub)
  addDirect(entrySpecs[6].id, "syn-landing-hk-hub", 1.8);
  // 5 direct entries to US-A
  for (let i = 7; i < 12; i += 1) {
    addDirect(entrySpecs[i].id, "syn-landing-us-a", 1.2 + (i - 7) * 0.5);
  }
  // 4 direct entries to US-B
  for (let i = 12; i < 16; i += 1) {
    addDirect(entrySpecs[i].id, "syn-landing-us-b", 2.0 + (i - 12) * 0.7);
  }
  // Entries 17..19 (3 entries including dual-role syn-entry-19) have 0 forwarding routes -> quiet native dock

  const nodeMap = new Map<string, { id: string; name: string }>();
  for (const e of entrySpecs) {
    nodeMap.set(e.id, { id: e.id, name: e.name });
  }
  for (const l of landingSpecs) {
    nodeMap.set(l.id, { id: l.id, name: l.name });
  }

  return {
    inventory: {
      state: "owned",
      accounts: [
        {
          account: {
            id: "syn-acct-main",
            displayName: "合成同规模演示账户",
            desiredRevision: "34",
            plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
          },
          entryIds: entrySpecs.map((e) => e.id),
          usage: [],
          schedule: { nextResetAt: "" },
          traffic: {},
        },
      ],
      endpoints: entrySpecs.map((e) => ({
        id: e.endpointId,
        entryId: e.id,
        nodeId: e.nodeId,
        name: e.name,
        retired: false,
      })),
      nodes: [...nodeMap.values()],
      runtimes: [
        ...entrySpecs.map((e) => ({
          id: e.id,
          role: "entry" as const,
          revision: "12",
          appliedRevision: "12",
          runtimeReady: true,
          relayPoolCapable: true,
          publicIpv4: e.ipv4,
          publicIpv6: e.ipv6,
          reportedAt: nowIso,
          peers: [],
        })),
        ...landingSpecs.map((l) => ({
          id: l.id,
          certificateId: syntheticCert(l.cert),
          role: "landing" as const,
          revision: "12",
          appliedRevision: "12",
          runtimeReady: true,
          relayPoolCapable: true,
          publicIpv4: l.ip,
          egressIp: l.ip,
          reportedAt: nowIso,
          peers: [],
        })),
      ],
      relayPools: [
        {
          id: "syn-pool-unbound",
          name: "模拟未绑定中转池（不入当前流向）",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500, tolerance: 0.1 },
          members: [
            {
              nodeId: "syn-landing-hk-hub",
              certificateId: syntheticCert(10),
              ingressIpv4: "203.0.113.10",
              egressIpv4: "203.0.113.10",
              drained: false,
              nodeSuspended: false,
              runtimeReady: true,
            },
          ],
          routeIds: [],
        },
      ],
      routes,
    },
    latencies,
  };
}

function cloneInventory(inv: Inventory): Inventory {
  return JSON.parse(JSON.stringify(inv)) as Inventory;
}

const FAULT_LABELS: Record<FaultMode, string> = {
  normal: "正常顺序保存（新线路先待核验，不提前进订阅）",
  "post-write-refresh-fail": "保存成功但回读刷新失败（验证只写一次）",
  "fail-second-route": "第 2 条失败（部分保存 + 仅重试待保存）",
  "lost-response-saved": "第 2 条响应丢失但已落地（回读防重）",
  "pool-reconcile-fail": "建新池响应+回读均失败（重试先回读识别）",
  "external-revision": "外部并发修订冲突（需人工勾选确认）",
  "empty-pool-before-retry": "第 1 条后模拟池被清空（重试前复检阻断）",
  "sub-order-fail-once": "订阅清单首次读取失败（同区重新读取恢复）",
};

type AdminHandler = (operation: string, body: unknown, signal?: AbortSignal) => Promise<Response>;

const originalFetch = window.fetch.bind(window);
let activeAdminHandler: AdminHandler | null = null;

window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const urlString = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const parsed = new URL(urlString, window.location.origin);
  if (parsed.pathname.startsWith("/v1/admin/") && activeAdminHandler) {
    const operation = parsed.pathname.slice("/v1/admin/".length);
    const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : {};
    return activeAdminHandler(operation, body, init?.signal ?? undefined);
  }
  return originalFetch(input, init);
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function textResponse(message: string, status: number): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain" } });
}

function delayWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function buildSubscriptionOrderView(
  server: Inventory,
  accountId: string,
  savedOrderByAccount: Map<string, string[]>,
): SubscriptionOrderView {
  const account = server.accounts.find((item) => item.account.id === accountId);
  if (!account || !account.account.plan.enabled) {
    return { revision: account?.account.desiredRevision ?? "0", inventory: "empty", available: false, items: [] };
  }
  const nodeNames = new Map(server.nodes.map((node) => [node.id, node.name]));
  const hiddenEntries = new Set(
    server.routes
      .filter((r) => r.accountId === accountId && r.enabled && r.hideNative)
      .map((r) => r.entryId),
  );
  const rawItems: SubscriptionOrderItem[] = [];
  for (const entryId of account.entryIds ?? []) {
    if (hiddenEntries.has(entryId)) continue;
    const rt = server.runtimes.find((node) => node.id === entryId && node.runtimeReady);
    if (!rt) continue;
    rawItems.push({
      id: `native/vless/${entryId}`,
      name: `${nodeNames.get(entryId) ?? entryId}（直连）`,
      kind: "native",
      protocol: "vless",
    });
  }
  for (const route of server.routes) {
    if (route.accountId !== accountId || !route.enabled || route.state !== "verified") continue;
    if (route.relayPoolId && (route.activeRelays ?? route.activeRelayIds?.length ?? 0) === 0) continue;
    rawItems.push({
      id: `route/${route.id}`,
      name:
        route.name ||
        `${nodeNames.get(route.entryId) ?? route.entryId} → ${nodeNames.get(route.egressId) ?? route.egressId}`,
      kind: "route",
      protocol: "vless",
    });
  }
  const customOrder = savedOrderByAccount.get(accountId);
  const ordered = customOrder
    ? [
        ...customOrder
          .map((id) => rawItems.find((item) => item.id === id))
          .filter((item): item is SubscriptionOrderItem => Boolean(item)),
        ...rawItems.filter((item) => !customOrder.includes(item.id)),
      ]
    : rawItems;
  return {
    revision: account.account.desiredRevision,
    inventory: ordered.map((item) => item.id).join(","),
    available: ordered.length > 0,
    items: ordered,
  };
}

function PreviewApp() {
  const initialParamsRef = useRef<{ scenario: AccountScenario; view: RouteWorkspaceView } | null>(null);
  if (!initialParamsRef.current) {
    initialParamsRef.current = parseInitialParams();
  }
  const initialParams = initialParamsRef.current;

  const [accountScenario, setAccountScenario] = useState<AccountScenario>(initialParams.scenario);
  const [routesView, setRoutesView] = useState<RouteWorkspaceView>(initialParams.view);
  const [snapshotBanner, setSnapshotBanner] = useState<SnapshotBannerState>(() =>
    initialParams.scenario === "local-snapshot" ? { kind: "loading" } : { kind: "synthetic" },
  );
  const [snapshotReady, setSnapshotReady] = useState(() => initialParams.scenario !== "local-snapshot");
  const [faultMode, setFaultMode] = useState<FaultMode>("normal");
  const [resetCounter, setResetCounter] = useState(1);
  const [opLogs, setOpLogs] = useState<OpLogEntry[]>([]);
  const [counts, setCounts] = useState({ routeWrites: 0, subLookups: 0, pendingVerify: 0 });

  const serverInventoryRef = useRef<Inventory>(
    initialParams.scenario === "local-snapshot"
      ? buildProductionScaleSyntheticInventory().inventory
      : buildSyntheticInventory(initialParams.scenario),
  );
  const serverLatenciesRef = useRef<RouteLatency[]>([]);
  const readOnlySnapshotRef = useRef<boolean>(false);
  const snapshotAbortRef = useRef<AbortController | null>(null);
  const savedOrderRef = useRef<Map<string, string[]>>(new Map());
  const faultModeRef = useRef<FaultMode>(faultMode);
  faultModeRef.current = faultMode;
  const faultConsumedRef = useRef({
    routeAttempt: 0,
    poolFailOnce: false,
    reconcileFailOnce: false,
    postWriteRefreshFailOnce: false,
    subOrderFailOnce: false,
    emptyPoolAfterReconcile: "",
  });
  const logSeqRef = useRef(1);

  const appendLog = useCallback((operation: string, summary: string, outcome: "ok" | "error") => {
    const id = logSeqRef.current++;
    const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    setOpLogs((prev) => [{ id, time, operation, summary, outcome }, ...prev].slice(0, 40));
  }, []);

  const syncPendingVerifyCount = useCallback(() => {
    const pendingVerify = serverInventoryRef.current.routes.filter(
      (r) => r.enabled && r.state === "reconciling",
    ).length;
    setCounts((prev) => ({ ...prev, pendingVerify }));
  }, []);

  const loadLocalSnapshot = useCallback(
    async (signal?: AbortSignal) => {
      setSnapshotBanner({ kind: "loading" });
      setSnapshotReady(false);
      readOnlySnapshotRef.current = true;
      savedOrderRef.current = new Map();
      setCounts({ routeWrites: 0, subLookups: 0, pendingVerify: 0 });
      try {
        const res = await originalFetch("/preview/local-snapshot.json", {
          method: "GET",
          cache: "no-store",
          signal,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const payload = (await res.json()) as LocalSnapshotPayload;
        if (!payload.business || !Array.isArray(payload.business.runtimes) || !Array.isArray(payload.business.routes)) {
          throw new Error("快照格式无效");
        }
        if (signal?.aborted) return;
        serverInventoryRef.current = cloneInventory(payload.business);
        serverLatenciesRef.current = Array.isArray(payload.latencies) ? payload.latencies : [];
        readOnlySnapshotRef.current = true;
        const capturedAt = payload.capturedAtSGT || payload.capturedAt || "本机脱敏只读快照";
        setSnapshotBanner({ kind: "loaded", capturedAt });
        appendLog(
          "local-snapshot",
          `已从回环只读中间件加载本地脱敏快照（${payload.business.runtimes.length} 角色 · ${payload.business.routes.length} 条线路 · ${capturedAt}）`,
          "ok",
        );
      } catch (err) {
        if (signal?.aborted) return;
        const reason = err instanceof Error ? err.message : "无法读取本地快照";
        const fallback = buildProductionScaleSyntheticInventory();
        serverInventoryRef.current = fallback.inventory;
        serverLatenciesRef.current = fallback.latencies;
        readOnlySnapshotRef.current = false;
        setSnapshotBanner({ kind: "fallback", reason });
        appendLog(
          "local-snapshot",
          `本地脱敏快照不可用（${reason}），已自动回退为同规模 100% 合成数据（29 模拟主机 / 30 角色 / 34 线路）`,
          "error",
        );
      } finally {
        if (!signal?.aborted) {
          setSnapshotReady(true);
          setResetCounter((c) => c + 1);
        }
      }
    },
    [appendLog],
  );

  useEffect(() => {
    if (initialParams.scenario === "local-snapshot") {
      const controller = new AbortController();
      snapshotAbortRef.current = controller;
      void loadLocalSnapshot(controller.signal);
    }
    return () => {
      snapshotAbortRef.current?.abort();
      snapshotAbortRef.current = null;
    };
  }, [initialParams.scenario, loadLocalSnapshot]);

  const handleAdminRequest = useCallback<AdminHandler>(
    async (operation, body, signal) => {
      await delayWithSignal(80, signal);
      const payload = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
      const server = cloneInventory(serverInventoryRef.current);
      const mode = faultModeRef.current;

      if (operation === "business") {
        if (faultConsumedRef.current.reconcileFailOnce) {
          faultConsumedRef.current.reconcileFailOnce = false;
          appendLog("business", "首次回读模拟网络断开（下次重试将先回读）", "error");
          return textResponse("模拟首次回读失败：控制端暂时不可达", 503);
        }
        if (faultConsumedRef.current.postWriteRefreshFailOnce) {
          faultConsumedRef.current.postWriteRefreshFailOnce = false;
          appendLog("business", "保存后刷新清单模拟临时失败（只读刷新可恢复，不重发写请求）", "error");
          return textResponse("模拟刷新清单暂时失败", 503);
        }
        appendLog("business", `读取清单（${server.routes.length} 条线路 · ${server.relayPools?.length ?? 0} 个池）`, "ok");
        if (faultConsumedRef.current.emptyPoolAfterReconcile) {
          const targetPoolId = faultConsumedRef.current.emptyPoolAfterReconcile;
          faultConsumedRef.current.emptyPoolAfterReconcile = "";
          const nextServer = cloneInventory(serverInventoryRef.current);
          if (nextServer.relayPools) {
            nextServer.relayPools = nextServer.relayPools.map((p) =>
              p.id === targetPoolId ? { ...p, members: [] } : p,
            );
            serverInventoryRef.current = nextServer;
            appendLog("external", `模拟外部在重试前清空了池 ${targetPoolId}`, "error");
          }
        }
        return jsonResponse(server);
      }

      if (operation === "route-latencies") {
        return jsonResponse({ latencies: serverLatenciesRef.current });
      }
      if (operation === "link-speeds") {
        // Hold long-poll afterRevision requests until aborted (matches backend contract and avoids tight polling loops)
        if (typeof payload.afterRevision === "string" && payload.afterRevision.length > 0) {
          await new Promise<never>((_resolve, reject) => {
            if (signal?.aborted) {
              reject(new DOMException("Aborted", "AbortError"));
              return;
            }
            signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
          });
        }
        return jsonResponse({ revision: "1", channels: [], tests: [] });
      }
      if (operation === "network-optimization") {
        return jsonResponse({ nodes: [] });
      }
      if (operation === "ip-quality") {
        return jsonResponse({ targets: [], checks: [] });
      }

      // Guard mutating operations in read-only local snapshot mode
      const isReadOnlySnapshot = readOnlySnapshotRef.current;
      const isMutating =
        operation === "routes" ||
        operation === "relay-pools" ||
        operation === "accounts" ||
        operation === "entry-relay-config" ||
        (operation === "subscription-order" && Array.isArray(payload.ids)) ||
        (operation === "socket-cutover" && payload.action !== "inspect");
      if (isReadOnlySnapshot && isMutating) {
        appendLog(operation, "已拦截写操作：本地脱敏快照预览为只读模式", "error");
        return textResponse("当前为本地脱敏快照只读预览，不支持写入；请切换到合成场景进行写操作演练。", 403);
      }

      if (operation === "subscription-order") {
        const accountId = String(payload.accountId ?? "");
        if (Array.isArray(payload.ids)) {
          const acc = server.accounts.find((a) => a.account.id === accountId);
          if (!acc) return textResponse("account not found", 404);
          savedOrderRef.current.set(
            accountId,
            payload.ids.map((id) => String(id)),
          );
          acc.account.desiredRevision = (BigInt(acc.account.desiredRevision) + 1n).toString();
          serverInventoryRef.current = server;
          appendLog("subscription-order", `保存账户 ${accountId} 订阅顺序（${payload.ids.length} 项）`, "ok");
          return jsonResponse({ ok: true });
        }
        if (mode === "sub-order-fail-once" && !faultConsumedRef.current.subOrderFailOnce) {
          faultConsumedRef.current.subOrderFailOnce = true;
          appendLog("subscription-order", `模拟账户 ${accountId} 订阅清单首次读取失败`, "error");
          return textResponse("模拟订阅清单读取超时", 503);
        }
        const view = buildSubscriptionOrderView(server, accountId, savedOrderRef.current);
        appendLog("subscription-order", `读取账户 ${accountId} 可发布订阅清单（${view.items.length} 项）`, "ok");
        return jsonResponse(view);
      }

      if (operation === "account-subscription") {
        const accountId = String(payload.accountId ?? "");
        setCounts((prev) => ({ ...prev, subLookups: prev.subLookups + 1 }));
        appendLog("account-subscription", `人工点击读取账户 ${accountId} 合成演示订阅链接`, "ok");
        return jsonResponse({
          subscriptionUrl: `https://sub.example.invalid/sub/synthetic-demo-${encodeURIComponent(accountId)}`,
        });
      }

      if (operation === "relay-pools") {
        const poolInput = payload.pool as {
          id: string;
          name: string;
          strategy: RelayPoolStrategy;
          members: RelayPoolMember[];
        };
        const expectedRevision = String(payload.expectedRevision ?? "0");
        const existing = (server.relayPools ?? []).find((p) => p.id === poolInput.id);
        if (expectedRevision === "0" && existing) {
          appendLog("relay-pools", `创建池 ${poolInput.id} 冲突（已存在）`, "error");
          return textResponse("relay pool already exists", 409);
        }
        const createdView: RelayPoolView = {
          id: poolInput.id,
          name: poolInput.name,
          revision: "1",
          strategy: {
            expected: poolInput.strategy.expected,
            maxRttMs: poolInput.strategy.maxRttMs,
            tolerance: poolInput.strategy.tolerance ?? 0,
          },
          members: poolInput.members.map((m) => ({
            ...m,
            drained: Boolean(m.drained),
            nodeSuspended: false,
            runtimeReady: true,
          })),
          routeIds: [],
        };
        server.relayPools = [...(server.relayPools ?? []), createdView];
        serverInventoryRef.current = server;
        if (mode === "pool-reconcile-fail" && !faultConsumedRef.current.poolFailOnce) {
          faultConsumedRef.current.poolFailOnce = true;
          faultConsumedRef.current.reconcileFailOnce = true;
          appendLog("relay-pools", `池 ${poolInput.id} 已落地但模拟响应超时`, "error");
          return textResponse("模拟建池响应超时", 503);
        }
        appendLog("relay-pools", `新建中转池 ${poolInput.id}（rev 1）`, "ok");
        return jsonResponse({ poolId: createdView.id, revision: "1" });
      }

      if (operation === "routes") {
        setCounts((prev) => ({ ...prev, routeWrites: prev.routeWrites + 1 }));
        faultConsumedRef.current.routeAttempt += 1;
        const attempt = faultConsumedRef.current.routeAttempt;
        const accountId = String(payload.accountId ?? "");
        const expectedRevision = String(payload.expectedRevision ?? "");
        const acc = server.accounts.find((a) => a.account.id === accountId);
        if (!acc) return textResponse("account not found", 404);
        if (expectedRevision !== acc.account.desiredRevision) {
          appendLog("routes", `CAS 修订冲突（expected R${expectedRevision} != R${acc.account.desiredRevision}）`, "error");
          return textResponse("revision conflict", 409);
        }

        if (payload.delete === true) {
          const targetId = String(payload.id ?? "");
          server.routes = server.routes.filter((r) => r.id !== targetId);
          acc.account.desiredRevision = (BigInt(acc.account.desiredRevision) + 1n).toString();
          serverInventoryRef.current = server;
          syncPendingVerifyCount();
          appendLog("routes", `删除线路 ${targetId}`, "ok");
          return jsonResponse({ accountId, desiredRevision: acc.account.desiredRevision });
        }

        if (mode === "fail-second-route" && attempt === 2) {
          appendLog("routes", `第 2 条线路 ${String(payload.entryId)} 模拟临时失败`, "error");
          return textResponse("模拟控制端临时失败：第 2 条线路未写入", 503);
        }
        if (mode === "empty-pool-before-retry" && attempt === 2) {
          faultConsumedRef.current.emptyPoolAfterReconcile = String(payload.relayPoolId ?? "");
          appendLog("routes", "第 2 条失败（随后模拟外部在重试前清空目标池）", "error");
          return textResponse("模拟第 2 条失败", 503);
        }

        const routeId = String(payload.id ?? `rt-${Date.now()}`);
        const existingIndex = server.routes.findIndex((r) => r.id === routeId);
        const nextRev = (BigInt(acc.account.desiredRevision) + 1n).toString();
        if (existingIndex >= 0) {
          const prevRoute = server.routes[existingIndex];
          server.routes[existingIndex] = {
            ...prevRoute,
            enabled: typeof payload.enabled === "boolean" ? payload.enabled : prevRoute.enabled,
            udp: typeof payload.udp === "boolean" ? payload.udp : prevRoute.udp,
            hideNative: typeof payload.hideNative === "boolean" ? payload.hideNative : prevRoute.hideNative,
          };
          acc.account.desiredRevision = nextRev;
          serverInventoryRef.current = server;
          appendLog("routes", `更新线路 ${routeId}（R${nextRev}）`, "ok");
          return jsonResponse({ accountId, desiredRevision: nextRev });
        }

        const newRoute: Route = {
          id: routeId,
          accountId,
          entryId: String(payload.entryId ?? ""),
          egressId: String(payload.egressId ?? ""),
          relayPoolId: typeof payload.relayPoolId === "string" ? payload.relayPoolId : undefined,
          activeRelays: typeof payload.relayPoolId === "string" ? 0 : undefined,
          activeRelayIds: typeof payload.relayPoolId === "string" ? [] : undefined,
          landingAddress: typeof payload.landingAddress === "string" ? payload.landingAddress : undefined,
          expectedExit: typeof payload.expectedExit === "string" ? payload.expectedExit : undefined,
          egressIp: typeof payload.egressIp === "string" ? payload.egressIp : undefined,
          ingressFamily: typeof payload.ingressFamily === "string" ? payload.ingressFamily : undefined,
          name: typeof payload.name === "string" ? payload.name : undefined,
          port: typeof payload.relayPoolId === "string" ? 24001 : 24000,
          enabled: payload.enabled !== false,
          udp: Boolean(payload.udp),
          hideNative: Boolean(payload.hideNative),
          state: "reconciling",
        };
        if (mode === "external-revision" && attempt === 2) {
          acc.account.desiredRevision = (BigInt(expectedRevision) + 2n).toString();
          serverInventoryRef.current = server;
          appendLog("routes", `第 2 条冲突：外部已推进至 R${acc.account.desiredRevision}`, "error");
          return textResponse("concurrent operator revision conflict", 409);
        }

        acc.account.desiredRevision = nextRev;
        server.routes = [...server.routes, newRoute];
        if (newRoute.relayPoolId && server.relayPools) {
          server.relayPools = server.relayPools.map((p) =>
            p.id === newRoute.relayPoolId ? { ...p, routeIds: [...p.routeIds, newRoute.id] } : p,
          );
        }
        serverInventoryRef.current = server;
        syncPendingVerifyCount();

        if (mode === "lost-response-saved" && attempt === 2) {
          appendLog("routes", `第 2 条 ${newRoute.entryId} 已写入 R${nextRev} 但模拟响应丢失`, "error");
          return textResponse("模拟响应丢失", 503);
        }
        if (mode === "post-write-refresh-fail") {
          faultConsumedRef.current.postWriteRefreshFailOnce = true;
        }
        appendLog(
          "routes",
          `保存 ${newRoute.entryId} → ${newRoute.egressId}（id=${newRoute.id.slice(0, 8)} · R${expectedRevision} → R${nextRev}）`,
          "ok",
        );
        const res: AccountChangeResult = {
          accountId,
          desiredRevision: nextRev,
          appliedRevision: expectedRevision,
          state: "reconciling",
          pendingEntries: [newRoute.entryId],
        };
        return jsonResponse(res);
      }

      if (operation === "accounts") {
        const accountId = String(payload.id ?? `acct-demo-${Date.now()}`);
        const rawName = typeof payload.name === "string" ? payload.name : typeof payload.displayName === "string" ? payload.displayName : "";
        const displayName = rawName.trim() || "新建演示账户";
        const entryIds = Array.isArray(payload.entryIds) ? payload.entryIds.map((e) => String(e)) : [];
        if (entryIds.length === 0) {
          appendLog("accounts", `拒绝创建 ${displayName}：缺少授权入口`, "error");
          return textResponse("account creation not confirmed", 409);
        }
        const rawPlan = payload.plan && typeof payload.plan === "object" ? (payload.plan as Record<string, unknown>) : {};
        const plan = {
          totalBytes: typeof rawPlan.totalBytes === "string" ? rawPlan.totalBytes : "0",
          expiryTime: typeof rawPlan.expiryTime === "string" ? rawPlan.expiryTime : "0",
          resetDays: typeof rawPlan.resetDays === "number" && Number.isFinite(rawPlan.resetDays) ? rawPlan.resetDays : 0,
          enabled: typeof rawPlan.enabled === "boolean" ? rawPlan.enabled : true,
        };
        server.accounts = [
          ...server.accounts,
          {
            account: {
              id: accountId,
              displayName,
              desiredRevision: "1",
              plan,
            },
            entryIds,
            usage: [],
            schedule: { nextResetAt: "" },
            traffic: {},
          },
        ];
        serverInventoryRef.current = server;
        appendLog("accounts", `新建演示账户 ${displayName}（${accountId} · ${entryIds.length} 个入口）`, "ok");
        return jsonResponse({ accountId, desiredRevision: "1" });
      }

      if (operation === "account-plan") {
        const accountId = String(payload.accountId ?? "");
        const acc = server.accounts.find((a) => a.account.id === accountId);
        if (!acc) return textResponse("account not found", 404);
        const rawPlan = payload.plan && typeof payload.plan === "object" ? (payload.plan as Record<string, unknown>) : {};
        acc.account.plan = {
          totalBytes: typeof rawPlan.totalBytes === "string" ? rawPlan.totalBytes : acc.account.plan.totalBytes,
          expiryTime: typeof rawPlan.expiryTime === "string" ? rawPlan.expiryTime : acc.account.plan.expiryTime,
          resetDays: typeof rawPlan.resetDays === "number" && Number.isFinite(rawPlan.resetDays) ? rawPlan.resetDays : acc.account.plan.resetDays,
          enabled: typeof rawPlan.enabled === "boolean" ? rawPlan.enabled : acc.account.plan.enabled,
        };
        acc.account.desiredRevision = (BigInt(acc.account.desiredRevision) + 1n).toString();
        serverInventoryRef.current = server;
        appendLog("account-plan", `更新账户 ${acc.account.displayName}（R${acc.account.desiredRevision}）`, "ok");
        return jsonResponse({ accountId, desiredRevision: acc.account.desiredRevision });
      }

      if (operation === "account-reset") {
        const accountId = String(payload.accountId ?? "");
        const acc = server.accounts.find((a) => a.account.id === accountId);
        if (!acc) return textResponse("account not found", 404);
        acc.usage = acc.usage.map((u) => ({ ...u, baseline: u.observed }));
        acc.account.desiredRevision = (BigInt(acc.account.desiredRevision) + 1n).toString();
        serverInventoryRef.current = server;
        appendLog("account-reset", `重置账户 ${acc.account.displayName} 当前周期用量`, "ok");
        return jsonResponse({ accountId, desiredRevision: acc.account.desiredRevision });
      }

      if (operation === "availability") {
        const id = String(payload.id ?? "");
        const reason = String(payload.reason ?? "");
        const resumeAt = typeof payload.resumeAt === "string" ? payload.resumeAt : undefined;
        const currentAvail = server.availability ?? { revision: "1", nodes: {} };
        const nextNodes = { ...currentAvail.nodes };
        if (reason === "resume") {
          delete nextNodes[id];
        } else if (id) {
          nextNodes[id] = { reason, changedAt: new Date().toISOString(), ...(resumeAt ? { resumeAt } : {}) };
        }
        server.availability = {
          revision: (BigInt(currentAvail.revision || "0") + 1n).toString(),
          nodes: nextNodes,
        };
        serverInventoryRef.current = server;
        appendLog("availability", `${reason === "resume" ? "恢复验证" : "临时停用"}节点 ${id}`, "ok");
        return jsonResponse(server.availability);
      }

      if (operation === "socket-cutover" && payload.action === "inspect") {
        const targetNodeId = String(payload.targetNodeId ?? "");
        const address = String(payload.address ?? "");
        appendLog("socket-cutover", `预检 ${targetNodeId} (${address}:24000) 占用范围`, "ok");
        return jsonResponse({
          targetNodeId,
          address,
          port: 24000,
          targetRevision: "6",
          scopeDigest: "synthetic-scope-digest",
          consumers: [],
        });
      }

      appendLog(operation, "已处理合成演示操作", "ok");
      return jsonResponse({ ok: true });
    },
    [appendLog, syncPendingVerifyCount],
  );

  // Assign synchronously during render so initial mount business request is always intercepted
  activeAdminHandler = handleAdminRequest;
  useEffect(() => {
    activeAdminHandler = handleAdminRequest;
    return () => {
      if (activeAdminHandler === handleAdminRequest) activeAdminHandler = null;
    };
  }, [handleAdminRequest]);

  const resetAll = useCallback(
    (nextScenario: AccountScenario = accountScenario) => {
      snapshotAbortRef.current?.abort();
      snapshotAbortRef.current = null;
      if (nextScenario === "local-snapshot") {
        const controller = new AbortController();
        snapshotAbortRef.current = controller;
        setOpLogs([]);
        void loadLocalSnapshot(controller.signal);
        return;
      }
      readOnlySnapshotRef.current = false;
      serverLatenciesRef.current = [];
      serverInventoryRef.current = buildSyntheticInventory(nextScenario);
      savedOrderRef.current = new Map();
      faultConsumedRef.current = {
        routeAttempt: 0,
        poolFailOnce: false,
        reconcileFailOnce: false,
        postWriteRefreshFailOnce: false,
        subOrderFailOnce: false,
        emptyPoolAfterReconcile: "",
      };
      setSnapshotBanner({ kind: "synthetic" });
      setSnapshotReady(true);
      setOpLogs([]);
      setCounts({ routeWrites: 0, subLookups: 0, pendingVerify: 0 });
      setResetCounter((c) => c + 1);
    },
    [accountScenario, loadLocalSnapshot],
  );

  // Flips newly saved reconciling routes to verified WITHOUT bumping desiredRevision
  // so reviewer can verify in-section「重新读取订阅清单」picks up route/<id> cleanly.
  const simulateNodeVerification = () => {
    if (readOnlySnapshotRef.current) {
      appendLog("simulate-verify", "本地脱敏快照模式为只读预览，不支持模拟变更", "error");
      return;
    }
    const server = cloneInventory(serverInventoryRef.current);
    let verifiedCount = 0;
    const poolsById = new Map((server.relayPools ?? []).map((p) => [p.id, p]));
    server.routes = server.routes.map((route) => {
      if (!route.enabled || route.state !== "reconciling") return route;
      verifiedCount += 1;
      if (route.relayPoolId) {
        const pool = poolsById.get(route.relayPoolId);
        const readyIds = (pool?.members ?? [])
          .filter((m) => !m.drained && !m.nodeSuspended && m.runtimeReady)
          .map((m) => m.nodeId);
        return {
          ...route,
          state: "verified",
          activeRelayIds: readyIds,
          activeRelays: readyIds.length,
        };
      }
      return { ...route, state: "verified" };
    });
    serverInventoryRef.current = server;
    syncPendingVerifyCount();
    appendLog(
      "simulate-verify",
      verifiedCount > 0
        ? `已模拟 ${verifiedCount} 条新线路完成节点核验（未推进账户 desiredRevision，可点「刷新状态」或「重新读取订阅清单」查看入列）`
        : "当前没有待核验线路",
      "ok",
    );
  };

  return (
    <div style={{ minHeight: "100dvh", display: "flex", flexDirection: "column", background: "var(--gl-bg)" }}>
      <header
        style={{
          position: "sticky",
          top: 0,
          zIndex: 30,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          padding: "8px 16px",
          borderBottom: "1px solid var(--gl-line)",
          background: "var(--gl-panel)",
          fontSize: 12.5,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <strong>Glivela #250 统一线路工作区 · 本地预览</strong>
          {snapshotBanner.kind === "loaded" ? (
            <span className="gl-status" data-tone="good">
              本地脱敏快照（只读）· {snapshotBanner.capturedAt}
            </span>
          ) : snapshotBanner.kind === "fallback" ? (
            <span className="gl-status" data-tone="warning">
              快照不可用（{snapshotBanner.reason}）· 已回退 100% 合成数据
            </span>
          ) : snapshotBanner.kind === "loading" ? (
            <span className="gl-status" data-tone="muted">
              正在读取本地只读快照…
            </span>
          ) : (
            <span className="gl-status" data-tone="good">
              100% 内存模拟 · 零真实凭据
            </span>
          )}
          <span className="gl-secondary">
            POST routes: {counts.routeWrites} 次 · POST account-subscription: {counts.subLookups} 次
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div className="gl-segment" role="group" aria-label="演示场景">
            {(
              [
                ["local-snapshot", "本地脱敏快照（只读）"],
                ["single", "单账户（含池与直连）"],
                ["multi", "多账户（含同名同修订）"],
                ["empty-routes", "无线路空态"],
                ["no-accounts", "无账户空态"],
                ["empty-controller", "未初始化（empty）"],
                ["awaiting-handover", "待接管（handover）"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={accountScenario === id}
                onClick={() => {
                  setAccountScenario(id);
                  if (id === "local-snapshot") setRoutesView("topology");
                  resetAll(id);
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {accountScenario !== "local-snapshot" ? (
            <>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                模拟模式：
                <select
                  aria-label="保存模拟模式"
                  value={faultMode}
                  onChange={(e) => {
                    setFaultMode(e.target.value as FaultMode);
                    faultConsumedRef.current = {
                      routeAttempt: 0,
                      poolFailOnce: false,
                      reconcileFailOnce: false,
                      postWriteRefreshFailOnce: false,
                      subOrderFailOnce: false,
                      emptyPoolAfterReconcile: "",
                    };
                  }}
                  style={{
                    height: 28,
                    padding: "0 8px",
                    borderRadius: 6,
                    border: "1px solid var(--gl-line)",
                    background: "var(--gl-bg)",
                    color: "var(--gl-text)",
                    fontSize: 12,
                  }}
                >
                  {(Object.keys(FAULT_LABELS) as FaultMode[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {FAULT_LABELS[mode]}
                    </option>
                  ))}
                </select>
              </label>

              <Button type="button" variant="outline" onClick={simulateNodeVerification}>
                <CheckCircle2 />
                模拟节点完成核验{counts.pendingVerify > 0 ? `（${counts.pendingVerify}）` : ""}
              </Button>
            </>
          ) : null}

          <Button type="button" variant="outline" onClick={() => resetAll(accountScenario)}>
            <RotateCcw />
            {accountScenario === "local-snapshot" ? "重新读取快照" : "重置演练"}
          </Button>
        </div>
      </header>

      {snapshotBanner.kind === "loaded" ? (
        <div
          role="note"
          style={{
            margin: "8px 16px 0",
            padding: "8px 12px",
            borderRadius: 8,
            border: "1px solid color-mix(in srgb, var(--gl-accent) 40%, var(--gl-line))",
            background: "color-mix(in srgb, var(--gl-accent) 8%, var(--gl-bg))",
            fontSize: 12.5,
            lineHeight: "18px",
          }}
        >
          <strong>本地脱敏只读快照模式：</strong>当前数据仅从本机回环 dev 中间件静态读取（抓取时间{" "}
          {snapshotBanner.capturedAt}），零线上请求、零真实凭据或订阅令牌，写操作已锁定；切换顶部场景按钮可回到 100% 内存合成演练。
        </div>
      ) : snapshotBanner.kind === "fallback" ? (
        <div
          role="alert"
          style={{
            margin: "8px 16px 0",
            padding: "8px 12px",
            borderRadius: 8,
            border: "1px solid color-mix(in srgb, var(--gl-warning, #d6a34a) 55%, var(--gl-line))",
            background: "color-mix(in srgb, var(--gl-warning, #d6a34a) 10%, var(--gl-bg))",
            fontSize: 12.5,
            lineHeight: "18px",
          }}
        >
          <strong>已自动回退为同规模 100% 合成数据：</strong>本地只读快照接口返回 {snapshotBanner.reason}
          （未配置本机环境变量或被回环访问保护拒绝），当前展示 29 台模拟主机 / 30 角色 / 34 条模拟线路的合成样本，非真实线上资产。
        </div>
      ) : null}

      <details
        style={{
          margin: "8px 16px 0",
          border: "1px solid var(--gl-line)",
          borderRadius: 8,
          padding: "6px 12px",
          background: "var(--gl-panel)",
          fontSize: 12,
        }}
      >
        <summary style={{ cursor: "pointer", fontWeight: 550 }}>
          模拟控制端 API 调用记录（{opLogs.length} 条 · 可核对只写一次与零自动凭据读取）
        </summary>
        {opLogs.length === 0 ? (
          <p className="gl-context-copy" style={{ marginTop: 6 }}>
            尚无记录。
          </p>
        ) : (
          <ul style={{ margin: "6px 0 0", paddingLeft: 18, display: "flex", flexDirection: "column", gap: 3 }}>
            {opLogs.map((entry) => (
              <li
                key={entry.id}
                style={{ color: entry.outcome === "error" ? "var(--destructive,#dc5b5b)" : "var(--gl-text)" }}
              >
                [{entry.time}] <code>{entry.operation}</code> — {entry.summary}
              </li>
            ))}
          </ul>
        )}
      </details>

      <div style={{ flex: 1 }}>
        {snapshotReady ? (
          <GlivelaControl
            key={resetCounter}
            standalone
            initialPage="routes"
            initialRoutesView={routesView}
            readOnly={snapshotBanner.kind === "loaded"}
          />
        ) : (
          <div className="gl-empty" style={{ margin: 24 }}>
            <h3>正在读取本地脱敏只读快照…</h3>
            <p>仅从本机回环 dev 服务读取，不访问线上环境。</p>
          </div>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<PreviewApp />);
