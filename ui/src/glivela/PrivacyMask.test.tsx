// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IPQualityAssessment } from "../ip-quality-types";
import type { Inventory } from "./control-types";
import { hostNames } from "./control-format";
import { GlivelaControl } from "./Control";
import {
  PRIVACY_MASK_DOMAIN,
  PRIVACY_MASK_DOTS,
  PRIVACY_MASK_ID,
  PRIVACY_MASK_IPV4,
  PRIVACY_MASK_IPV6,
  PRIVACY_MASK_SECRET,
  PRIVACY_MASK_URL,
  PRIVACY_STORAGE_KEY,
  buildPrivacyIndex,
  createPrivacyMask,
  maskAddressPortValue,
  maskIpValue,
  maskUrlValue,
  readPrivacyMaskPreference,
  writePrivacyMaskPreference,
} from "./privacy-mask";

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
  window.localStorage.clear();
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

async function flush(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function findNavButton(root: ParentNode, exactLabel: string): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>("nav button")].find(
    (btn) => btn.textContent?.trim() === exactLabel,
  );
  if (!button) throw new Error(`Nav button not found: ${exactLabel}`);
  return button;
}

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes(text),
  );
  if (!button) throw new Error(`Button not found: ${text}`);
  return button;
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function makeAssessment(): IPQualityAssessment {
  return {
    version: "1",
    status: "complete",
    score: 92,
    min: 92,
    max: 92,
    grade: "excellent",
    ipType: "residential",
    typeCandidates: ["residential"],
    typeEvidence: [],
    contributions: [],
    missing: [],
    advice: "direct",
    reasons: [],
    requiredFailed: [],
    requiredUnknown: [],
    preferences: { requiredServices: [], targetRegion: "JP" },
  };
}

