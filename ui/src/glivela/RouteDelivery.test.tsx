// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Inventory, Route } from "./control-types";
import { GlivelaControl } from "./Control";
import { RouteCanvas } from "./RouteCanvas";
import { RouteWorkspace } from "./RouteWorkspace";
import { SubscriptionAccess } from "./SubscriptionAccess";
import { SubscriptionOrderEditor } from "./SubscriptionOrder";
import {
  accountDisplayLabel,
  accountOptionLabel,
  diagnoseEmptySubscription,
  evaluateLiveRouteStage,
  evaluateTrackedRoutesInSubscription,
  findPublishedRouteItem,
  routeSubscriptionItemId,
  summarizeDeliveryStages,
  type RecentRouteDelivery,
  type SubscriptionOrderStatus,
  type SubscriptionOrderView,
} from "./route-delivery";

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

function buildDeliveryInventory(overrides?: Partial<Inventory>): Inventory {
  const base: Inventory = {
    state: "owned",
    accounts: [
      {
        account: {
          id: "acct-1",
          displayName: "研发账户",
          desiredRevision: "10",
          plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
        },
        entryIds: ["entry-a", "entry-b"],
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
      {
        account: {
          id: "acct-2",
          displayName: "研发账户",
          desiredRevision: "5",
          plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
        },
        entryIds: ["entry-a"],
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [
      { id: "ep-a", entryId: "entry-a", nodeId: "entry-a", name: "入口 A", retired: false },
      { id: "ep-b", entryId: "entry-b", nodeId: "entry-b", name: "入口 B", retired: false },
    ],
    nodes: [
      { id: "entry-a", name: "入口 A" },
      { id: "entry-b", name: "入口 B" },
      { id: "landing-a", name: "出口东京" },
      { id: "landing-b", name: "出口新加坡" },
      { id: "relay-1", name: "香港中转 1" },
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
        reportedAt: "",
        peers: ["landing-a", "landing-b"],
      },
      {
        id: "entry-b",
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.2",
        reportedAt: "",
        peers: ["landing-a", "landing-b"],
      },
      {
        id: "landing-a",
        certificateId: makeCert("1"),
        role: "landing",
        revision: "4",
        appliedRevision: "4",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "203.0.113.10",
        egressIp: "203.0.113.10",
        reportedAt: "",
        peers: [],
      },
      {
        id: "landing-b",
        certificateId: makeCert("2"),
        role: "landing",
        revision: "4",
        appliedRevision: "4",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "203.0.113.11",
        egressIp: "203.0.113.11",
        reportedAt: "",
        peers: [],
      },
      {
        id: "relay-1",
        certificateId: makeCert("3"),
        role: "landing",
        revision: "4",
        appliedRevision: "4",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.41",
        egressIp: "198.51.100.41",
        reportedAt: "",
        peers: [],
      },
    ],
    relayPools: [
      {
        id: "pool-hk",
        name: "香港池",
        revision: "2",
        strategy: { expected: 1, maxRttMs: 500, tolerance: 0.1 },
        members: [
          {
            nodeId: "relay-1",
            certificateId: makeCert("3"),
            ingressIpv4: "198.51.100.41",
            egressIpv4: "198.51.100.41",
            drained: false,
            nodeSuspended: false,
            runtimeReady: true,
          },
        ],
        routeIds: [],
      },
    ],
    routes: [
      {
        id: "route-existing-1",
        accountId: "acct-1",
        entryId: "entry-a",
        egressId: "landing-a",
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      {
        id: "route-existing-2",
        accountId: "acct-2",
        entryId: "entry-a",
        egressId: "landing-a",
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
    ],
  };
  return { ...base, ...overrides };
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement {
  const button = [...root.querySelectorAll("button")].find((btn) => btn.textContent?.includes(text));
  if (!button) throw new Error(`Button not found: ${text}`);
  return button;
}

function changeSelect(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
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

async function flushMicrotasks(rounds = 4) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("route-delivery contract helpers", () => {
  it("matches exact route/<grantID> contract, disambiguates same-name accounts, separates syncing vs blocked pooled routes, and never treats staleDueToDraft cache as published", () => {
    const inv = buildDeliveryInventory();
    expect(routeSubscriptionItemId("grant-99")).toBe("route/grant-99");
    expect(
      findPublishedRouteItem(
        [
          { id: "native/vless/entry-a", name: "入口 A", kind: "native", protocol: "vless" },
          { id: "route/grant-99", name: "入口 A → 出口东京", kind: "route", protocol: "vless" },
        ],
        "grant-99",
      )?.name,
    ).toBe("入口 A → 出口东京");
    expect(accountDisplayLabel(inv.accounts, "acct-1")).toBe("研发账户（acct-1）");
    expect(accountDisplayLabel(inv.accounts, "acct-2")).toBe("研发账户（acct-2）");

    // Newly saved reconciling pooled route with 0 admitted candidates reports waiting, not live block
    const syncingPooled: Route = {
      id: "rt-pool-syncing",
      accountId: "acct-1",
      entryId: "entry-a",
      egressId: "landing-a",
      relayPoolId: "pool-hk",
      activeRelays: 0,
      port: 24001,
      enabled: true,
      hideNative: false,
      state: "reconciling",
    };
    const syncingStage = evaluateLiveRouteStage(inv, syncingPooled, Date.now());
    expect(syncingStage.kind).toBe("waiting");

    // Ready verified pooled route with genuinely empty pool reports blocked
    const emptyPoolInv = buildDeliveryInventory({
      relayPools: [{ ...inv.relayPools![0], members: [] }],
    });
    const blockedPooled: Route = { ...syncingPooled, state: "verified" };
    const blockedStage = evaluateLiveRouteStage(emptyPoolInv, blockedPooled, Date.now());
    expect(blockedStage.kind).toBe("blocked");
    const batch = summarizeDeliveryStages([blockedStage, syncingStage]);
    expect(batch?.label).toContain("1 条阻断或受限");
    expect(batch?.label).toContain("1 条待核验");
    expect(batch?.detail).toContain("不会回退直连");
    expect(batch?.detail).toContain("查看账户订阅清单");
    expect(batch?.detail).not.toMatch(/不会进入订阅|不会提前进入订阅/);
    expect(summarizeDeliveryStages([syncingStage, syncingStage])?.detail).toContain("查看账户订阅清单");

    const pool = inv.relayPools![0];
    const offlinePoolInv = buildDeliveryInventory({
      relayPools: [{ ...pool, members: pool.members.map((member) => ({ ...member, runtimeReady: false })) }],
    });
    expect(evaluateLiveRouteStage(offlinePoolInv, { ...blockedPooled, state: "unverified" }, Date.now()).kind).toBe("blocked");

    // Stale draft MUST NOT report published even when cached view previously matched route/<id>
    const staleChecks = evaluateTrackedRoutesInSubscription({
      inventory: inv,
      accountId: "acct-1",
      trackedRoutes: [
        { routeId: "route-existing-1", accountId: "acct-1", entryId: "entry-a", egressId: "landing-a" },
      ],
      orderStatus: {
        accountId: "acct-1",
        phase: "loaded",
        staleDueToDraft: true,
        view: {
          revision: "10",
          inventory: "route/route-existing-1",
          available: true,
          items: [{ id: "route/route-existing-1", name: "入口 A → 出口东京", kind: "route", protocol: "vless" }],
        },
      },
      now: Date.now(),
    });
    expect(staleChecks[0]?.status).toBe("stale-draft");
    expect(staleChecks[0]?.summary).toContain("不能确认当前仍可发布");
  });
});

describe("SubscriptionOrderEditor AbortController ownership & draft protection", () => {
  it("passes a non-aborted signal on auto-load, preserves sort drafts on refreshToken updates, and supports explicit reload without revision bump", async () => {
    const signals: AbortSignal[] = [];
    let callCount = 0;
    const views: SubscriptionOrderView[] = [
      {
        revision: "10",
        inventory: "inv-1",
        available: true,
        items: [
          { id: "native/vless/entry-a", name: "入口 A 直连", kind: "native", protocol: "vless" },
          { id: "route/route-existing-1", name: "入口 A → 出口东京", kind: "route", protocol: "vless" },
        ],
      },
      {
        revision: "10",
        inventory: "inv-2",
        available: true,
        items: [
          { id: "native/vless/entry-a", name: "入口 A 直连", kind: "native", protocol: "vless" },
          { id: "route/route-existing-1", name: "入口 A → 出口东京", kind: "route", protocol: "vless" },
          { id: "route/route-new-1", name: "入口 B → 出口新加坡", kind: "route", protocol: "vless" },
        ],
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const sig = init?.signal;
        if (sig) signals.push(sig);
        expect(sig?.aborted).toBe(false);
        const current = views[Math.min(callCount, views.length - 1)];
        callCount += 1;
        return jsonRes(current);
      }),
    );

    const statuses: SubscriptionOrderStatus[] = [];
    const onDirtyChange = vi.fn();
    const save = vi.fn(async () => true);

    const container = mount(
      <SubscriptionOrderEditor
        accountId="acct-1"
        active
        disabled={false}
        refreshToken="10|0|1"
        save={save}
        onDirtyChange={onDirtyChange}
        onStatusChange={(st) => statuses.push(st)}
      />,
    );
    await flushMicrotasks();

    expect(callCount).toBe(1);
    expect(signals[0]?.aborted).toBe(false);
    expect(statuses.at(-1)?.phase).toBe("loaded");
    expect(statuses.at(-1)?.view?.items).toHaveLength(2);

    // Edit sort order -> dirty draft
    const moveDown = container.querySelector<HTMLButtonElement>('button[aria-label="下移 入口 A 直连"]');
    expect(moveDown).not.toBeNull();
    await act(async () => {
      moveDown?.click();
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // Update refreshToken while sort draft is dirty -> preserves draft, marks staleDueToDraft, does NOT refetch
    await act(async () => {
      activeRoot?.render(
        <SubscriptionOrderEditor
          accountId="acct-1"
          active
          disabled={false}
          refreshToken="11|1|2"
          save={save}
          onDirtyChange={onDirtyChange}
          onStatusChange={(st) => statuses.push(st)}
        />,
      );
    });
    await flushMicrotasks();
    expect(callCount).toBe(1);
    expect(statuses.at(-1)?.staleDueToDraft).toBe(true);

    // Explicit reload via onStatusChange.reload() works even without changing refreshToken again
    await act(async () => {
      statuses.at(-1)?.reload?.();
    });
    await flushMicrotasks();
    expect(callCount).toBe(2);
    expect(signals[1]?.aborted).toBe(false);
    expect(statuses.at(-1)?.phase).toBe("loaded");
    expect(statuses.at(-1)?.staleDueToDraft).toBe(false);
    expect(statuses.at(-1)?.view?.items.map((i) => i.id)).toContain("route/route-new-1");
  });
});

describe("RouteWorkspace exact ID focus, stale selection clear, and detail hierarchy", () => {
  it("selects exact routeId+accountId across same-name routes, clears conflicting filters, shows stage at top with folded route ID, and clears old selection when a new target is missing", async () => {
    const inv = buildDeliveryInventory();
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const latency = { values: new Map(), now: Date.now(), busy: false, error: "", refresh: vi.fn(async () => {}) };
    const onRefreshInventory = vi.fn();

    const container = mount(
      <RouteWorkspace
        inventory={inv}
        names={names}
        disabled={false}
        save={vi.fn(async () => true)}
        latency={latency}
        loadSpeeds={vi.fn(async () => ({ revision: "1", channels: [], tests: [] }))}
        active={false}
        focusRouteRequest={{ seq: 1, routeId: "route-existing-2", accountId: "acct-2", label: "入口 A → 出口东京" }}
        onRefreshInventory={onRefreshInventory}
      />,
    );
    await flushMicrotasks();

    const aside = container.querySelector<HTMLElement>('aside[aria-label="线路详情"]');
    expect(aside?.dataset.routeId).toBe("route-existing-2");
    expect(aside?.textContent).toContain("研发账户（acct-2）");

    // Stage card appears BEFORE .gl-route-definitions, and 线路 ID is inside collapsed <details>
    const stageCard = aside?.querySelector(".gl-delivery-stage-card");
    const defs = aside?.querySelector(".gl-route-definitions");
    expect(stageCard).not.toBeNull();
    expect(defs).not.toBeNull();
    expect(Boolean(stageCard && defs && stageCard.compareDocumentPosition(defs) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(defs?.textContent).not.toContain("线路 ID");
    const verificationDetails = aside?.querySelector("details.gl-route-verification");
    expect(verificationDetails?.textContent).toContain("route-existing-2");

    // Apply conflicting search + filter, then request a NOT-YET-PRESENT route -> clears old inspector so missing bar is unobstructed
    const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="搜索线路"]');
    await act(async () => {
      if (searchInput) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(searchInput, "绝对不匹配的筛选词");
        searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await act(async () => {
      activeRoot?.render(
        <RouteWorkspace
          inventory={inv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={latency}
          loadSpeeds={vi.fn(async () => ({ revision: "1", channels: [], tests: [] }))}
          active={false}
          focusRouteRequest={{ seq: 2, routeId: "route-fresh-pending", accountId: "acct-1", label: "入口 B → 出口新加坡" }}
          onRefreshInventory={onRefreshInventory}
        />,
      );
    });
    await flushMicrotasks();

    expect(container.querySelector('aside[aria-label="线路详情"]')).toBeNull();
    expect(container.querySelector(".gl-delivery-missing-bar")?.textContent).toContain("入口 B → 出口新加坡");

    // Once inventory receives the missing route after refresh, conflicting search clears and exact route opens
    const updatedInv = buildDeliveryInventory({
      routes: [
        ...inv.routes,
        {
          id: "route-fresh-pending",
          accountId: "acct-1",
          entryId: "entry-b",
          egressId: "landing-b",
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "reconciling",
        },
      ],
    });
    await act(async () => {
      activeRoot?.render(
        <RouteWorkspace
          inventory={updatedInv}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latency={latency}
          loadSpeeds={vi.fn(async () => ({ revision: "1", channels: [], tests: [] }))}
          active={false}
          focusRouteRequest={{ seq: 2, routeId: "route-fresh-pending", accountId: "acct-1", label: "入口 B → 出口新加坡" }}
          onRefreshInventory={onRefreshInventory}
        />,
      );
    });
    await flushMicrotasks();

    const nextAside = container.querySelector<HTMLElement>('aside[aria-label="线路详情"]');
    expect(nextAside?.dataset.routeId).toBe("route-fresh-pending");
    expect(container.querySelector(".gl-delivery-missing-bar")).toBeNull();
  });
});

describe("RouteCanvas partial-save lock & delivery handoff boundary", () => {
  it("locks Sheet dismiss during partial save, hides leave-canvas jump buttons in partial, records only confirmed saved items, and unlocks on done", async () => {
    const inv = buildDeliveryInventory({ accounts: [buildDeliveryInventory().accounts[0]] });
    const names = new Map(inv.nodes.map((n) => [n.id, n.name]));
    const lockStates: boolean[] = [];
    const deliveries: Omit<RecentRouteDelivery, "seq">[] = [];
    const onClose = vi.fn();
    let attempt = 0;

    const executeBatch: Parameters<typeof RouteCanvas>[0]["executeBatch"] = async (runner) => {
      await runner({
        executeOp: async <T,>(op: string, body: unknown): Promise<T> => {
          if (op === "routes") {
            attempt += 1;
            const payload = body as Record<string, unknown>;
            if (attempt === 2) throw new Error("第 2 条模拟失败");
            const nextRev = (BigInt(inv.accounts[0].account.desiredRevision) + 1n).toString();
            inv.accounts[0].account.desiredRevision = nextRev;
            inv.routes.push({
              id: String(payload.id),
              accountId: String(payload.accountId),
              entryId: String(payload.entryId),
              egressId: String(payload.egressId),
              port: 24000,
              enabled: true,
              hideNative: false,
              state: "reconciling",
            });
            return { accountId: String(payload.accountId), desiredRevision: nextRev } as T;
          }
          throw new Error(`unexpected ${op}`);
        },
        reloadInventory: async () => structuredClone(inv),
      });
    };

    const container = mount(
      <RouteCanvas
        inventory={inv}
        names={names}
        now={Date.now()}
        busy={false}
        onLockChange={(locked) => lockStates.push(locked)}
        executeBatch={executeBatch}
        onRefreshInventory={async () => structuredClone(inv)}
        onDeliveryRecorded={(d) => deliveries.push(d)}
        onViewSavedRoute={vi.fn()}
        onViewAccountSubscription={vi.fn()}
        onClose={onClose}
      />,
    );

    // Start canvas, add 2 entries + landing, confirm save -> row 1 succeeds, row 2 fails (partial)
    await act(async () => findButtonByText(container, "批量转发 · 双跳或三跳").click());
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="加入入口组 入口 A"]')?.click();
      container.querySelector<HTMLButtonElement>('button[aria-label="加入入口组 入口 B"]')?.click();
    });
    await act(async () => findButtonByText(container, "固定出口").click());
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="选为出口 出口东京"]')?.click();
    });
    await act(async () => findButtonByText(container, "确认保存").click());
    await flushMicrotasks();

    // Partial save locks Sheet dismiss (Esc/X/backdrop), hides Sheet-closing jumps, records only the 1 confirmed route
    expect(lockStates.at(-1)).toBe(true);
    expect(container.textContent).not.toContain("查看账户订阅清单");
    expect(container.textContent).not.toContain("查看线路");
    expect(deliveries.at(-1)?.partial).toBe(true);
    expect(deliveries.at(-1)?.routes).toHaveLength(1);
    expect(findButtonByText(container, "关闭（保留已保存项，放弃待保存草稿）")).toBeDefined();

    // Retry pending -> completes to done -> unlocks Sheet and exposes done-phase jumps
    await act(async () => findButtonByText(container, "仅重试待保存项").click());
    await flushMicrotasks();

    expect(lockStates.at(-1)).toBe(false);
    expect(deliveries.at(-1)?.partial).toBe(false);
    expect(deliveries.at(-1)?.routes).toHaveLength(2);
    expect(findButtonByText(container, "查看账户订阅清单")).toBeDefined();
  });
});

describe("GlivelaControl end-to-end delivery, refresh failure safety, exact cross-page context, and in-flight token guards", () => {
  it("writes only once when post-write refresh fails (classic form), preserves draft on 409, and recovers cleanly via read-only refresh", async () => {
    const server = buildDeliveryInventory({ accounts: [buildDeliveryInventory().accounts[0]] });
    let routeWrites = 0;
    let businessReads = 0;
    let failNextBusiness = false;
    let failRoute409 = false;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") {
          businessReads += 1;
          if (failNextBusiness) {
            failNextBusiness = false;
            return new Response("temporary outage", { status: 503 });
          }
          return jsonRes(structuredClone(server));
        }
        if (op === "routes") {
          routeWrites += 1;
          if (failRoute409) {
            failRoute409 = false;
            return new Response("conflict", { status: 409 });
          }
          const nextRev = (BigInt(server.accounts[0].account.desiredRevision) + 1n).toString();
          server.accounts[0].account.desiredRevision = nextRev;
          server.routes.push({
            id: String(body.id),
            accountId: String(body.accountId),
            entryId: String(body.entryId),
            egressId: String(body.egressId),
            port: 24000,
            enabled: true,
            hideNative: false,
            state: "reconciling",
          });
          failNextBusiness = true;
          return jsonRes({ accountId: String(body.accountId), desiredRevision: nextRev });
        }
        if (op === "subscription-order") return jsonRes({ revision: "1", inventory: "", available: false, items: [] });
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

    const container = mount(<GlivelaControl standalone initialPage="routes" initialRoutesView="list" />);
    await flushMicrotasks();

    // Open 新增线路 -> switch to classic form -> attempt 409 rejected write first (draft must stay open)
    await act(async () => findButtonByText(container, "新增线路").click());
    await act(async () => findButtonByText(document.body, "单条转发 · 指定出口").click());
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const accountSelect = dialog!.querySelector<HTMLSelectElement>('select[aria-label="账户"]')!;
    const entrySelect = dialog!.querySelector<HTMLSelectElement>('select[aria-label="入口"]')!;
    await act(async () => {
      changeSelect(accountSelect, "acct-1");
      changeSelect(entrySelect, "entry-b");
    });
    const egressSelect = dialog!.querySelector<HTMLSelectElement>('select[aria-label="已授权落地"]')!;
    await act(async () => {
      changeSelect(egressSelect, "landing-b");
    });

    const submitBtn = dialog!.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    expect(submitBtn.textContent).toContain("新增线路");

    failRoute409 = true;
    await act(async () => submitBtn.click());
    await flushMicrotasks();
    expect(routeWrites).toBe(1);
    expect(document.body.querySelector('[role="dialog"] form')).not.toBeNull(); // rejected write kept draft open

    // Submit again: write succeeds, post-write business refresh fails -> dialog closes, writes ONCE, shows read-only 刷新状态
    await act(async () => submitBtn.click());
    await flushMicrotasks();
    expect(routeWrites).toBe(2);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain("已保存，列表未更新。");
    expect(container.querySelector(".gl-delivery-banner")).not.toBeNull();
    expect(container.querySelector(".gl-delivery-missing-bar")).not.toBeNull();

    // Click read-only 刷新状态 -> fetches business only, zero extra route writes, opens exact newly saved route
    const readsBefore = businessReads;
    const refreshBtn = container.querySelector<HTMLButtonElement>(".gl-refresh-warning button");
    await act(async () => refreshBtn?.click());
    await flushMicrotasks();

    expect(routeWrites).toBe(2);
    expect(businessReads).toBe(readsBefore + 1);
    expect(container.querySelector(".gl-delivery-missing-bar")).toBeNull();
    const newRouteId = server.routes.at(-1)!.id;
    expect(container.querySelector<HTMLElement>('aside[aria-label="线路详情"]')?.dataset.routeId).toBe(newRouteId);
    // The inspector can point elsewhere while the banner still tracks the newly saved route.
    await act(async () => container.querySelector<HTMLElement>('tr[data-route-id="route-existing-1"]')!.click());
    expect(container.querySelector<HTMLElement>('aside[aria-label="线路详情"]')?.dataset.routeId).toBe("route-existing-1");
    await act(async () => findButtonByText(container.querySelector(".gl-delivery-banner")!, "查看账户订阅清单").click());
    expect(container.querySelector("[data-tracked-route-id]")?.getAttribute("data-tracked-route-id")).toBe(newRouteId);
  });

  it("tracks exact routeIds across RouteWorkspace -> AccountWorkspace, focuses subscription section with 0 auto token calls, recovers via in-section reload without revision bump, and drops late tokens on tab switch or write", async () => {
    const server = buildDeliveryInventory();
    server.landingGroups = [{
      id: "group-a", name: "合成落地组", revision: "1", availableMemberIds: ["landing-b"],
      members: [
        { nodeId: "landing-a", certificateId: makeCert("1") },
        { nodeId: "landing-b", certificateId: makeCert("2") },
      ],
    }];
    server.routes.find((route) => route.id === "route-existing-1")!.landingGroup = {
      revision: "1", active: true, applied: true, primaryGroupId: "group-a", primaryReadyIds: ["landing-b"], ipv4ReadyIds: [],
    };
    server.routes.push({
      id: "route-pool-empty",
      accountId: "acct-1",
      entryId: "entry-b",
      egressId: "landing-b",
      relayPoolId: "pool-hk",
      activeRelayIds: [],
      port: 24000,
      enabled: true,
      hideNative: false,
      state: "unverified",
    });

    let subOrderCalls = 0;
    let subTokenCalls = 0;
    let includeNewInOrder = false;
    let businessReads = 0;
    let resolveDeferredToken: ((res: Response) => void) | null = null;
    let deferNextToken = false;

    const scrollSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollSpy,
    });
    const clipboardSpy = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardSpy },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") {
          businessReads += 1;
          return jsonRes(structuredClone(server));
        }
        if (op === "subscription-order") {
          subOrderCalls += 1;
          const items = [
            { id: "native/vless/entry-a", name: "入口 A 直连", kind: "native", protocol: "vless" },
            { id: "route/route-existing-1", name: "入口 A → 出口东京", kind: "route", protocol: "vless" },
            ...(includeNewInOrder
              ? [{ id: "route/route-pool-empty", name: "入口 B → 出口新加坡", kind: "route", protocol: "vless" }]
              : []),
          ];
          return jsonRes({
            revision: server.accounts[0].account.desiredRevision,
            inventory: items.map((i) => i.id).join(","),
            available: true,
            items,
          });
        }
        if (op === "account-subscription") {
          subTokenCalls += 1;
          if (deferNextToken) {
            deferNextToken = false;
            return new Promise<Response>((resolve) => {
              resolveDeferredToken = resolve;
            });
          }
          return jsonRes({
            subscriptionUrl: `https://sub.example.invalid/sub/synthetic-demo-${String(body.accountId)}`,
          });
        }
        if (op === "routes") {
          const nextRev = (BigInt(server.accounts[0].account.desiredRevision) + 1n).toString();
          server.accounts[0].account.desiredRevision = nextRev;
          return jsonRes({ accountId: "acct-1", desiredRevision: nextRev });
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

    const container = mount(<GlivelaControl standalone initialPage="routes" initialRoutesView="list" />);
    await flushMicrotasks();

    // Select route-pool-empty in RouteWorkspace and click 查看账户订阅清单
    const blockedRow = container.querySelector<HTMLElement>('tr[data-route-id="route-pool-empty"]');
    await act(async () => blockedRow!.click());
    const inspector = container.querySelector('aside[aria-label="线路详情"]')!;
    expect(inspector.textContent).toContain("不会回退直连");
    expect(subOrderCalls).toBe(0);
    expect(subTokenCalls).toBe(0);
    await act(async () => findButtonByText(inspector, "查看账户订阅清单").click());
    await flushMicrotasks();

    // Landed on AccountWorkspace, focused subscription heading, scrolled into view, ZERO automatic credential calls
    expect(subTokenCalls).toBe(0);
    expect(scrollSpy).toHaveBeenCalled();
    expect(document.activeElement?.textContent).toContain("订阅访问");
    const trackedItem = container.querySelector<HTMLElement>('[data-tracked-route-id="route-pool-empty"]');
    expect(trackedItem?.dataset.publishStatus).toBe("not-listed");
    expect(trackedItem?.textContent).toContain("本次读取的账户订阅清单未列出");
    expect(container.textContent).toContain("请在下方逐条核对本次线路");

    // Only the subscription list changes. Forwarding remains blocked by the empty pool.
    includeNewInOrder = true;
    const subOrderBeforeReload = subOrderCalls;
    await act(async () => findButtonByText(container, "重新读取订阅清单").click());
    await flushMicrotasks();
    expect(subOrderCalls).toBe(subOrderBeforeReload + 1);
    expect(
      container.querySelector<HTMLElement>('[data-tracked-route-id="route-pool-empty"]')?.dataset.publishStatus,
    ).toBe("published");
    expect(trackedItem?.textContent).toContain("已列入订阅");
    expect(trackedItem?.textContent).toContain("转发状态");
    expect(trackedItem?.textContent).toContain("线路转发已阻断，不会回退直连");
    const subscriptionSection = container.querySelector('[aria-label="订阅访问"]')!;
    expect(subscriptionSection.textContent).not.toMatch(/试连|导入验证连通性/);
    expect(subTokenCalls).toBe(0);

    // Manual click 查看订阅链接 -> 1 account-subscription call, 0 redundant business refresh, shows client next step on copy
    const businessBeforeToken = businessReads;
    await act(async () => findButtonByText(container, "查看订阅链接").click());
    await flushMicrotasks();
    expect(subTokenCalls).toBe(1);
    expect(businessReads).toBe(businessBeforeToken);
    expect(subscriptionSection.textContent).toContain("请在客户端刷新订阅");
    expect(subscriptionSection.textContent).not.toContain("试连");
    await act(async () => findButtonByText(container, "复制链接").click());
    await flushMicrotasks();
    expect(clipboardSpy).toHaveBeenCalledWith("https://sub.example.invalid/sub/synthetic-demo-acct-1");
    expect(container.textContent).toContain("已复制");

    // In-flight account-subscription + tab switch: refresh button must NOT stay permanently disabled, late token discarded
    deferNextToken = true;
    await act(async () => findButtonByText(container, "查看订阅链接").click());
    expect(subTokenCalls).toBe(2);
    await act(async () => {
      const navBtn = [...container.querySelectorAll("nav button")].find((b) => b.textContent?.trim() === "线路") as HTMLButtonElement;
      navBtn?.click();
    });
    await flushMicrotasks();

    const headerRefreshBtn = container.querySelector<HTMLButtonElement>('.gl-page-header button[aria-label="刷新状态"]')!;
    expect(headerRefreshBtn).not.toBeNull();
    expect(headerRefreshBtn.disabled).toBe(false);

    // Late token response resolves after navigating away -> must NOT leak onto page or re-disable refresh
    await act(async () => {
      resolveDeferredToken?.(jsonRes({ subscriptionUrl: "https://sub.example.invalid/sub/stale-leaked" }));
    });
    await flushMicrotasks();
    expect(headerRefreshBtn.disabled).toBe(false);
    expect(container.textContent).not.toContain("stale-leaked");

    // Ordinary sidebar entry landed on 线路概览 -> switch to 线路列表 and open route-existing-1 -> tracks exact route-existing-1
    await act(async () => findButtonByText(container, "线路列表").click());
    await flushMicrotasks();
    const existingRow = container.querySelector<HTMLElement>('tr[data-route-id="route-existing-1"]');
    await act(async () => existingRow?.click());
    await act(async () => findButtonByText(container.querySelector('aside[aria-label="线路详情"]')!, "查看账户订阅清单").click());
    await flushMicrotasks();
    expect(container.querySelector('[data-tracked-route-id="route-existing-1"]')?.textContent)
      .toContain("主用落地暂无可用路径，备用可用");
    expect(container.querySelector('[aria-label="订阅访问"]')?.textContent).toContain("选择目标节点并试连");
    expect(container.querySelector('[data-tracked-route-id="route-pool-empty"]')).toBeNull();

    // In-flight account-subscription invalidated by a mutating write (account-reset) -> late token must NOT restore
    vi.stubGlobal("confirm", vi.fn(() => true));
    deferNextToken = true;
    await act(async () => findButtonByText(container, "查看订阅链接").click());
    expect(subTokenCalls).toBe(3);
    await act(async () => findButtonByText(container, "重置当前周期用量").click());
    await flushMicrotasks();
    await act(async () => {
      resolveDeferredToken?.(jsonRes({ subscriptionUrl: "https://sub.example.invalid/sub/stale-after-write" }));
    });
    await flushMicrotasks();
    expect(container.textContent).not.toContain("stale-after-write");
  });
});

describe("SubscriptionAccess client-first selector and Shadowrocket two-button copy", () => {
  it("keeps issued URL intact by default and maps Shadowrocket node subscription and native config copy actions strictly with distinct feedback", async () => {
    const clipboardSpy = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardSpy },
    });
    const issued = "https://sub.example.invalid/sub/synthetic-token-1";
    const container = mount(<SubscriptionAccess token={issued} />);

    expect(container.querySelector(".gl-delivery-client-next")?.textContent).toContain("选择目标节点并试连");

    // Default auto mode preserves original URL and negotiation
    await act(async () => findButtonByText(container, "复制链接").click());
    await flushMicrotasks();
    expect(clipboardSpy).toHaveBeenLastCalledWith(issued);
    expect(container.querySelector('[role="status"]')?.textContent).toContain("订阅链接");

    // Switch to Shadowrocket full config -> exposes two distinct copy buttons for nodes vs native config
    const presetSelect = container.querySelector<HTMLSelectElement>('select[aria-label="客户端与导入方式"]')!;
    expect(presetSelect).not.toBeNull();
    await act(async () => {
      changeSelect(presetSelect, "shadowrocket-aethersailor");
    });

    const nodesInput = container.querySelector<HTMLInputElement>('input[aria-label="配套节点订阅"]')!;
    const configInput = container.querySelector<HTMLInputElement>('input[aria-label="原生配置链接"]')!;
    expect(nodesInput.value).toBe(`${issued}?format=shadowrocket&profile=nodes`);
    expect(configInput.value).toBe(`${issued}?format=shadowrocket&profile=aethersailor`);

    await act(async () => findButtonByText(container, "复制节点订阅链接").click());
    await flushMicrotasks();
    expect(clipboardSpy).toHaveBeenLastCalledWith(`${issued}?format=shadowrocket&profile=nodes`);
    expect(container.querySelector('[role="status"]')?.textContent).toContain("节点订阅链接");

    await act(async () => findButtonByText(container, "复制原生配置链接").click());
    await flushMicrotasks();
    expect(clipboardSpy).toHaveBeenLastCalledWith(`${issued}?format=shadowrocket&profile=aethersailor`);
    expect(container.querySelector('[role="status"]')?.textContent).toContain("原生配置链接");

    // Compatibility details (ML-KEM / rules) are folded AFTER the two copy steps for mobile first-use
    const compatDetails = container.querySelector<HTMLDetailsElement>("details.gl-context-details");
    expect(compatDetails).not.toBeNull();
    expect(compatDetails?.open).toBe(false);
    expect(Boolean(configInput && compatDetails && configInput.compareDocumentPosition(compatDetails) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    // Same-name same-revision accounts stay distinct via accountOptionLabel
    const sameRev = buildDeliveryInventory({
      accounts: buildDeliveryInventory().accounts.map((item) => ({
        ...item,
        account: { ...item.account, desiredRevision: "10" },
      })),
    });
    expect(accountOptionLabel(sameRev.accounts, sameRev.accounts[0])).toBe("研发账户（acct-1）");
    expect(accountOptionLabel(sameRev.accounts, sameRev.accounts[1])).toBe("研发账户（acct-2）");
  });
});

