// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Inventory } from "./control-types";
import { CreateAccount, CreateRoute } from "./ControlForms";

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
    <select id={id} aria-label={ariaLabel} disabled={disabled} value={value} onChange={(e) => onValueChange(e.target.value)}>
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
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const inventory: Inventory = {
  state: "owned",
  accounts: [
    {
      account: { id: "acct-1", displayName: "Primary", desiredRevision: "9", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } },
      usage: [],
      schedule: { nextResetAt: "" },
      traffic: {},
    },
  ],
  endpoints: [],
  nodes: [
    { id: "entry-capable", name: "Entry Capable" },
    { id: "entry-old", name: "Entry Old" },
    { id: "landing-dual", name: "Dual-Stack Exit" },
  ],
  runtimes: [
    { id: "entry-capable", role: "entry", revision: "5", appliedRevision: "5", runtimeReady: true, relayPoolCapable: true, publicIpv4: "198.51.100.2", reportedAt: "", peers: [] },
    { id: "entry-old", role: "entry", revision: "2", appliedRevision: "2", runtimeReady: true, relayPoolCapable: false, publicIpv4: "198.51.100.3", reportedAt: "", peers: [] },
    {
      id: "landing-dual",
      certificateId: "d".repeat(64),
      role: "landing",
      revision: "6",
      appliedRevision: "6",
      runtimeReady: true,
      relayPoolCapable: true,
      publicIpv4: "198.51.100.30",
      publicIpv6: "2001:db8::30",
      egressIp: "203.0.113.30",
      reportedAt: "",
      peers: [],
    },
  ],
  relayPools: [
    {
      id: "pool-v4",
      name: "IPv4 Pool",
      revision: "2",
      strategy: { expected: 1, maxRttMs: 500 },
      members: [{ nodeId: "relay-1", certificateId: "a".repeat(64), ingressIpv4: "198.51.100.11", egressIpv4: "198.51.100.11", drained: false, nodeSuspended: false, runtimeReady: true }],
      routeIds: [],
    },
  ],
  routes: [],
};