function buildSyntheticFixture(): {
  inventory: Inventory;
  agents: { id: string; name: string; siteId: string }[];
  sites: { id: string; name: string }[];
} {
  const sites = [
    { id: "site-hk", name: "香港" },
    { id: "site-sg", name: "新加坡" },
    { id: "site-jp", name: "日本" },
  ];
  const agents = [
    { id: "agent-a", name: "Alpha Entry", siteId: "site-hk" },
    { id: "agent-b", name: "Beta Relay", siteId: "site-sg" },
    { id: "agent-b2", name: "Delta Backup Relay", siteId: "site-sg" },
    { id: "agent-c", name: "Gamma Exit", siteId: "site-jp" },
  ];
  const inventory: Inventory = {
    state: "owned",
    accounts: [
      {
        account: {
          id: "acct-alpha",
          displayName: "Primary Family Account",
          desiredRevision: "10",
          plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
        },
        entryIds: ["entry-a"],
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
    endpoints: [
      { id: "ep-a", entryId: "entry-a", nodeId: "entry-a", name: "Alpha Entry", retired: false },
    ],
    nodes: [
      { id: "entry-a", name: "Alpha Entry", centerAgentId: "agent-a" },
      { id: "relay-b", name: "Beta Relay", centerAgentId: "agent-b" },
      { id: "relay-b2", name: "Delta Backup Relay", centerAgentId: "agent-b2" },
      { id: "landing-c", name: "Gamma Exit", centerAgentId: "agent-c" },
    ],
    runtimes: [
      {
        id: "entry-a",
        role: "entry",
        revision: "5",
        appliedRevision: "5",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.10",
        reportedAt: "2026-11-30T10:00:00Z",
        peers: ["landing-c"],
      },
      {
        id: "relay-b",
        certificateId: makeCert("1"),
        role: "landing",
        revision: "4",
        appliedRevision: "4",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.21",
        egressIp: "198.51.100.21",
        reportedAt: "2026-11-30T10:00:00Z",
        peers: [],
      },
      {
        id: "relay-b2",
        certificateId: makeCert("2"),
        role: "landing",
        revision: "4",
        appliedRevision: "4",
        runtimeReady: true,
        relayPoolCapable: true,
        publicIpv4: "198.51.100.22",
        egressIp: "198.51.100.22",
        reportedAt: "2026-11-30T10:00:00Z",
        peers: [],
      },
      {
        id: "landing-c",
        certificateId: makeCert("3"),
        role: "landing",
        revision: "6",
        appliedRevision: "6",
        runtimeReady: true,
        publicIpv4: "203.0.113.20",
        publicIpv6: "2001:db8::20",
        egressIp: "203.0.113.20",
        reportedAt: "2026-11-30T10:00:00Z",
        peers: [],
      },
    ],
    relayPools: [
      {
        id: "pool-alpha",
        name: "Alpha Relay Pool",
        revision: "3",
        strategy: { expected: 2, maxRttMs: 500, tolerance: 0.05 },
        members: [
          {
            nodeId: "relay-b",
            certificateId: makeCert("1"),
            ingressIpv4: "198.51.100.21",
            egressIpv4: "198.51.100.21",
            drained: false,
            nodeSuspended: false,
            runtimeReady: true,
          },
          {
            nodeId: "relay-b2",
            certificateId: makeCert("2"),
            ingressIpv4: "198.51.100.22",
            egressIpv4: "198.51.100.22",
            drained: true,
            drainReason: "Maintenance Window Secret",
            nodeSuspended: false,
            runtimeReady: true,
          },
        ],
        routeIds: ["rt-pool-1"],
      },
    ],
    landingGroups: [
      {
        id: "lg-east",
        name: "East Landing Group",
        revision: "2",
        members: [{ nodeId: "landing-c", certificateId: makeCert("3") }],
        availableMemberIds: ["landing-c"],
      },
    ],
    entryRelayConfigs: {
      "entry-a": {
        revision: "2",
        sourceIpv4: "198.51.100.10",
        observatory: {
          destination: "https://probe.example.test/generate_204",
          intervalSec: 30,
          sampling: 3,
          timeoutSec: 5,
        },
      },
    },
    routes: [
      {
        id: "rt-pool-1",
        accountId: "acct-alpha",
        entryId: "entry-a",
        egressId: "landing-c",
        relayPoolId: "pool-alpha",
        activeRelays: 1,
        activeRelayIds: ["relay-b"],
        name: "VIP Custom Route",
        landingAddress: "203.0.113.20",
        egressIp: "203.0.113.20",
        port: 24000,
        enabled: true,
        hideNative: false,
        state: "verified",
      },
    ],
  };
  return { inventory, agents, sites };
}

function stubControlFetch(
  inventory: Inventory,
  recordedWrites: Array<{ op: string; body: Record<string, unknown> }> = [],
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const op = String(url).split("/v1/admin/")[1];
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (op === "business") return jsonRes(structuredClone(inventory));
      if (op === "route-latencies") return jsonRes({ latencies: [] });
      if (op === "network-optimization") return jsonRes({ nodes: [] });
      if (op === "link-speeds") {
        if (body.afterRevision) return waitForAbort(init?.signal);
        return jsonRes({ revision: "1", channels: [], tests: [] });
      }
      if (op === "ip-quality") {
        return jsonRes({
          targets: [{ available: true, nodeId: "landing-c", runtimeId: "landing-c", address: "203.0.113.20" }],
          checks: [
            {
              id: "chk-1",
              nodeId: "landing-c",
              address: "203.0.113.20",
              state: "succeeded",
              checkedAt: "2026-11-30T10:00:00Z",
              historical: false,
              assessment: makeAssessment(),
              report: {
                address: "203.0.113.20",
                version: "4",
                asn: "AS64496",
                organization: "Org Example Cloud",
                city: "Sample City",
                regionCode: "JP",
                regionName: "Japan",
                scores: [],
                services: [{ name: "Netflix", status: "yes", regionCode: "JP" }],
                ippure: {
                  provider: "IPPure",
                  status: "ok",
                  address: "203.0.113.20",
                  checkedAt: "2026-11-30T10:00:00Z",
                  riskScore: 10,
                },
              },
            },
          ],
        });
      }
      if (op === "account-subscription") {
        return jsonRes({ subscriptionUrl: "https://sub.example.test/secret-token-xyz" });
      }
      if (op === "subscription-order") {
        return jsonRes({
          revision: "1",
          inventory: "inv-1",
          available: true,
          items: [
            { id: "route:rt-pool-1", name: "Alpha Entry -> Gamma Exit", kind: "route", protocol: "vless" },
            { id: "native:entry-a", name: "Alpha Entry Native", kind: "native", protocol: "vless" },
          ],
        });
      }
      if (op === "reality-target") {
        return jsonRes({
          repairInitial: false,
          certificateId: "cert-abcdef0123456789",
          configSha256: "sha256-abcdef0123456789",
          previewLink: "vless://secret@198.51.100.10:443?sni=sni.example.test#Alpha",
          previewMihomo: "proxies:\n  - name: Alpha\n    server: 198.51.100.10\n",
          entryId: "entry-a",
          revision: "2",
          target: "target.example.test:443",
          serverNames: ["sni.example.test"],
          state: "verified",
          runtimeReady: true,
          history: [],
        });
      }
      if (op === "relay-pools" || op === "routes") {
        recordedWrites.push({ op, body });
        return jsonRes({ poolId: body.id, revision: "4" });
      }
      return jsonRes({ ok: true });
    }),
  );
}