describe("first-use sync, empty-subscription diagnosis, no-account gate, and disconnect troubleshooting", () => {
  it("diagnoses factual empty-subscription causes and reports indeterminable honestly without guessing", () => {
    const now = Date.parse("2026-11-30T10:00:00Z");
    const base = buildDeliveryInventory();
    const names = new Map(base.nodes.map((n) => [n.id, n.name]));

    // 1. Disabled + expired + quota exhausted
    const constrainedAcct = {
      ...base.accounts[0],
      account: {
        ...base.accounts[0].account,
        plan: {
          totalBytes: "1073741824",
          expiryTime: String(now - 60_000),
          resetDays: 0,
          enabled: false,
        },
      },
      usage: [{ entryId: "entry-a", observed: "2147483648", baseline: "0" }],
    };
    const diag1 = diagnoseEmptySubscription({ inventory: base, account: constrainedAcct, now, names });
    expect(diag1.determined).toBe(true);
    expect(diag1.items.map((i) => i.cause).join(" ")).toContain("停用");
    expect(diag1.items.map((i) => i.cause).join(" ")).toContain("到期时间");
    expect(diag1.items.map((i) => i.cause).join(" ")).toContain("上限");

    // 2. An unverified route with HideNative is a hint, since publication does not require runtime verification.
    const hiddenInv = buildDeliveryInventory({
      accounts: [{ ...base.accounts[1], entryIds: ["entry-a"] }],
      routes: [
        {
          id: "rt-hide-pending",
          accountId: "acct-2",
          entryId: "entry-a",
          egressId: "landing-a",
          port: 24000,
          enabled: true,
          hideNative: true,
          state: "reconciling",
        },
      ],
    });
    const diag2 = diagnoseEmptySubscription({ inventory: hiddenInv, account: hiddenInv.accounts[0], now, names });
    expect(diag2.determined).toBe(false);
    expect(diag2.items.some((item) => item.cause.includes("隐藏单跳 VLESS"))).toBe(true);

    // 3. Partial entry not-ready -> cannot explain why entire subscription is empty; determined stays false with non-conclusive hint
    const partialEntryInv = buildDeliveryInventory({
      runtimes: base.runtimes.map((rt) => (rt.id === "entry-b" ? { ...rt, runtimeReady: false } : rt)),
    });
    const diagPartial = diagnoseEmptySubscription({ inventory: partialEntryInv, account: partialEntryInv.accounts[0], now, names });
    expect(diagPartial.determined).toBe(false);
    expect(diagPartial.items[0]?.cause).toContain("无法直接判断");
    expect(diagPartial.items.some((i) => i.cause.includes("入口状态待查") && i.cause.includes("不足以说明整个订阅为何为空"))).toBe(true);

    const noReceipts = buildDeliveryInventory({
      runtimes: base.runtimes.map((rt) => ({ ...rt, runtimeReady: false })),
    });
    const diagNoReceipts = diagnoseEmptySubscription({ inventory: noReceipts, account: base.accounts[0], now, names });
    expect(diagNoReceipts.determined).toBe(false);
    expect(diagNoReceipts.items.some((item) => item.cause.includes("未就绪"))).toBe(true);

    // 4. All known fields healthy -> honestly reports indeterminable instead of guessing
    const diagUnknown = diagnoseEmptySubscription({ inventory: base, account: base.accounts[0], now, names });
    expect(diagUnknown.determined).toBe(false);
    expect(diagUnknown.items[0]?.cause).toContain("无法直接判断");
  });

  it("syncs both business routes and subscription-order in one click and preserves dirty manual sort drafts on header refresh", async () => {
    const server = buildDeliveryInventory({
      accounts: [buildDeliveryInventory().accounts[0]],
      routes: [
        {
          id: "route-waiting-sync",
          accountId: "acct-1",
          entryId: "entry-a",
          egressId: "landing-a",
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "reconciling",
        },
      ],
    });
    let businessReads = 0;
    let subOrderCalls = 0;
    let verifiedOnServer = false;
    let synced = false;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") {
          businessReads += 1;
          const snap = structuredClone(server);
          if (verifiedOnServer) {
            snap.routes[0].state = "verified";
            snap.accounts[0].account.desiredRevision = "11";
            synced = true;
          }
          return jsonRes(snap);
        }
        if (op === "subscription-order") {
          subOrderCalls += 1;
          const items = synced
            ? [
                { id: "native/vless/entry-a", name: "入口 A 直连", kind: "native", protocol: "vless" },
                { id: "route/route-waiting-sync", name: "入口 A → 出口东京", kind: "route", protocol: "vless" },
              ]
            : [];
          return jsonRes({
            revision: server.accounts[0].account.desiredRevision,
            inventory: items.map((i) => i.id).join(","),
            available: items.length > 0,
            items,
          });
        }
        if (op === "route-latencies") return jsonRes({ latencies: [] });
        if (op === "link-speeds") {
          if (typeof body.afterRevision === "string" && body.afterRevision.length > 0) return waitForAbort(init?.signal);
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const container = mount(<GlivelaControl standalone initialPage="accounts" />);
    await flushMicrotasks();

    // Empty subscription triggers sync button; one click refreshes BOTH business and subscription-order
    verifiedOnServer = true;
    const bizBefore = businessReads;
    const orderBefore = subOrderCalls;
    await act(async () => findButtonByText(container, "同步线路状态并重新读取订阅清单").click());
    await flushMicrotasks();
    expect(businessReads).toBe(bizBefore + 1);
    expect(subOrderCalls).toBe(orderBefore + 1);
    expect(container.textContent).toContain("本账户订阅当前有 2 个可发布节点");

    // Edit manual sort order -> dirty draft -> clicking top-right 刷新状态 refreshes business WITHOUT overwriting sort draft
    const moveDown = container.querySelector<HTMLButtonElement>('button[aria-label="下移 入口 A 直连"]')!;
    await act(async () => moveDown.click());
    const bizBeforeHeader = businessReads;
    const orderBeforeHeader = subOrderCalls;
    const headerRefresh = container.querySelector<HTMLButtonElement>('.gl-page-header button[aria-label="刷新状态"]')!;
    await act(async () => headerRefresh.click());
    await flushMicrotasks();
    expect(businessReads).toBe(bizBeforeHeader + 1);
    expect(subOrderCalls).toBe(orderBeforeHeader);
    expect(container.textContent).toContain("已保留排序草稿");
    expect(container.textContent).not.toContain("账户配置或线路已更新");
    expect(container.textContent).not.toContain("配置已变化");
  });

  it("guides zero-account Routes header to account creation, guards dirty classic form switches, and links Diagnostics directly to RouteWorkspace probes and scoped impact hints", async () => {
    const emptyAcctServer = buildDeliveryInventory({ accounts: [], routes: [], relayPools: [] });
    let activeServer: Inventory = emptyAcctServer;
    let forceProbeCalls = 0;
    let ipv4ProbeFailed = true;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") return jsonRes(structuredClone(activeServer));
        if (op === "route-latencies") {
          if (body.force === true) forceProbeCalls += 1;
          return jsonRes({
            latencies: [
              {
                entryId: "entry-a",
                landingId: "landing-a",
                port: 24000,
                state: "unreachable",
                samples: 0,
                checkedAt: new Date().toISOString(),
              },
              {
                entryId: "entry-b",
                landingId: "landing-a",
                port: 24000,
                state: "ready",
                samples: 3,
                latencyMs: 16,
                checkedAt: new Date().toISOString(),
              },
              {
                entryId: "entry-b",
                landingId: "landing-b",
                port: 24001,
                state: ipv4ProbeFailed ? "unreachable" : "ready",
                samples: ipv4ProbeFailed ? 0 : 3,
                latencyMs: ipv4ProbeFailed ? undefined : 32,
                checkedAt: new Date().toISOString(),
              },
            ],
          });
        }
        if (op === "link-speeds") {
          if (typeof body.afterRevision === "string" && body.afterRevision.length > 0) return waitForAbort(init?.signal);
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const unmountCurrent = () => {
      if (activeRoot) {
        act(() => activeRoot?.unmount());
        activeRoot = null;
      }
      document.body.replaceChildren();
    };

    // 1. Zero accounts -> Routes primary header action directs straight to account creation instead of dead-end canvas
    const container1 = mount(<GlivelaControl standalone initialPage="routes" />);
    await flushMicrotasks(6);
    const headerAction = container1.querySelector<HTMLButtonElement>(".gl-page-actions button")!;
    expect(headerAction.textContent).toContain("先新增账户");
    await act(async () => headerAction.click());
    await flushMicrotasks(6);
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("新增账户");
    unmountCurrent();

    // 2. Classic form dirty draft guard
    activeServer = buildDeliveryInventory({ accounts: [buildDeliveryInventory().accounts[0]], routes: [buildDeliveryInventory().routes[0]] });
    const container2 = mount(<GlivelaControl key="diag" standalone initialPage="routes" />);
    await flushMicrotasks(6);
    await act(async () => findButtonByText(container2.querySelector(".gl-page-actions")!, "新增线路").click());
    await act(async () => findButtonByText(document.body, "单条转发 · 指定出口").click());
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    await act(async () => {
      changeSelect(dialog.querySelector<HTMLSelectElement>('select[aria-label="入口"]')!, "entry-a");
    });
    await flushMicrotasks();
    await act(async () => findButtonByText(dialog, "返回引导式画布").click());
    expect(dialog.textContent).toContain("返回画布将放弃当前经典表单草稿");
    await act(async () => findButtonByText(dialog, "放弃草稿并返回画布").click());
    expect(dialog.textContent).toContain("批量转发 · 双跳或三跳");
    unmountCurrent();

    // 3. Diagnostics can open all attention routes, including those beyond the preview.
    const unreachable = activeServer.routes[0];
    activeServer = {
      ...activeServer,
      routes: [
        unreachable,
        { ...unreachable, id: "diag-split", entryId: "entry-b", ipv4EgressId: "landing-b", ipv4Port: 24001 },
        { ...unreachable, id: "diag-manually-disabled", enabled: false },
        { ...unreachable, id: "diag-waiting", state: "unverified" },
        {
          ...unreachable,
          id: "diag-verified-landing-group",
          egressId: "group-a",
          landingGroup: { revision: "2", active: true, applied: true, primaryGroupId: "group-a", primaryReadyIds: ["landing-a"], ipv4ReadyIds: [] },
        },
        ...Array.from({ length: 7 }, (_, index) => ({ ...unreachable, id: `diag-unreachable-${index}` })),
      ],
    };
    const container3 = mount(<GlivelaControl key="diag-page" standalone initialPage="diagnostics" />);
    await flushMicrotasks(8);
    const triage = () => container3.querySelector<HTMLElement>('section[aria-label="断线排查与线路定位"]')!;
    expect(triage().textContent).toContain("TCP 探活连续不可达");
    await act(async () => findButtonByText(triage(), "查看全部需关注的启用线路（10 条）").click());
    await flushMicrotasks(6);
    expect(container3.querySelector('tr[data-route-id="diag-unreachable-6"]')).not.toBeNull();
    expect(container3.querySelector('tr[data-route-id="diag-waiting"] .gl-status[data-tone="warning"]')?.textContent).toContain("待核验");
    expect(container3.querySelector('tr[data-route-id="diag-manually-disabled"]')).toBeNull();
    expect(container3.querySelector('tr[data-route-id="diag-verified-landing-group"]')).toBeNull();
    const filters = container3.querySelector('[aria-label="按线路状态筛选"]')!;
    expect(findButtonByText(filters, "需关注的启用线路（10）").getAttribute("aria-pressed")).toBe("true");
    const splitRows = [...container3.querySelectorAll('tr[data-route-id="diag-split"]')];
    expect(splitRows[0]?.textContent).not.toContain("TCP 探活连续不可达");
    expect(splitRows[1]?.textContent).toContain("TCP 探活连续不可达");

    await act(async () => findButtonByText(container3.querySelector("nav")!, "诊断").click());
    const splitDiagnostic = [...triage().querySelectorAll("li")]
      .find((item) => item.textContent?.includes("出口新加坡（IPv4 分流）"))!;
    await act(async () => findButtonByText(splitDiagnostic, "定位线路详情").click());
    await flushMicrotasks(6);
    expect(container3.querySelector('tr[data-route-id="diag-split"][data-selected="true"]')?.textContent).toContain("IPv4 分流");
    const splitInspector = container3.querySelector<HTMLElement>('aside[aria-label="线路详情"]')!;
    expect(splitInspector.dataset.routeId).toBe("diag-split");
    ipv4ProbeFailed = false;
    await act(async () => findButtonByText(splitInspector, "触发全量 TCP 探活").click());
    await flushMicrotasks(6);
    expect(container3.querySelector('tr[data-route-id="diag-split"]')).toBeNull();
    expect(container3.querySelector('aside[aria-label="线路详情"]')).toBe(splitInspector);
    await act(async () => splitInspector.querySelector<HTMLButtonElement>('[aria-label="关闭线路详情"]')!.click());
    expect(document.activeElement).toBe(container3.querySelector('[aria-label="搜索线路"]'));

    await act(async () => findButtonByText(container3.querySelector("nav")!, "诊断").click());
    await act(async () => findButtonByText(triage(), "定位线路详情").click());
    await flushMicrotasks(6);

    const inspector = container3.querySelector<HTMLElement>('aside[aria-label="线路详情"]')!;
    expect(inspector?.dataset.routeId).toBe("route-existing-1");
    expect(inspector.textContent).toContain("排查线索");
    expect(inspector.textContent).toContain("最近 3 次 TCP 探活均不可达");
    expect(inspector.textContent).toContain("仅影响账户「研发账户」订阅中入口「入口 A」");
    expect(inspector.textContent).toContain("仅停用账户「研发账户」的这条转发线路");

    // Top diagnostic card locates probe section without forcing a global probe; explicit global TCP probe lives once in TCP section
    const beforeForce = forceProbeCalls;
    await act(async () => findButtonByText(inspector, "查看探活记录").click());
    await flushMicrotasks();
    expect(forceProbeCalls).toBe(beforeForce);

    await act(async () => findButtonByText(inspector, "触发全量 TCP 探活").click());
    await flushMicrotasks(6);
    expect(forceProbeCalls).toBe(beforeForce + 1);

    const splitRoute = activeServer.routes.find((route) => route.id === "diag-split")!;
    activeServer = {
      ...activeServer,
      routes: [unreachable, { ...splitRoute, state: "temporarily-suspended" }],
      availability: {
        revision: "1",
        nodes: { "landing-b": { reason: "maintenance", changedAt: new Date().toISOString() } },
      },
    };
    await act(async () => findButtonByText(container3.querySelector("nav")!, "诊断").click());
    await act(async () => container3.querySelector<HTMLButtonElement>('.gl-page-header button[aria-label="刷新状态"]')!.click());
    await flushMicrotasks(6);
    const pausedSplit = [...triage().querySelectorAll("li")]
      .find((item) => item.textContent?.includes("出口新加坡（IPv4 分流）"))!;
    expect(pausedSplit.textContent).toContain("相关节点临时暂停");
    await act(async () => findButtonByText(pausedSplit, "定位线路详情").click());
    await flushMicrotasks(6);
    expect(container3.querySelector('tr[data-route-id="diag-split"][data-selected="true"]')?.textContent).toContain("IPv4 分流");
  });
});