it("keeps landingAddress empty for dual-stack backend default, allows explicit address selection, and blocks incapable entries", async () => {
  const names = new Map(inventory.nodes.map((n) => [n.id, n.name]));
  const save = vi.fn(async () => true);

  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <CreateRoute
          inventory={inventory}
          names={names}
          disabled={false}
          save={save}
          latencies={new Map()}
          now={Date.now()}
          latencyFailed={false}
        />,
      );
    });

    const pooledModeBtn = [...div.querySelectorAll("button")].find((b) => b.textContent === "三跳代理") as HTMLButtonElement;
    await act(async () => pooledModeBtn.click());

    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    const pick = async (label: string, val: string) => {
      const sel = div.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement;
      expect(sel).not.toBeNull();
      await act(async () => {
        selectSetter?.call(sel, val);
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      });
    };

    await pick("账户", "acct-1");
    await pick("入口", "entry-old");
    await pick("中转池", "pool-v4");
    await pick("固定出口落地", "landing-dual");

    // Incapable entry keeps submit disabled and explains why
    const submitBtn = () => div.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submitBtn().disabled).toBe(true);
    expect(div.textContent).toContain("尚未上报中转池渲染能力");

    // Capable entry + dual-stack landing leaves landingAddress empty -> omits landingAddress so backend chooses default
    await pick("入口", "entry-capable");
    await pick("固定出口落地", "landing-dual");
    expect(submitBtn().disabled).toBe(false);

    await act(async () => submitBtn().click());
    const [op1, payload1] = save.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(op1).toBe("routes");
    expect(payload1.relayPoolId).toBe("pool-v4");
    expect(payload1.egressId).toBe("landing-dual");
    expect("landingAddress" in payload1).toBe(false);
    expect("expectedExit" in payload1).toBe(false);

    // Explicitly clicking the IPv4 hint button fills and submits landingAddress
    const ipv4HintBtn = [...div.querySelectorAll("button")].find((b) => b.textContent?.includes("指定 IPv4：198.51.100.30")) as HTMLButtonElement;
    expect(ipv4HintBtn).toBeDefined();
    await act(async () => ipv4HintBtn.click());
    await act(async () => submitBtn().click());
    const [, payload2] = save.mock.calls[1] as unknown as [string, Record<string, unknown>];
    expect(payload2.landingAddress).toBe("198.51.100.30");
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("disambiguates duplicate-name accounts even when they share the exact same desiredRevision", async () => {
  const dupInventory: Inventory = {
    ...inventory,
    accounts: [
      {
        account: { id: "acct-same-a", displayName: "家庭主账户", desiredRevision: "12", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: true } },
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
      {
        account: { id: "acct-same-b", displayName: "家庭主账户", desiredRevision: "12", plan: { totalBytes: "0", expiryTime: "0", resetDays: 0, enabled: false } },
        usage: [],
        schedule: { nextResetAt: "" },
        traffic: {},
      },
    ],
  };
  const names = new Map(dupInventory.nodes.map((n) => [n.id, n.name]));
  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <CreateRoute
          inventory={dupInventory}
          names={names}
          disabled={false}
          save={vi.fn(async () => true)}
          latencies={new Map()}
          now={Date.now()}
          latencyFailed={false}
        />,
      );
    });
    const options = [...div.querySelectorAll('select[aria-label="账户"] option')].map((opt) => ({
      value: (opt as HTMLOptionElement).value,
      label: opt.textContent ?? "",
    }));
    expect(options.find((o) => o.value === "acct-same-a")?.label).toBe("家庭主账户（acct-same-a）");
    expect(options.find((o) => o.value === "acct-same-b")?.label).toBe("家庭主账户（acct-same-b） · 已停用");
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("handles CreateAccount zero-endpoint escape, direct-entry notice, and pre-creation plan validation & submission", async () => {
  const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  const setInput = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      inputSetter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const onOpenNodes = vi.fn();
  const save = vi.fn(async () => true);
  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    // 1. Zero active endpoints (only retired) -> shows actionable escape button to Nodes page
    const noActiveEndpointsInv: Inventory = {
      ...inventory,
      endpoints: [{ id: "ep-ret", entryId: "entry-old", nodeId: "entry-old", name: "Retired", retired: true }],
    };
    await act(async () => {
      root.render(
        <CreateAccount
          inventory={noActiveEndpointsInv}
          names={new Map(inventory.nodes.map((n) => [n.id, n.name]))}
          disabled={false}
          save={save}
          onOpenNodes={onOpenNodes}
        />,
      );
    });
    expect(div.textContent).toContain("当前没有可用的活跃入口节点");
    expect((div.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
    const goNodesBtn = [...div.querySelectorAll("button")].find((b) => b.textContent?.includes("前往「节点」页检查")) as HTMLButtonElement;
    expect(goNodesBtn).toBeDefined();
    await act(async () => goNodesBtn.click());
    expect(onOpenNodes).toHaveBeenCalledTimes(1);

    // 2. Active endpoint present -> validates custom quota before creation and submits name + plan
    const activeInv: Inventory = {
      ...inventory,
      endpoints: [{ id: "ep-1", entryId: "entry-capable", nodeId: "entry-capable", name: "Entry Capable", retired: false }],
    };
    await act(async () => {
      root.render(
        <CreateAccount
          inventory={activeInv}
          names={new Map(inventory.nodes.map((n) => [n.id, n.name]))}
          disabled={false}
          save={save}
          onOpenNodes={onOpenNodes}
        />,
      );
    });
    expect(div.textContent).toContain("单跳代理");
    expect(div.textContent).toContain("当前不支持在线修改");

    const nameInput = div.querySelector<HTMLInputElement>('input[placeholder*="家庭主账户"]')!;
    await setInput(nameInput, "新主账户");
    const entryCheckbox = div.querySelector<HTMLInputElement>('.gl-create-account-entries input[type="checkbox"]')!;
    await act(async () => entryCheckbox.click());

    // Invalid quota blocks submit with shared PlanFields error
    const quotaInput = div.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    await setInput(quotaInput, "abc");
    expect(div.textContent).toContain("请输入有效的额度");
    expect((div.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);

    // Valid quota + disabled switch submits exact custom plan
    await setInput(quotaInput, "100");
    const enabledSwitch = div.querySelector<HTMLInputElement>('input[role="switch"]')!;
    await act(async () => enabledSwitch.click());

    const submitBtn = div.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitBtn.disabled).toBe(false);
    await act(async () => submitBtn.click());
    expect(save).toHaveBeenCalledTimes(1);
    const [op, payload] = save.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(op).toBe("accounts");
    expect(payload.name).toBe("新主账户");
    expect(payload.entryIds).toEqual(["entry-capable"]);
    expect(payload.plan).toEqual({
      totalBytes: String(100n * 1073741824n),
      expiryTime: "0",
      resetDays: 0,
      enabled: false,
    });
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});

it("auto-preselects single account, tracks dirty state, and explains unauthorized entries or empty direct peers in CreateRoute", async () => {
  const scopedInv: Inventory = {
    ...inventory,
    accounts: [{ ...inventory.accounts[0], entryIds: ["entry-capable"] }],
    runtimes: inventory.runtimes.map((rt) =>
      rt.id === "entry-capable" ? { ...rt, peers: [] } : rt,
    ),
  };
  const onDirtyChange = vi.fn();
  const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  try {
    await act(async () => {
      root.render(
        <CreateRoute
          inventory={scopedInv}
          names={new Map(scopedInv.nodes.map((n) => [n.id, n.name]))}
          disabled={false}
          save={vi.fn(async () => true)}
          latencies={new Map()}
          now={Date.now()}
          latencyFailed={false}
          onDirtyChange={onDirtyChange}
        />,
      );
    });
    const accountSelect = div.querySelector<HTMLSelectElement>('select[aria-label="账户"]')!;
    expect(accountSelect.value).toBe("acct-1");
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    const entrySelect = div.querySelector<HTMLSelectElement>('select[aria-label="入口"]')!;
    await act(async () => {
      selectSetter?.call(entrySelect, "entry-old");
      entrySelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(div.textContent).toContain("所选账户未授权此入口的基础凭证");
    expect((div.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      selectSetter?.call(entrySelect, "entry-capable");
      entrySelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const missingLandingAlert = div.querySelector('[role="alert"]');
    expect(missingLandingAlert?.textContent).toContain("该入口暂无可选的出口节点");
    expect(missingLandingAlert?.textContent).toContain("核对控制端是否为此入口授权该落地");
    expect((div.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    div.remove();
  }
});