describe("privacy-mask utilities", () => {
  it("defaults preference to visible and persists toggled state in localStorage", () => {
    expect(readPrivacyMaskPreference()).toBe(false);
    writePrivacyMaskPreference(true);
    expect(window.localStorage.getItem(PRIVACY_STORAGE_KEY)).toBe("1");
    expect(readPrivacyMaskPreference()).toBe(true);
    writePrivacyMaskPreference(false);
    expect(window.localStorage.getItem(PRIVACY_STORAGE_KEY)).toBe("0");
    expect(readPrivacyMaskPreference()).toBe(false);
  });

  it("assigns deterministic numbered aliases with physical-host deduplication and masks sensitive formats", () => {
    const inventory: Inventory = {
      state: "owned",
      accounts: [
        {
          account: {
            id: "acct-1",
            displayName: "Family Account",
            desiredRevision: "1",
            plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true },
          },
          entryIds: ["entry-shared", "entry-unreported"],
          usage: [],
          schedule: { nextResetAt: "" },
          traffic: {},
        },
      ],
      endpoints: [
        { id: "ep-1", entryId: "entry-shared", nodeId: "host-a", name: "Shared Node", retired: false },
      ],
      nodes: [
        { id: "host-a", name: "Shared Node" },
        { id: "host-b", name: "HK" },
        { id: "host-c", name: "家宽" },
      ],
      runtimes: [
        { id: "entry-shared", hostId: "host-a", role: "entry", revision: "1", runtimeReady: true, reportedAt: "", peers: [] },
        { id: "host-a", hostId: "host-a", role: "landing", revision: "1", runtimeReady: true, reportedAt: "", peers: [] },
        { id: "host-b", role: "landing", revision: "1", runtimeReady: true, reportedAt: "", peers: [] },
        { id: "host-c", role: "landing", revision: "1", runtimeReady: true, reportedAt: "", peers: [] },
      ],
      relayPools: [
        {
          id: "pool-1",
          name: "主池",
          revision: "1",
          strategy: { expected: 1, maxRttMs: 500 },
          members: [],
          routeIds: [],
        },
      ],
      landingGroups: [
        { id: "lg-1", name: "East Group", revision: "1", members: [], availableMemberIds: [] },
      ],
      routes: [
        {
          id: "rt-1",
          accountId: "acct-1",
          entryId: "entry-shared",
          egressId: "host-b",
          name: "Private Route Label",
          port: 24000,
          enabled: true,
          hideNative: false,
          state: "verified",
        },
      ],
    };

    const realNames = hostNames(inventory);
    const index = buildPrivacyIndex({
      inventory,
      realNames,
      agents: [{ id: "agent-1", name: "Vastora Host Alpha" }],
    });
    const mask = createPrivacyMask({ masked: true, toggle: () => {}, setMasked: () => {}, index });

    // Dual-role physical host shares one zero-padded node alias, and unreported account.entryIds are indexed too
    expect(mask.nodeName("entry-unreported")).toBe("节点 01");
    expect(mask.nodeName("entry-shared")).toBe("节点 02");
    expect(mask.nodeName("host-a")).toBe("节点 02");
    expect(mask.nodeName("host-b")).toBe("节点 03");
    expect(mask.nodeName("host-c")).toBe("节点 04");
    expect(mask.poolName("pool-1")).toBe("中转池 1");
    expect(mask.landingGroupName("lg-1")).toBe("落地组 1");
    expect(mask.accountName("acct-1")).toBe("账户 1");
    expect(mask.agentName("agent-1")).toBe("主机 01");

    // Dot-mask primitives
    expect(maskIpValue("198.51.100.10")).toBe(PRIVACY_MASK_IPV4);
    expect(maskIpValue("2001:db8::10")).toBe(PRIVACY_MASK_IPV6);
    expect(maskAddressPortValue("198.51.100.10", 24000)).toBe(`${PRIVACY_MASK_IPV4}:24000`);
    expect(maskUrlValue("https://probe.example.test/generate_204")).toBe(PRIVACY_MASK_URL);
    expect(mask.secret("https://sub.example.test/secret")).toBe(PRIVACY_MASK_SECRET);
    expect(mask.identifier("rt-1")).toBe(PRIVACY_MASK_ID);
    expect(mask.hostOrDomain("sni.example.test")).toBe(PRIVACY_MASK_DOMAIN);
    expect(mask.routeCustomName("Private Route Label")).toBe(PRIVACY_MASK_DOTS);
    expect(mask.subscriptionItemName("Shared Node -> Second Node", 0)).toBe(`代理 01 · ${PRIVACY_MASK_DOTS}`);

    // Sanitize diagnostic text: URLs, IPv4, compressed :: IPv6, domains, 2-char CJK & uppercase ASCII codes; preserves protocol terms and HH:MM:SS
    const sanitized = mask.sanitizeMessage(
      "12:30:45 dial tcp 198.51.100.10:24000 2001:db8::/64 fe80:: ::1 https://sub.example.test/tok failed on Shared Node HK 家宽 主池 (sni.example.test)",
    );
    expect(sanitized).toContain("12:30:45");
    expect(sanitized).toContain("dial tcp");
    expect(sanitized).toContain(`${PRIVACY_MASK_IPV4}:24000`);
    expect(sanitized).toContain(`${PRIVACY_MASK_IPV6}/64`);
    expect(sanitized).toContain(PRIVACY_MASK_URL);
    expect(sanitized).not.toContain("198.51.100.10");
    expect(sanitized).not.toContain("2001:db8::");
    expect(sanitized).not.toContain("fe80::");
    expect(sanitized).not.toContain("::1");
    expect(sanitized).not.toContain("sub.example.test");
    expect(sanitized).not.toContain("sni.example.test");
    expect(sanitized).not.toContain("Shared Node");
    expect(sanitized).not.toContain("HK");
    expect(sanitized).not.toContain("家宽");
    expect(sanitized).not.toContain("主池");

    // displayInventory projects masked display names without mutating live inventory or structural IDs
    const projected = mask.displayInventory(inventory);
    expect(projected.nodes[0].name).toBe("节点 02");
    expect(projected.nodes[0].id).toBe("host-a");
    expect(projected.relayPools?.[0].name).toBe("中转池 1");
    expect(projected.relayPools?.[0].id).toBe("pool-1");
    expect(projected.landingGroups?.[0].name).toBe("落地组 1");
    expect(projected.accounts[0].account.displayName).toBe("账户 1");
    expect(projected.routes[0].name).toBe(PRIVACY_MASK_DOTS);
    // Original inventory remains untouched
    expect(inventory.nodes[0].name).toBe("Shared Node");
    expect(inventory.relayPools?.[0].name).toBe("主池");
    expect(inventory.accounts[0].account.displayName).toBe("Family Account");
  });
});

