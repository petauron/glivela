import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, vi } from "vitest";
import type { IPQualityAssessment } from "../ip-quality-types";
import type {
  Account,
  BusinessTelemetryEvent,
  Inventory,
  RelayPoolMemberView,
  Route,
  Runtime,
} from "./control-types";

export function MockSelectControl({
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
}) {
  return (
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
  );
}

export type TestMountFn = {
  (node: ReactNode): HTMLDivElement;
  rerender(node: ReactNode): void;
  unmount(): void;
};

export function createTestMount(options?: {
  clearLocalStorage?: boolean;
  useRealTimers?: boolean;
}): TestMountFn {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const activeRoots: Root[] = [];
  const unmountAll = () => {
    while (activeRoots.length > 0) {
      const root = activeRoots.pop();
      act(() => root?.unmount());
    }
    document.body.replaceChildren();
  };
  afterEach(() => {
    unmountAll();
    if (options?.clearLocalStorage) {
      window.localStorage.clear();
    }
    if (options?.useRealTimers) {
      vi.useRealTimers();
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = ((node: ReactNode): HTMLDivElement => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    activeRoots.push(root);
    act(() => {
      root.render(node);
    });
    return container;
  }) as TestMountFn;

  mount.rerender = (node: ReactNode) => {
    activeRoots.at(-1)?.render(node);
  };
  mount.unmount = unmountAll;

  return mount;
}

export function makeCert(char: string): string {
  return char.repeat(64);
}

export function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function waitForAbort(signal?: AbortSignal | null): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
  });
}

export async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

export function findButtonByText(root: ParentNode, text: string): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes(text),
  );
  if (!button) throw new Error(`Button not found: ${text}`);
  return button;
}

export function findNavButton(root: ParentNode, exactLabel: string): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>("nav button")].find(
    (btn) => btn.textContent?.trim() === exactLabel,
  );
  if (!button) throw new Error(`Nav button not found: ${exactLabel}`);
  return button;
}

export function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function setSelectValue(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

export function makeAssessment(overrides?: Partial<IPQualityAssessment>): IPQualityAssessment {
  return {
    version: "1",
    status: "complete",
    score: 92,
    min: 92,
    max: 92,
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
    ...overrides,
  };
}

export class TestEventSource {
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  closed = false;
  constructor(
    readonly url: string,
    sources: TestEventSource[],
  ) {
    sources.push(this);
  }
  emit(inventory: Inventory | BusinessTelemetryEvent) {
    this.onmessage?.({ data: JSON.stringify(inventory) });
  }
  close() {
    this.closed = true;
  }
}

export function stubBusinessEvents(): TestEventSource[] {
  const sources: TestEventSource[] = [];
  class BoundEventSource extends TestEventSource {
    constructor(url: string) {
      super(url, sources);
    }
  }
  vi.stubGlobal("EventSource", BoundEventSource);
  return sources;
}

export function makeAccount(
  id: string,
  displayName: string,
  options?: {
    desiredRevision?: string;
    enabled?: boolean;
    entryIds?: string[];
    nextResetAt?: string;
    retiredUsageBytes?: string;
    usage?: Account["usage"];
    traffic?: Account["traffic"];
  },
): Account {
  return {
    ...(options?.retiredUsageBytes !== undefined ? { retiredUsageBytes: options.retiredUsageBytes } : {}),
    account: {
      id,
      displayName,
      desiredRevision: options?.desiredRevision ?? "1",
      plan: {
        totalBytes: "0",
        expiryTime: "0",
        resetDays: 0,
        enabled: options?.enabled ?? true,
      },
    },
    ...(options?.entryIds !== undefined ? { entryIds: options.entryIds } : {}),
    usage: options?.usage ?? [],
    schedule: { nextResetAt: options?.nextResetAt ?? "" },
    traffic: options?.traffic ?? {},
  };
}

export function makeRuntime(id: string, role: string, overrides?: Partial<Runtime>): Runtime {
  return {
    id,
    role,
    revision: "1",
    runtimeReady: true,
    reportedAt: "",
    peers: [],
    ...overrides,
  };
}

export function makeRoute(id: string, entryId: string, egressId: string, overrides?: Partial<Route>): Route {
  return {
    id,
    accountId: "acct-1",
    entryId,
    egressId,
    port: 24000,
    enabled: true,
    hideNative: false,
    state: "verified",
    ...overrides,
  };
}

export function makePoolMember(
  nodeId: string,
  cert: string,
  overrides?: Partial<RelayPoolMemberView>,
): RelayPoolMemberView {
  return {
    nodeId,
    certificateId: cert.length === 1 ? makeCert(cert) : cert,
    drained: false,
    nodeSuspended: false,
    runtimeReady: true,
    ...overrides,
  };
}

export function makeInventory(overrides?: Partial<Inventory>): Inventory {
  return {
    state: "owned",
    accounts: [],
    endpoints: [],
    nodes: [],
    runtimes: [],
    routes: [],
    ...overrides,
  };
}

export function namesOf(inv: Pick<Inventory, "nodes">): Map<string, string> {
  return new Map(inv.nodes.map((n) => [n.id, n.name]));
}
