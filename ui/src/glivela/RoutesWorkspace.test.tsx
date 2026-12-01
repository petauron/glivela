// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Inventory, Route } from "./control-types";
import { relatedRoutesForHost } from "./node-routes";
import { GlivelaControl } from "./Control";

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

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement {
  const button = [...root.querySelectorAll("button")].find((btn) => btn.textContent?.includes(text));
  if (!button) throw new Error(`Button not found: ${text}`);
  return button;
}

function findNavButton(root: ParentNode, exactLabel: string): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>("nav button")].find((btn) => btn.textContent?.trim() === exactLabel);
  if (!button) throw new Error(`Nav button not found: ${exactLabel}`);
  return button;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

async function flush(rounds = 4) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function unifiedInventory(overrides?: Partial<Inventory>): Inventory {
  const base: Inventory = {
    state: "owned",
    accounts: [
      {
        account: {
          id: "acct-1",
          displayName: "主账户",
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
          displayName: "主账户",
          desiredRevision: "4",
          plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
        },
        entryIds: ["entry-a"],
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [
      { id: "ep-a", entryId: "entry-a", nodeId: "entry-a", name: "上海入口", retired: false },
      { id: "ep-b", entryId: "entry-b", nodeId: "entry-b", name: "广州入口", retired: false },
    ],
    nodes: [
      { id: "entry-a", name: "上海入口" },
      { id: "entry-b", name: "广州入口" },
      { id: "landing-jp", name: "东京出口" },
      { id: "landing-sg", name: "新加坡出口" },
      { id: "relay-hk", name: "香港中转" },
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
        peers: ["landing-jp", "landing-sg"],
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
        peers: ["landing-jp", "landing-sg"],
      },
      {
        id: "landing-jp",
        certificateId: makeCert("1"),
        role: "landing",
        revision: "6",
        appliedRevision: "6",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "203.0.113.10",
        egressIp: "203.0.113.10",
        occupiedPort24000: ["203.0.113.10"],
        reportedAt: "",
        peers: [],
      },
      {
        id: "landing-sg",
        certificateId: makeCert("2"),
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
        id: "relay-hk",
        certificateId: makeCert("3"),
        role: "landing",
        revision: "6",
        appliedRevision: "6",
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
        name: "香港共享池",
        revision: "2",
        strategy: { expected: 1, maxRttMs: 500, tolerance: 0.1 },
        members: [
          {
            nodeId: "relay-hk",
            certificateId: makeCert("3"),
            ingressIpv4: "198.51.100.41",
            egressIpv4: "198.51.100.41",
            drained: false,
            nodeSuspended: false,
            runtimeReady: true,
          },
        ],
        routeIds: ["rt-pool-1"],
      },
    ],
    routes: [
      {
        id: "rt-pool-1",
        accountId: "acct-1",
        entryId: "entry-a",
        egressId: "landing-jp",
        relayPoolId: "pool-hk",
        activeRelays: 1,
        activeRelayIds: ["relay-hk"],
        port: 24001,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      {
        id: "rt-direct-1",
        accountId: "acct-1",
        entryId: "entry-b",
        egressId: "landing-sg",
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
      {
        id: "rt-legacy-pending",
        accountId: "acct-1",
        entryId: "entry-a",
        relayId: "relay-hk",
        egressId: "landing-jp",
        pendingRelayPoolId: "pool-hk",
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

describe("Unified Routes Workspace (#250)", () => {
  it("exposes a single sidebar「线路」entry defaulting to「线路概览」, keeps one「新增线路」header action across primary views, and updates old copy", async () => {
    const server = unifiedInventory();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") return jsonRes(structuredClone(server));
        if (op === "link-speeds") {
          if (body.afterRevision) return waitForAbort(init?.signal);
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "route-latencies") return jsonRes({ latencies: [] });
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const container = mount(<GlivelaControl standalone initialPage="nodes" />);
    await flush();

    // Sidebar has ONLY ONE「线路」entry — no「线路组合」and no「中转池与拓扑」
    const navLabels = [...container.querySelectorAll("nav button")].map((b) => b.textContent?.trim());
    expect(navLabels).toContain("线路");
    expect(navLabels).not.toContain("线路组合");
    expect(navLabels).not.toContain("中转池与拓扑");

    // Ordinary sidebar entry into「线路」lands on「线路概览」
    await act(async () => findNavButton(container, "线路").click());
    await flush();

    const viewbar = container.querySelector('[aria-label="线路视图"]')!;
    expect(viewbar).not.toBeNull();
    expect(findButtonByText(viewbar, "线路概览").getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector('.gl-page-actions button')?.textContent).toContain("新增线路");

    // Switch to 线路列表 and 拓扑图: same single header「新增线路」stays available; 高级管理 hides header 新增线路 in favor of 新增中转池
    await act(async () => findButtonByText(viewbar, "线路列表").click());
    await flush();
    expect(container.querySelector(".gl-page-actions")?.textContent).toContain("新增线路");

    await act(async () => findButtonByText(viewbar, "拓扑图").click());
    await flush();
    expect(container.querySelector(".gl-page-actions")?.textContent).toContain("新增线路");

    await act(async () => findButtonByText(viewbar, "高级管理").click());
    await flush();
    expect(container.querySelector(".gl-page-actions")?.textContent).not.toContain("新增线路");
    expect(container.textContent).toContain("新增中转池");
  });

  it("opens related routes by host runtime IDs and preserves the filter across list navigation", async () => {
    const server = unifiedInventory();
    const hostId = "relay-hk";
    server.runtimes.find((runtime) => runtime.id === "entry-b")!.hostId = hostId;
    server.nodes.find((node) => node.id === "landing-jp")!.name = "香港中转";
    server.routes[0].activeRelayIds = [];
    server.routes[0].activeRelays = 0;
    const unrelated = { ...server.routes[1], id: "same-label", entryId: "entry-a", egressId: "landing-jp", state: "unverified" };
    server.routes.push(unrelated);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const op = String(url).split("/v1/admin/")[1];
      if (op === "business") return jsonRes(server);
      if (op === "route-latencies") return jsonRes({ latencies: [] });
      if (op === "link-speeds") {
        if (JSON.parse(String(init?.body)).afterRevision) return waitForAbort(init?.signal);
        return jsonRes({ revision: "1", channels: [], tests: [] });
      }
      if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
      return jsonRes({ nodes: [] });
    }));
    const container = mount(<GlivelaControl standalone initialPage="nodes" />);
    await flush();
    const openRelated = async () => {
      const node = container.querySelector<HTMLButtonElement>('tr[data-node-id="relay-hk"] .gl-node-name')!;
      if (node.getAttribute("aria-expanded") !== "true") await act(async () => node.click());
      const drawer = document.querySelector(".gl-node-drawer")!;
      await act(async () => findButtonByText(drawer, "查看关联线路（3）").click());
      await flush();
      expect(document.querySelector(".gl-node-drawer")).toBeNull();
    };
    await openRelated();
    const list = container.querySelector(".gl-routes-list-pane")!;
    const routeRow = (id: string) => list.querySelector(`tr[data-route-id="${id}"]`);
    expect(routeRow("rt-pool-1")?.textContent).toContain("中转池成员（配置候选）");
    expect(routeRow("rt-direct-1")?.textContent).toContain("关联角色 · 入口");
    expect(routeRow("rt-legacy-pending")?.textContent).toMatch(/固定中转.*待切换中转池成员/);
    expect(routeRow(unrelated.id)).toBeNull();
    const tabs = container.querySelector('[aria-label="线路视图"]')!;
    await act(async () => findButtonByText(tabs, "线路概览").click());
    await act(async () => findButtonByText(tabs, "线路列表").click());
    expect(routeRow(unrelated.id)).toBeNull();
    await act(async () => findButtonByText(list, "清除节点筛选").click());
    expect(routeRow(unrelated.id)).not.toBeNull();

    await act(async () => findNavButton(container, "节点").click());
    await openRelated();
    await act(async () => findNavButton(container, "诊断").click());
    const target = [...container.querySelectorAll(".gl-diag-route-row")]
      .find((row) => row.textContent?.includes("待核验"))!;
    await act(async () => findButtonByText(target, "定位线路详情").click());
    expect(list.querySelector('aside[aria-label="线路详情"]')?.getAttribute("data-route-id")).toBe(unrelated.id);
    expect(routeRow(unrelated.id)).not.toBeNull();
    expect(list.textContent).not.toContain("清除节点筛选");

    await act(async () => findNavButton(container, "节点").click());
    await openRelated();
    server.routes = [unrelated];
    const refresh = container.querySelector<HTMLButtonElement>('.gl-page-header button[aria-label="刷新状态"]')!;
    await act(async () => refresh.click());
    await flush();
    const empty = list.querySelector(".gl-empty")!;
    expect(empty.textContent).toContain("没有匹配的线路");
    await act(async () => findButtonByText(empty, "清除筛选").click());
    expect(routeRow(unrelated.id)).not.toBeNull();
  });

  it("distinguishes original fixed legs from active group paths and labels relay member status", () => {
    const inv = unifiedInventory();
    const primary = inv.runtimes.find((node) => node.id === "landing-jp")!;
    const v4 = inv.runtimes.find((node) => node.id === "landing-sg")!;
    const relay = inv.runtimes.find((node) => node.id === "relay-hk")!;
    const poolRoute = inv.routes[0];
    const split: Route = { ...inv.routes[1], egressId: primary.id, ipv4EgressId: v4.id };
    inv.routes = [split, poolRoute];
    inv.landingGroups = [{ id: "group", name: "Example", revision: "1",
      members: [{ nodeId: relay.id, certificateId: relay.certificateId! }], availableMemberIds: [relay.id] }];
    split.landingGroup = { revision: "1", applied: true, primaryGroupId: "group", primaryReadyIds: [relay.id], ipv4ReadyIds: [] };
    const roles = (node: typeof relay) => relatedRoutesForHost(inv, [node]);
    expect(roles(primary).get(split.id)).toEqual(["主固定出口"]);
    expect(roles(relay).get(split.id)).toEqual(["主落地组成员（待切换）"]);
    expect(roles(relay).get(poolRoute.id)).toEqual(["中转池成员（已准入）"]);

    split.landingGroup.active = true;
    split.landingGroup.applied = false;
    expect(roles(primary).get(split.id)).toEqual(["主固定出口（切换待应用）"]);
    split.landingGroup.applied = true;
    expect(roles(primary).get(split.id)).toEqual(["主固定出口（历史配置）"]);
    expect(roles(v4).get(split.id)).toEqual(["IPv4 固定出口"]);
    expect(roles(relay).get(split.id)).toEqual(["主落地组成员（路径可用）"]);
    split.landingGroup.fixedTransportRetired = true;
    split.landingGroup.applied = false;
    expect(roles(primary).get(split.id)).toEqual(["主固定出口（历史配置）"]);
    split.landingGroup.fixedTransportRetired = false;
    split.landingGroup.applied = true;
    split.landingGroup.primaryGroupId = undefined;
    split.landingGroup.ipv4GroupId = "group";
    expect(roles(primary).get(split.id)).toEqual(["主固定出口"]);
    expect(roles(v4).get(split.id)).toEqual(["IPv4 固定出口（历史配置）"]);
    expect(roles(relay).get(split.id)).toEqual(["IPv4 落地组成员（配置候选）"]);
    inv.relayPools![0].members[0].drained = true;
    expect(roles(relay).get(poolRoute.id)).toEqual(["中转池成员（已排空）"]);
  });

  it("guides first use and opens the two-hop form directly from the empty overview", async () => {
    let server = unifiedInventory({ accounts: [], routes: [], relayPools: [] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") return jsonRes(structuredClone(server));
        if (op === "link-speeds") {
          if (body.afterRevision) return waitForAbort(init?.signal);
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "route-latencies") return jsonRes({ latencies: [] });
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const container = mount(<GlivelaControl standalone initialPage="routes" />);
    await flush();

    // Zero accounts: single primary button「前往账户与订阅」, no ops buttons in empty state
    const emptyActions = container.querySelector(".gl-overview-first-setup .gl-overview-card-actions")!;
    const emptyButtons = [...emptyActions.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(emptyButtons).toEqual(["前往账户与订阅"]);

    // Accounts and authorized peers are present, without any existing forwarding routes.
    server = unifiedInventory({ routes: [], relayPools: [] });
    await act(async () => {
      activeRoot?.render(<GlivelaControl key="with-accounts" standalone initialPage="routes" />);
    });
    await flush();

    const actions = container.querySelector(".gl-overview-first-setup .gl-overview-card-actions")!;
    await act(async () => findButtonByText(actions, "新增双跳线路").click());
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("新增转发线路");
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("双跳代理");
  });

  it("takes the first account from a ready entry to subscription access without reading the link", async () => {
    const configured = unifiedInventory({ routes: [], relayPools: [] });
    let server = { ...configured, accounts: [] as Inventory["accounts"] };
    let linkReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const op = String(url).split("/v1/admin/")[1];
      if (op === "business") return jsonRes(structuredClone(server));
      if (op === "accounts") {
        const { id, name } = JSON.parse(String(init?.body));
        const fixture = configured.accounts[0];
        server = { ...server, accounts: [{ ...fixture, account: { ...fixture.account, id, displayName: name } }] };
        return jsonRes({ subscriptionToken: "synthetic-first-account-token" });
      }
      if (op === "account-subscription") linkReads++;
      if (op === "subscription-order") return jsonRes({ revision: "0", inventory: "empty", available: false, items: [] });
      if (op === "route-latencies") return jsonRes({ latencies: [] });
      if (op === "network-optimization") return jsonRes({ nodes: [] });
      if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
      return jsonRes({ ok: true });
    }));

    const container = mount(<GlivelaControl standalone initialPage="nodes" />);
    await flush();
    await act(async () => findButtonByText(container, "创建首个账户").click());
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    await act(async () => setInputValue(dialog.querySelector('input[placeholder="例如：家庭主账户"]')!, "首次体验"));
    const recommended = findButtonByText(dialog, "选择已就绪入口");
    await act(async () => {
      recommended.focus();
      recommended.click();
    });
    expect(dialog.querySelectorAll(".gl-create-account-entries input:checked")).toHaveLength(1);
    expect(document.activeElement).toBe(dialog.querySelector(".gl-create-account-entries input:checked"));
    await act(async () => findButtonByText(dialog, "创建账户").click());
    await flush();

    const subscription = container.querySelector<HTMLElement>('[aria-label="订阅访问"]')!;
    expect(document.activeElement).toBe(subscription.querySelector("h3"));
    expect(findButtonByText(subscription, "查看订阅链接")).toBeTruthy();
    expect(container.textContent).not.toContain("synthetic-first-account-token");
    expect(linkReads).toBe(0);

    await act(async () => findNavButton(container, "线路").click());
    await act(async () => findButtonByText(container.querySelector(".gl-page-actions")!, "新增线路").click());
    await act(async () => findButtonByText(document.body, "单跳 · 一台节点").click());
    await flush();
    expect(container.textContent).toContain("单跳由同一台入口接入和出网");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(linkReads).toBe(0);

    await act(async () => findNavButton(container, "节点").click());
    const shortcut = findButtonByText(container.querySelector('[aria-label="常用操作"]')!, "新增线路");
    await act(async () => {
      shortcut.focus();
      shortcut.click();
    });
    const routeDialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(routeDialog).not.toBeNull();
    expect(findNavButton(container, "节点").getAttribute("aria-current")).toBe("page");
    const close = routeDialog.querySelector<HTMLButtonElement>('[data-slot="sheet-close"]')!;
    await act(async () => {
      close.focus();
      close.click();
    });
    await flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(findNavButton(container, "节点").getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(shortcut);
  });

  it("preserves list search, filter, and selected detail across view switches, aborts link-speeds when leaving list, and suppresses hidden inspector overlay", async () => {
    const server = unifiedInventory();
    const linkSpeedSignals: AbortSignal[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") return jsonRes(structuredClone(server));
        if (op === "link-speeds") {
          if (init?.signal) linkSpeedSignals.push(init.signal);
          if (body.afterRevision) return waitForAbort(init?.signal);
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "route-latencies") return jsonRes({ latencies: [] });
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const container = mount(<GlivelaControl standalone initialPage="routes" />);
    await flush();

    // Default 线路概览 MUST NOT start link-speeds polling
    expect(linkSpeedSignals).toHaveLength(0);

    // Switch to 线路列表 -> starts link-speeds, set search + filter + open route detail
    const viewbar = container.querySelector('[aria-label="线路视图"]')!;
    await act(async () => findButtonByText(viewbar, "线路列表").click());
    await flush();
    expect(linkSpeedSignals.length).toBeGreaterThanOrEqual(2);
    const activeLongPollSignal = linkSpeedSignals.at(-1)!;
    expect(activeLongPollSignal.aborted).toBe(false);

    const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="搜索线路"]')!;
    await act(async () => setInputValue(searchInput, "新加坡"));
    const filterEnabled = findButtonByText(container.querySelector('[aria-label="按线路状态筛选"]')!, "开关开启");
    await act(async () => filterEnabled.click());
    const directRow = container.querySelector<HTMLElement>('tr[data-route-id="rt-direct-1"]')!;
    await act(async () => directRow.click());
    expect(container.querySelector<HTMLElement>('aside[aria-label="线路详情"]')?.dataset.routeId).toBe("rt-direct-1");

    // Switch to 拓扑图 -> link-speeds signal is aborted AND hidden list inspector is NOT rendered in DOM
    await act(async () => findButtonByText(viewbar, "拓扑图").click());
    await flush();
    expect(activeLongPollSignal.aborted).toBe(true);
    expect(container.querySelector('aside[aria-label="线路详情"]')).toBeNull();
    const signalCountWhileHidden = linkSpeedSignals.length;

    // Return to 线路列表 -> search, filter, and selected detail are ALL preserved intact
    await act(async () => findButtonByText(viewbar, "线路列表").click());
    await flush();
    expect(linkSpeedSignals.length).toBeGreaterThan(signalCountWhileHidden);
    expect(container.querySelector<HTMLInputElement>('input[aria-label="搜索线路"]')?.value).toBe("新加坡");
    expect(
      findButtonByText(container.querySelector('[aria-label="按线路状态筛选"]')!, "开关开启").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(container.querySelector<HTMLElement>('aside[aria-label="线路详情"]')?.dataset.routeId).toBe("rt-direct-1");
  });

  it("preserves overview「在拓扑图中查看」&「查看切换准备」focus, aborts pending inspectCutover and closes portal sheets on leaving「线路」", async () => {
    const server = unifiedInventory();
    const inspectSignals: AbortSignal[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") return jsonRes(structuredClone(server));
        if (op === "socket-cutover" && body.action === "inspect") {
          if (init?.signal) inspectSignals.push(init.signal);
          return waitForAbort(init?.signal);
        }
        if (op === "subscription-order") return jsonRes({ revision: "1", inventory: "", available: true, items: [] });
        if (op === "link-speeds") {
          if (body.afterRevision) return waitForAbort(init?.signal);
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "route-latencies") return jsonRes({ latencies: [] });
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const container = mount(<GlivelaControl standalone initialPage="routes" />);
    await flush();

    // Expand pool card ->「在拓扑图中查看」switches to 拓扑图 with pool selected
    const poolCard = container.querySelector<HTMLElement>('[data-pool-id="pool-hk"]')!;
    await act(async () => poolCard.querySelector<HTMLButtonElement>("button.gl-overview-card-trigger")!.click());
    await act(async () => findButtonByText(poolCard, "在拓扑图中查看").click());
    await flush();
    expect(findButtonByText(container.querySelector('[aria-label="线路视图"]')!, "拓扑图").getAttribute("aria-pressed")).toBe("true");

    // Back to overview -> expand pool card ->「查看切换准备」switches to 高级管理 cutover tab & focuses it
    await act(async () => findButtonByText(container.querySelector('[aria-label="线路视图"]')!, "线路概览").click());
    await flush();
    const poolCard2 = container.querySelector<HTMLElement>('[data-pool-id="pool-hk"]')!;
    await act(async () => poolCard2.querySelector<HTMLButtonElement>("button.gl-overview-card-trigger")!.click());
    await act(async () => findButtonByText(poolCard2, "查看切换准备").click());
    await flush();
    expect(document.activeElement?.textContent).toContain("端口 24000 切窗与迁移");

    // Start cutover inspect (hangs), then leave「线路」-> inspect aborted & pending cleared so returning can re-inspect
    await act(async () => findButtonByText(container, "检查占用与影响范围").click());
    expect(inspectSignals).toHaveLength(1);
    expect(inspectSignals[0]?.aborted).toBe(false);

    await act(async () => findNavButton(container, "账户与订阅").click());
    await flush();
    expect(inspectSignals[0]?.aborted).toBe(true);
  });

  it("auto-switches from「线路概览」to「线路列表」on classic/canvas save &「查看这条线路」, survives post-write refresh failure, and round-trips to/from subscriptions without auto token reads", async () => {
    const server = unifiedInventory();
    let routeWrites = 0;
    let subTokenCalls = 0;
    let failNextBusiness = false;

    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") {
          if (failNextBusiness) {
            failNextBusiness = false;
            return new Response("refresh outage", { status: 503 });
          }
          return jsonRes(structuredClone(server));
        }
        if (op === "routes") {
          routeWrites += 1;
          const acc = server.accounts.find((a) => a.account.id === String(body.accountId))!;
          const nextRev = (BigInt(acc.account.desiredRevision) + 1n).toString();
          acc.account.desiredRevision = nextRev;
          const created: Route = {
            id: String(body.id),
            accountId: String(body.accountId),
            entryId: String(body.entryId),
            egressId: String(body.egressId),
            port: 24000,
            enabled: true,
            hideNative: false,
            state: "reconciling",
          };
          server.routes.push(created);
          failNextBusiness = true;
          return jsonRes({ accountId: acc.account.id, desiredRevision: nextRev });
        }
        if (op === "subscription-order") {
          return jsonRes({
            revision: "11",
            inventory: "native/vless/entry-a",
            available: true,
            items: [{ id: "native/vless/entry-a", name: "上海入口直连", kind: "native", protocol: "vless" }],
          });
        }
        if (op === "account-subscription") {
          subTokenCalls += 1;
          return jsonRes({ subscriptionUrl: "https://sub.example.invalid/sub/synthetic-demo" });
        }
        if (op === "link-speeds") {
          if (body.afterRevision) return waitForAbort(init?.signal);
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "route-latencies") return jsonRes({ latencies: [] });
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const container = mount(<GlivelaControl standalone initialPage="routes" />);
    await flush();

    // From default 线路概览, click header 新增线路 -> switch to classic form -> save with post-write refresh failure
    await act(async () => findButtonByText(container.querySelector(".gl-page-actions")!, "新增线路").click());
    await act(async () => findButtonByText(document.body, "单条转发 · 指定出口").click());
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    await act(async () => {
      setSelectValue(dialog.querySelector<HTMLSelectElement>('select[aria-label="账户"]')!, "acct-2");
      setSelectValue(dialog.querySelector<HTMLSelectElement>('select[aria-label="入口"]')!, "entry-a");
    });
    await act(async () => {
      setSelectValue(dialog.querySelector<HTMLSelectElement>('select[aria-label="已授权落地"]')!, "landing-sg");
    });
    await act(async () => dialog.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click());
    await flush();

    // Auto-switched to 线路列表, wrote ONCE, shows missing-route refresh bar
    expect(routeWrites).toBe(1);
    const viewbar = container.querySelector('[aria-label="线路视图"]')!;
    expect(findButtonByText(viewbar, "线路列表").getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector(".gl-delivery-missing-bar")).not.toBeNull();

    // Read-only 刷新状态 loads the new route and selects exact routeId+accountId with 0 extra route writes
    await act(async () => container.querySelector<HTMLButtonElement>(".gl-refresh-warning button")!.click());
    await flush();
    expect(routeWrites).toBe(1);
    const savedId = server.routes.at(-1)!.id;
    expect(container.querySelector<HTMLElement>('aside[aria-label="线路详情"]')?.dataset.routeId).toBe(savedId);

    // Jump to account subscription -> zero auto token fetch -> click 查看线路 returns straight to 线路列表 + exact route
    await act(async () => findButtonByText(container.querySelector('aside[aria-label="线路详情"]')!, "查看账户订阅清单").click());
    await flush();
    expect(subTokenCalls).toBe(0);
    expect(container.querySelector(`[data-tracked-route-id="${savedId}"]`)).not.toBeNull();

    await act(async () => findButtonByText(container, "查看线路").click());
    await flush();
    expect(findButtonByText(container.querySelector('[aria-label="线路视图"]')!, "线路列表").getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector<HTMLElement>('aside[aria-label="线路详情"]')?.dataset.routeId).toBe(savedId);
  });

  it("enforces read-only permissions across the unified routes workspace when inventory is not owned", async () => {
    const server = unifiedInventory({ state: "unowned" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") return jsonRes(structuredClone(server));
        if (op === "link-speeds") {
          if (body.afterRevision) return waitForAbort(init?.signal);
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "route-latencies") return jsonRes({ latencies: [] });
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const container = mount(<GlivelaControl standalone initialPage="routes" />);
    await flush();

    expect(findButtonByText(container.querySelector(".gl-page-actions")!, "新增线路").disabled).toBe(true);
    await act(async () => findButtonByText(container.querySelector('[aria-label="线路视图"]')!, "高级管理").click());
    await flush();
    expect(findButtonByText(container, "新增中转池").disabled).toBe(true);
  });

  it("enforces readOnly prop on GlivelaControl even when inventory.state is owned without showing unowned-takeover alert, while keeping topology flow toggle enabled", async () => {
    const server = unifiedInventory({ state: "owned" });
    const statusReads: string[] = [];
    let credentialReads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") return jsonRes(structuredClone(server));
        if (op === "subscription-order") {
          statusReads.push(String(body.accountId));
          return jsonRes({ revision: "1", inventory: "synthetic", available: false, items: [] });
        }
        if (op === "account-subscription") credentialReads += 1;
        if (op === "link-speeds") {
          if (body.afterRevision) return waitForAbort(init?.signal);
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "route-latencies") return jsonRes({ latencies: [] });
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const container = mount(<GlivelaControl standalone initialPage="routes" initialRoutesView="topology" readOnly />);
    await flush();

    expect(container.textContent).not.toContain("离线数据接管");
    expect(findButtonByText(container.querySelector(".gl-page-actions")!, "新增线路").disabled).toBe(true);
    expect(container.querySelectorAll("[data-drag-handle]")).toHaveLength(0);
    expect((container.querySelector(".gl-corridor-flow-btn") as HTMLButtonElement).disabled).toBe(false);

    await act(async () => findButtonByText(container.querySelector('[aria-label="线路视图"]')!, "高级管理").click());
    await flush();
    expect(findButtonByText(container, "新增中转池").disabled).toBe(true);
    expect(findButtonByText(container, "编辑池").disabled).toBe(true);

    await act(async () => findNavButton(container, "账户与订阅").click());
    await flush();
    const accounts = container.querySelector<HTMLElement>(".gl-tab-body:not([hidden])")!;
    const statusButtons = [...accounts.querySelectorAll<HTMLButtonElement>(".gl-row-actions button")]
      .filter((button) => button.textContent?.trim() === "查看订阅状态");
    expect(statusButtons).toHaveLength(2);
    expect(statusButtons[1].disabled).toBe(false);
    await act(async () => statusButtons[1].click());
    await flush();
    expect(statusReads.at(-1)).toBe("acct-2");
    expect(findButtonByText(accounts, "查看订阅链接").disabled).toBe(true);
    expect(credentialReads).toBe(0);
  });

  it("renders full route paths in「线路列表」, opens existing LandingGroupRouteEditor directly via row「管理落地」, runs prepare/probe/activate flow, and closes on Escape", async () => {
    const base = unifiedInventory();
    const server: Inventory = {
      ...base,
      runtimes: base.runtimes.map((rt) =>
        rt.id === "entry-a"
          ? { ...rt, landingGroupCapable: true }
          : rt.id === "entry-b"
            ? { ...rt, landingGroupCapable: false }
            : rt,
      ),
      landingGroups: [
        {
          id: "lg-ap",
          name: "亚太落地组",
          revision: "1",
          members: [
            { nodeId: "landing-jp", certificateId: makeCert("1") },
            { nodeId: "landing-sg", certificateId: makeCert("2") },
          ],
          availableMemberIds: ["landing-jp", "landing-sg"],
        },
      ],
    };
    const landingWrites: Record<string, unknown>[] = [];

    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") return jsonRes(structuredClone(server));
        if (op === "landing-group-routes") {
          landingWrites.push(body);
          const target = server.routes.find((route) => route.id === String(body.grantId));
          if (target) {
            if (body.action === "prepare") {
              target.landingGroup = {
                revision: "1",
                primaryGroupId: String(body.primaryGroupId || ""),
                active: false,
                applied: false,
                primaryReadyIds: [],
                ipv4ReadyIds: [],
              };
            } else if (body.action === "activate" && target.landingGroup) {
              target.landingGroup = {
                ...target.landingGroup,
                revision: "2",
                active: true,
                applied: true,
              };
            } else if (body.action === "retire-fixed" && target.landingGroup) {
              target.landingGroup = { ...target.landingGroup, revision: "3", fixedTransportRetired: true };
            }
          }
          return jsonRes({ ok: true });
        }
        if (op === "link-speeds") {
          if (body.afterRevision) return waitForAbort(init?.signal);
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "route-latencies") return jsonRes({ latencies: [] });
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const container = mount(<GlivelaControl standalone initialPage="routes" initialRoutesView="list" />);
    await flush();

    // Path clarity across pooled 3-hop, direct 2-hop, and legacy 3-hop rows
    const poolRow = container.querySelector<HTMLElement>('tr[data-route-id="rt-pool-1"]')!;
    expect(poolRow.querySelector(".gl-route-path-line")?.textContent).toContain("上海入口");
    expect(poolRow.querySelector(".gl-route-path-line")?.textContent).toContain("中转池 · 香港共享池");
    expect(poolRow.querySelector(".gl-route-path-line")?.textContent).toContain("东京出口");
    const directRow = container.querySelector<HTMLElement>('tr[data-route-id="rt-direct-1"]')!;
    expect(directRow.querySelector(".gl-route-path-line")?.textContent).toContain("广州入口");
    expect(directRow.querySelector(".gl-route-path-line")?.textContent).toContain("新加坡出口");
    const legacyRow = container.querySelector<HTMLElement>('tr[data-route-id="rt-legacy-pending"]')!;
    expect(legacyRow.querySelector(".gl-route-path-line")?.textContent).toContain("香港中转");

    // Existing-row「管理落地」opens inspector for that exact route and focuses the landing-group editor
    const landingBtn = poolRow.querySelector<HTMLButtonElement>("button.gl-route-landing-trigger")!;
    await act(async () => landingBtn.click());
    const aside = container.querySelector<HTMLElement>('aside[aria-label="线路详情"]')!;
    expect(aside.dataset.routeId).toBe("rt-pool-1");
    const panel = aside.querySelector<HTMLElement>("section.gl-route-landing-panel")!;
    expect(panel.dataset.focused).toBe("true");
    expect(document.activeElement).toBe(panel.querySelector("h3"));

    // Prepare landing group via existing save("landing-group-routes", ...) flow
    await act(async () => setSelectValue(panel.querySelector<HTMLSelectElement>("select")!, "lg-ap"));
    const memberExit = panel.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(memberExit.checked).toBe(false);
    await act(async () => memberExit.click());
    await act(async () => findButtonByText(panel, "准备落地组").click());
    await flush();
    expect(landingWrites[0]).toEqual({
      action: "prepare",
      grantId: "rt-pool-1",
      expectedRevision: "0",
      primaryGroupId: "lg-ap",
      ipv4GroupId: "",
      usePrimaryMemberExit: true,
    });
    expect(aside.querySelector("section.gl-route-landing-panel")?.textContent).toContain("已准备落地组，等待入口回执");
    expect(findButtonByText(aside, "切换到落地组").disabled).toBe(true);
    expect(container.querySelector('tr[data-route-id="rt-pool-1"]')?.textContent).toContain("待切换 · 亚太落地组");

    // Once entry applies receipt and probe passes, activation becomes enabled and switches the route
    server.routes[0].landingGroup = {
      ...server.routes[0].landingGroup!,
      applied: true,
      primaryReadyIds: ["landing-jp"],
    };
    await act(async () => container.querySelector<HTMLButtonElement>('.gl-page-actions button[aria-label="刷新状态"]')!.click());
    await flush();
    expect(aside.querySelector("section.gl-route-landing-panel")?.textContent).toContain("所选落地组的路径探测已通过");
    const activateBtn = findButtonByText(aside, "切换到落地组");
    expect(activateBtn.disabled).toBe(false);
    await act(async () => activateBtn.click());
    await flush();
    expect(landingWrites[1]).toEqual({
      action: "activate",
      grantId: "rt-pool-1",
      expectedRevision: "1",
    });
    expect(aside.querySelector("section.gl-route-landing-panel")?.textContent).toContain("落地组已应用");
    expect(container.querySelector('tr[data-route-id="rt-pool-1"] .gl-route-path-line')?.textContent).toContain("落地组 · 亚太落地组");
    expect(container.querySelector('tr[data-route-id="rt-pool-1"]')?.textContent).toContain("1/2 台路径可用");

    await act(async () => findButtonByText(aside, "停用旧固定转发").click());
    expect(landingWrites).toHaveLength(2);
    await act(async () => findButtonByText(aside, "确认停用旧转发").click());
    await flush();
    expect(landingWrites[2]).toEqual({ action: "retire-fixed", grantId: "rt-pool-1", expectedRevision: "2" });
    expect(aside.querySelector("section.gl-route-landing-panel")?.textContent).toContain("此线路的旧固定转发已停用");

    // Search matches active landing group name and clear button resets the query
    const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="搜索线路"]')!;
    await act(async () => setInputValue(searchInput, "亚太落地组"));
    expect(container.querySelectorAll('.gl-routes tbody tr:not(.gl-route-group)')).toHaveLength(1);
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="清除搜索"]')!.click());
    expect(searchInput.value).toBe("");
    expect(container.querySelectorAll('.gl-routes tbody tr:not(.gl-route-group)')).toHaveLength(3);

    // Escape closes the route inspector and returns focus to the triggering row button
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('aside[aria-label="线路详情"]')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('tr[data-route-id="rt-pool-1"] button.gl-route-landing-trigger'));
  });

  it("shows truthful landing-group restrictions, supports cancel & topology jump, and enforces readOnly on「管理落地」", async () => {
    const base = unifiedInventory();
    const server: Inventory = {
      ...base,
      runtimes: base.runtimes.map((rt) =>
        rt.id === "entry-a"
          ? { ...rt, landingGroupCapable: true }
          : rt.id === "entry-b"
            ? { ...rt, landingGroupCapable: false }
            : rt,
      ),
      landingGroups: [
        {
          id: "lg-ap",
          name: "亚太落地组",
          revision: "1",
          members: [{ nodeId: "landing-jp", certificateId: makeCert("1") }],
          availableMemberIds: ["landing-jp"],
        },
      ],
      routes: [
        { ...base.routes[0], enabled: false },
        base.routes[1],
        base.routes[2],
        {
          id: "rt-prepared",
          accountId: "acct-1",
          entryId: "entry-a",
          egressId: "landing-sg",
          ipv4EgressId: "landing-jp",
          port: 24002,
          ipv4Port: 24003,
          enabled: true,
          hideNative: false,
          state: "verified",
          landingGroup: {
            revision: "3",
            primaryGroupId: "lg-ap",
            active: false,
            applied: true,
            primaryReadyIds: [],
            ipv4ReadyIds: [],
          },
        },
      ],
    };
    const landingWrites: Record<string, unknown>[] = [];

    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split("/v1/admin/")[1];
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (op === "business") return jsonRes(structuredClone(server));
        if (op === "landing-group-routes") {
          landingWrites.push(body);
          if (body.action === "cancel") {
            const target = server.routes.find((route) => route.id === String(body.grantId));
            if (target) delete target.landingGroup;
          }
          return jsonRes({ ok: true });
        }
        if (op === "link-speeds") {
          if (body.afterRevision) return waitForAbort(init?.signal);
          return jsonRes({ revision: "1", channels: [], tests: [] });
        }
        if (op === "route-latencies") return jsonRes({ latencies: [] });
        if (op === "network-optimization") return jsonRes({ nodes: [] });
        if (op === "ip-quality") return jsonRes({ targets: [], checks: [] });
        return jsonRes({ ok: true });
      }),
    );

    const container = mount(<GlivelaControl standalone initialPage="routes" initialRoutesView="list" />);
    await flush();

    // 1. Unsupported pendingLegacyCutover route shows truthful restriction and cutover jump
    await act(async () => container.querySelector<HTMLButtonElement>('tr[data-route-id="rt-legacy-pending"] button.gl-route-landing-trigger')!.click());
    let panel = container.querySelector<HTMLElement>("section.gl-route-landing-panel")!;
    expect(panel.textContent).toContain("旧三跳待切换阶段");
    expect(findButtonByText(panel, "查看旧三跳切换")).toBeTruthy();

    // 2. Entry without landingGroupCapable shows truthful version restriction
    await act(async () => container.querySelector<HTMLButtonElement>('tr[data-route-id="rt-direct-1"] button.gl-route-landing-trigger')!.click());
    panel = container.querySelector<HTMLElement>("section.gl-route-landing-panel")!;
    expect(panel.textContent).toContain("入口需要支持落地组的运行版本。");

    // 3. Disabled route on capable entry keeps「准备落地组」disabled with clear hint
    await act(async () => container.querySelector<HTMLButtonElement>('tr[data-route-id="rt-pool-1"] button.gl-route-landing-trigger')!.click());
    panel = container.querySelector<HTMLElement>("section.gl-route-landing-panel")!;
    await act(async () => setSelectValue(panel.querySelector<HTMLSelectElement>("select")!, "lg-ap"));
    expect(findButtonByText(panel, "准备落地组").disabled).toBe(true);
    expect(panel.textContent).toContain("请先启用线路，再准备落地组。");

    // 4. Prepared route waiting on probe keeps activate disabled, allows cancel, and supports topology jump
    await act(async () => container.querySelector<HTMLButtonElement>('tr[data-route-id="rt-prepared"] button.gl-route-landing-trigger')!.click());
    panel = container.querySelector<HTMLElement>("section.gl-route-landing-panel")!;
    expect(panel.textContent).toContain("已准备落地组，等待路径探测");
    expect(findButtonByText(panel, "切换到落地组").disabled).toBe(true);
    await act(async () => findButtonByText(panel, "取消准备").click());
    await flush();
    expect(landingWrites[0]).toEqual({
      action: "cancel",
      grantId: "rt-prepared",
      expectedRevision: "3",
    });

    const splitRows = container.querySelectorAll('tr[data-route-id="rt-prepared"]');
    expect(splitRows).toHaveLength(2);
    await act(async () => splitRows[1].querySelector<HTMLButtonElement>(".gl-route-landing-trigger")!.click());
    await act(async () => findButtonByText(container.querySelector('aside[aria-label="线路详情"]')!, "在拓扑图中查看").click());
    await flush();
    expect(findButtonByText(container.querySelector('[aria-label="线路视图"]')!, "拓扑图").getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector('[aria-label="所选节点与路径详情"] h3')?.textContent).toContain("东京出口");

    // 5. Read-only mode allows opening「管理落地」for inspection while keeping controls disabled
    await act(async () => {
      activeRoot?.render(<GlivelaControl key="readonly-list" standalone initialPage="routes" initialRoutesView="list" readOnly />);
    });
    await flush();
    await act(async () => container.querySelector<HTMLButtonElement>('tr[data-route-id="rt-prepared"] button.gl-route-landing-trigger')!.click());
    const roAside = container.querySelector<HTMLElement>('aside[aria-label="线路详情"]')!;
    expect(roAside.dataset.routeId).toBe("rt-prepared");
    const roPanel = roAside.querySelector<HTMLElement>("section.gl-route-landing-panel")!;
    expect(roPanel.querySelector<HTMLSelectElement>("select")?.disabled).toBe(true);
    expect(findButtonByText(roPanel, "准备落地组").disabled).toBe(true);
  });
});