describe("GlivelaControl global privacy eye toggle", () => {
  it("starts visible by default, toggles topology masking with region flags preserved, persists preference, and restores on second click", async () => {
    const { inventory, agents, sites } = buildSyntheticFixture();
    stubControlFetch(inventory);

    const container = mount(
      <GlivelaControl
        standalone
        agents={agents}
        sites={sites}
        initialPage="routes"
        initialRoutesView="topology"
      />,
    );
    await flush();

    const workspace = container.querySelector<HTMLElement>(".gl-workspace");
    const toggleBtn = container.querySelector<HTMLButtonElement>(".gl-page-actions .gl-privacy-toggle");
    expect(workspace).not.toBeNull();
    expect(toggleBtn).not.toBeNull();
    expect(workspace?.getAttribute("data-privacy-masked")).toBeNull();
    expect(toggleBtn?.getAttribute("aria-pressed")).toBe("false");

    const svg = container.querySelector("svg.gl-corridor-svg");
    expect(svg).not.toBeNull();
    expect(svg?.textContent).toContain("Alpha Entry");
    expect(svg?.textContent).toContain("Beta Relay");
    expect(svg?.textContent).toContain("Gamma Exit");
    expect(svg?.textContent).toContain("Alpha Relay Pool");

    // Turn privacy mode ON
    await act(async () => {
      toggleBtn?.click();
    });
    await flush();

    expect(workspace?.getAttribute("data-privacy-masked")).toBe("true");
    expect(toggleBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(window.localStorage.getItem(PRIVACY_STORAGE_KEY)).toBe("1");

    const maskedSvgText = container.querySelector("svg.gl-corridor-svg")?.textContent ?? "";
    expect(maskedSvgText).not.toContain("Alpha Entry");
    expect(maskedSvgText).not.toContain("Beta Relay");
    expect(maskedSvgText).not.toContain("Gamma Exit");
    expect(maskedSvgText).not.toContain("Alpha Relay Pool");
    expect(maskedSvgText).not.toContain("pool-alpha");
    expect(maskedSvgText).toContain("节点 01");
    expect(maskedSvgText).toContain("中转池 1");
    // Region flags remain visible while names are masked
    expect(maskedSvgText).toContain("🇭🇰");
    expect(maskedSvgText).toContain("🇸🇬");
    expect(maskedSvgText).toContain("🇯🇵");

    // Opening corridor quick-add while privacy is ON renders masked sheet heading and unmasks cleanly on toggle OFF
    const addEntryTrigger = container.querySelector<SVGGElement>('[data-corridor-action="add-entry"]');
    expect(addEntryTrigger).not.toBeNull();
    await act(async () => {
      addEntryTrigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(document.body.textContent).toContain("添加到中转池走廊 · 中转池 1");
    expect(document.body.textContent).not.toContain("Alpha Relay Pool");

    // Turn privacy mode OFF -> real names return immediately across both SVG topology and open sheet
    await act(async () => {
      toggleBtn?.click();
    });
    await flush();

    expect(workspace?.getAttribute("data-privacy-masked")).toBeNull();
    expect(toggleBtn?.getAttribute("aria-pressed")).toBe("false");
    expect(window.localStorage.getItem(PRIVACY_STORAGE_KEY)).toBe("0");
    expect(document.body.textContent).toContain("添加到中转池走廊 · Alpha Relay Pool");
    expect(container.querySelector("svg.gl-corridor-svg")?.textContent).toContain("Alpha Entry");
    expect(container.querySelector("svg.gl-corridor-svg")?.textContent).toContain("Alpha Relay Pool");
  });

  it("masks sensitive fields across all pages when loaded with persisted privacy preference", async () => {
    window.localStorage.setItem(PRIVACY_STORAGE_KEY, "1");
    const { inventory, agents, sites } = buildSyntheticFixture();
    stubControlFetch(inventory);

    const container = mount(
      <GlivelaControl standalone agents={agents} sites={sites} initialPage="nodes" />,
    );
    await flush();

    // 1. Nodes page
    const nodesPanel = container.querySelector<HTMLElement>(".gl-tab-body:not([hidden])");
    expect(nodesPanel?.textContent).not.toContain("Alpha Entry");
    expect(nodesPanel?.textContent).not.toContain("Gamma Exit");
    expect(nodesPanel?.textContent).not.toContain("203.0.113.20");
    expect(nodesPanel?.textContent).toContain("节点 01");
    expect(nodesPanel?.textContent).toContain("🇭🇰");

    // 2. Accounts & Subscription page
    await act(async () => {
      findNavButton(container, "账户与订阅").click();
    });
    await flush();

    const accountsPanel = container.querySelector<HTMLElement>(".gl-tab-body:not([hidden])")!;
    expect(accountsPanel.textContent).not.toContain("Primary Family Account");
    expect(accountsPanel.textContent).toContain("账户 1");

    await act(async () => {
      findButtonByText(accountsPanel, "查看订阅状态").click();
    });
    await flush();

    expect(accountsPanel.querySelector('input[aria-label="订阅链接或新账户标识"]')).toBeNull();
    await act(async () => {
      findButtonByText(accountsPanel, "查看订阅链接").click();
    });
    await flush();

    const subInput = accountsPanel.querySelector<HTMLInputElement>('input[aria-label="订阅链接或新账户标识"]');
    expect(subInput?.value).toBe(PRIVACY_MASK_SECRET);
    expect(accountsPanel.textContent).not.toContain("sub.example.test");
    expect(accountsPanel.textContent).not.toContain("secret-token-xyz");
    expect(accountsPanel.textContent).not.toContain("Alpha Entry -> Gamma Exit");
    expect(accountsPanel.textContent).toContain(`代理 01 · ${PRIVACY_MASK_DOTS}`);

    // Reordering in SubscriptionOrderEditor keeps sr-only announcement reactive across privacy toggles
    const moveOrderDownBtn = accountsPanel.querySelector<HTMLButtonElement>(
      `button[aria-label="下移 代理 01 · ${PRIVACY_MASK_DOTS}"]`,
    );
    expect(moveOrderDownBtn).not.toBeNull();
    await act(async () => {
      moveOrderDownBtn?.click();
    });
    await flush();
    const orderAnnouncement = accountsPanel.querySelector<HTMLElement>(".gl-subscription-order p.sr-only");
    expect(orderAnnouncement?.textContent).toContain(`代理 02 · ${PRIVACY_MASK_DOTS}`);
    expect(orderAnnouncement?.textContent).not.toContain("Alpha Entry -> Gamma Exit");
    const toggleBtn = container.querySelector<HTMLButtonElement>(".gl-page-actions .gl-privacy-toggle")!;
    await act(async () => {
      toggleBtn.click();
    });
    await flush();
    expect(orderAnnouncement?.textContent).toContain("Alpha Entry -> Gamma Exit");
    await act(async () => {
      toggleBtn.click();
    });
    await flush();
    expect(orderAnnouncement?.textContent).toContain(`代理 02 · ${PRIVACY_MASK_DOTS}`);
    expect(orderAnnouncement?.textContent).not.toContain("Alpha Entry -> Gamma Exit");

    // 3. Routes page (overview -> list -> manage)
    await act(async () => {
      findNavButton(container, "线路").click();
    });
    await flush();

    const routesPanel = container.querySelector<HTMLElement>(".gl-tab-body:not([hidden])")!;
    expect(routesPanel.textContent).not.toContain("Alpha Entry");
    expect(routesPanel.textContent).not.toContain("Alpha Relay Pool");
    expect(routesPanel.textContent).not.toContain("pool-alpha");
    expect(routesPanel.textContent).not.toContain("VIP Custom Route");
    expect(routesPanel.textContent).not.toContain("Maintenance Window Secret");
    expect(routesPanel.textContent).not.toContain("198.51.100.21");
    expect(routesPanel.textContent).not.toContain("203.0.113.20");

    await act(async () => {
      findButtonByText(routesPanel, "线路列表").click();
    });
    await flush();
    expect(routesPanel.textContent).not.toContain("Alpha Entry");
    expect(routesPanel.textContent).not.toContain("VIP Custom Route");
    expect(routesPanel.textContent).not.toContain("rt-pool-1");

    await act(async () => {
      findButtonByText(routesPanel, "高级管理").click();
    });
    await flush();
    expect(routesPanel.textContent).not.toContain("Alpha Relay Pool");
    expect(routesPanel.textContent).not.toContain("pool-alpha");
    expect(routesPanel.textContent).not.toContain("198.51.100.21");
    expect(routesPanel.textContent).not.toContain("Maintenance Window Secret");
    expect(routesPanel.textContent).toContain("中转池 1");
    expect(routesPanel.textContent).toContain(PRIVACY_MASK_IPV4);

    // 4. IP Quality page
    await act(async () => {
      findNavButton(container, "质量与解锁").click();
    });
    await flush();
    const qualityPanel = container.querySelector<HTMLElement>(".gl-tab-body:not([hidden])")!;
    expect(qualityPanel.textContent).not.toContain("Gamma Exit");
    expect(qualityPanel.textContent).not.toContain("203.0.113.20");
    expect(qualityPanel.textContent).not.toContain("Org Example Cloud");
    expect(qualityPanel.textContent).not.toContain("AS64496");
    expect(qualityPanel.textContent).not.toContain("Sample City");
    expect(qualityPanel.textContent).toContain(PRIVACY_MASK_IPV4);

    // 5. Connection settings (REALITY target)
    await act(async () => {
      findNavButton(container, "连接维护").click();
    });
    await flush();
    const settingsPanel = container.querySelector<HTMLElement>(".gl-tab-body:not([hidden])")!;
    const entrySelect = settingsPanel.querySelector<HTMLSelectElement>('select[aria-label="入口"]')!;
    expect(entrySelect.textContent).not.toContain("Alpha Entry");
    await act(async () => {
      setSelectValue(entrySelect, "entry-a");
    });
    await act(async () => {
      findButtonByText(settingsPanel, "读取 / 刷新目标状态").click();
    });
    await flush();
    expect(settingsPanel.textContent).not.toContain("target.example.test");
    expect(settingsPanel.textContent).not.toContain("sni.example.test");
    expect(settingsPanel.textContent).not.toContain("cert-abcdef0123456789");
    expect(settingsPanel.textContent).toContain(PRIVACY_MASK_DOMAIN);
    const previewInput = settingsPanel.querySelector<HTMLInputElement>('input[aria-label="候选测试链接"]');
    expect(previewInput?.value).toBe(PRIVACY_MASK_SECRET);
  });

  it("preserves exact real backend payloads when mutating relay pools while privacy mode is enabled", async () => {
    window.localStorage.setItem(PRIVACY_STORAGE_KEY, "1");
    const { inventory, agents, sites } = buildSyntheticFixture();
    const writes: Array<{ op: string; body: Record<string, unknown> }> = [];
    stubControlFetch(inventory, writes);

    const container = mount(
      <GlivelaControl
        standalone
        agents={agents}
        sites={sites}
        initialPage="routes"
        initialRoutesView="manage"
      />,
    );
    await flush();

    // Aria-label uses masked pool & node labels
    const moveDownBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="下移 中转池 1 成员 "]');
    expect(moveDownBtn).not.toBeNull();
    await act(async () => {
      moveDownBtn?.click();
    });
    await flush();

    const poolWrite = writes.find((entry) => entry.op === "relay-pools");
    expect(poolWrite).toBeDefined();
    const pool = poolWrite?.body.pool as Record<string, unknown> | undefined;
    expect(pool?.id).toBe("pool-alpha");
    expect(pool?.name).toBe("Alpha Relay Pool");
    const members = pool?.members as Array<Record<string, unknown>>;
    expect(members.map((m) => m.nodeId)).toEqual(["relay-b2", "relay-b"]);
    expect(members[1].ingressIpv4).toBe("198.51.100.21");
    expect(members[1].egressIpv4).toBe("198.51.100.21");
  });
});
