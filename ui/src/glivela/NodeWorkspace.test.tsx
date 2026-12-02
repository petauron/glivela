// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { GlivelaControl } from "./Control";
import { NodeWorkspace } from "./NodeWorkspace";
import { hostNames } from "./control-format";
import type { Inventory } from "./control-types";
import type { IPQualityAssessment } from "../ip-quality-types";
import { qualityRecords, type QualityBatchRequest, type QualityResults } from "./quality-model";

it("groups roles into one physical-host row and preserves per-runtime maintenance actions", async () => {
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
 const inventory: Inventory = {
  state: "owned",
  accounts: [],
  endpoints: [],
  nodes: [{ id: "host", name: "Shared host" }],
  routes: [],
  runtimes: [
   { id: "entry", hostId: "host", role: "entry", revision: "3", runtimeReady: true, reportedAt: "", peers: [] },
   { id: "host", hostId: "host", role: "landing", revision: "1", runtimeReady: false, reportedAt: "", peers: [] },
  ],
 };
 const div = document.createElement("div"); document.body.append(div); const root = createRoot(div);
 try {
  const names = hostNames(inventory);
  await act(async () => root.render(<NodeWorkspace onEgressSaved={vi.fn(async () => {})} inventory={inventory} names={names} quality={{ results: { targets: [], checks: [] }, records: [], error: "", busy: false, startCheck: vi.fn(), startBatch: vi.fn(), reload: vi.fn() }} network={{ nodes: new Map(), error: "", busy: false, now: Date.now(), run: vi.fn(async () => true) }} disabled={false} onNetwork={vi.fn()} onPause={vi.fn()} onRetire={vi.fn()} />));
  const rows = div.querySelectorAll("tr[data-node-id]");
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent).toContain("部分待核验");
  expect(div.querySelectorAll(".glivela-node-group")).toHaveLength(0);
  expect(div.querySelector(".gl-list-footer")?.textContent).toContain("共 1 台主机");
  expect(div.querySelector(".gl-list-footer")?.textContent).not.toContain("个角色实例");
  const node = rows[0].querySelector(".gl-node-name") as HTMLButtonElement;
  await act(async () => node.click());
  expect(node.getAttribute("aria-expanded")).toBe("true");
  expect(document.body.querySelector(".gl-overview-detail")?.textContent).not.toContain("同机入口与落地");
  const runtimes = document.body.querySelectorAll(".gl-node-drawer [data-runtime-id]");
  expect(runtimes).toHaveLength(2);
  expect(runtimes[0].querySelector("h3")?.textContent).toContain("入口维护 · 已应用");
  expect(runtimes[1].querySelector("h3")?.textContent).toContain("出口与中转维护 · 待核验");
  const close = document.querySelector<HTMLButtonElement>(".gl-node-drawer [data-slot='sheet-close']")!;
  await act(async () => close.click());
  expect(node.getAttribute("aria-expanded")).toBe("false");
  expect(document.body.querySelectorAll(".gl-overview-detail")).toHaveLength(0);
 } finally { await act(async () => root.unmount()); div.remove(); vi.unstubAllGlobals(); }
});

it("deduplicates same physical host via verifiable entry endpoint.nodeId, never merges distinct hosts by identical display name, and keeps GlivelaControl counts aligned", async () => {
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
 const inventory: Inventory = {
  state: "owned",
  accounts: [],
  availability: { revision: "2", nodes: { "land-sg": { reason: "maintenance", changedAt: "" } } },
  endpoints: [{ id: "ep-sg", entryId: "entry-sg", nodeId: "land-sg", name: "Same Name Host", retired: false }],
  nodes: [
   { id: "land-sg", name: "Same Name Host" },
   { id: "land-other", name: "Same Name Host" },
  ],
  routes: [],
  runtimes: [
   { id: "entry-sg", role: "entry", revision: "2", runtimeReady: true, reportedAt: "", peers: [] },
   { id: "land-sg", role: "landing", revision: "2", runtimeReady: true, reportedAt: "", peers: [] },
   { id: "entry-other", hostId: "land-other", role: "entry", revision: "1", runtimeReady: false, reportedAt: "", peers: [] },
   { id: "land-other", role: "landing", revision: "1", runtimeReady: false, reportedAt: "", peers: [] },
  ],
 };
 const div = document.createElement("div"); document.body.append(div); const root = createRoot(div);
 try {
  const names = hostNames(inventory);
  await act(async () => root.render(<NodeWorkspace onEgressSaved={vi.fn(async () => {})} inventory={inventory} names={names} quality={{ results: { targets: [], checks: [] }, records: [], error: "", busy: false, startCheck: vi.fn(), startBatch: vi.fn(), reload: vi.fn() }} network={{ nodes: new Map(), error: "", busy: false, now: Date.now(), run: vi.fn(async () => true) }} disabled={false} onNetwork={vi.fn()} onPause={vi.fn()} onRetire={vi.fn()} />));
  // entry-sg + land-sg merge via verified endpoint.nodeId; distinct land-other stays separate even with the same display name
  const rows = div.querySelectorAll("tr[data-node-id]");
  expect(rows).toHaveLength(2);
  expect([...rows].map((r) => r.getAttribute("data-node-id")).sort()).toEqual(["land-other", "land-sg"]);

  // The summary and batch action use the same host scope.
  const qualityResults = {
   batchLimit: 256, checks: [],
   targets: [
    { nodeId: "land-sg", runtimeId: "land-sg", address: "192.0.2.10", available: true },
    { nodeId: "land-other", runtimeId: "land-other", address: "192.0.2.20", available: true },
   ],
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
   const op = String(url).split("/v1/admin/")[1];
   const payload = op === "business" ? inventory : op === "route-latencies" ? { latencies: [] } : op === "network-optimization" ? { nodes: [] } : op === "ip-quality" ? qualityResults : { ok: true };
   return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  await act(async () => root.render(<GlivelaControl standalone initialPage="nodes" />));
  for (let i = 0; i < 4; i += 1) {
   await act(async () => { await Promise.resolve(); });
  }
  const button = (scope: ParentNode, label: string) =>
   [...scope.querySelectorAll("button")].find((item) => item.textContent?.trim() === label)!;
  const header = div.querySelector(".gl-page-header")!;
  expect(header.textContent).toContain("2 台主机");
  expect(header.textContent).toContain("1 台部分停用");
  const hostIds = () => [...div.querySelectorAll("tr[data-node-id]")].map((row) => row.getAttribute("data-node-id")).sort();
  const batchButton = () => div.querySelector(".gl-node-batch-button")?.textContent;
  expect(batchButton()).toContain("检测待更新（2）");
  await act(async () => button(header, "1 台待核验").click());
  expect(hostIds()).toEqual(["land-other"]);
  expect(batchButton()).toContain("检测待更新（1）");
  await act(async () => button(div.querySelector(".gl-node-overview")!, "清除筛选").click());
  expect(hostIds()).toEqual(["land-other", "land-sg"]);
  expect(batchButton()).toContain("检测待更新（2）");

  const diagnostics = div.querySelector(".gl-diag-triage")!;
  const nav = div.querySelector("nav")!;
  await act(async () => button(nav, "诊断").click());
  expect(diagnostics.textContent).toContain("临时停用节点角色：1 个");
  await act(async () => button(diagnostics, "2 个待核验角色，涉及 1 台主机").click());
  expect(hostIds()).toEqual(["land-other"]);
  const pendingHost = div.querySelector<HTMLButtonElement>('tr[data-node-id="land-other"] button.gl-node-name')!;
  await act(async () => pendingHost.click());
  const pendingRoles = document.querySelector<HTMLElement>('section[aria-label="待核验角色"]')!;
  expect([...pendingRoles.querySelectorAll("li")].map((item) => item.textContent?.split(" · ")[0])).toEqual(["入口", "落地 / 中转"]);
  await act(async () => document.querySelector<HTMLButtonElement>(".gl-node-drawer [data-slot='sheet-close']")!.click());
  await act(async () => button(nav, "诊断").click());
  await act(async () => button(diagnostics, "查看节点状态与网络优化").click());
  expect(hostIds()).toEqual(["land-other", "land-sg"]);
 } finally { await act(async () => root.unmount()); div.remove(); vi.unstubAllGlobals(); }
});

it("distinguishes zero reported nodes from empty search/filter results in NodeWorkspace", async () => {
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
 const emptyInventory: Inventory = {
  state: "owned",
  accounts: [],
  endpoints: [],
  nodes: [],
  routes: [],
  runtimes: [],
 };
 const onRefresh = vi.fn();
 const div = document.createElement("div"); document.body.append(div); const root = createRoot(div);
 try {
  await act(async () => root.render(<NodeWorkspace onEgressSaved={vi.fn(async () => {})} onRefresh={onRefresh} inventory={emptyInventory} names={new Map()} quality={{ results: { targets: [], checks: [] }, records: [], error: "", busy: false, startCheck: vi.fn(), startBatch: vi.fn(), reload: vi.fn() }} network={{ nodes: new Map(), error: "", busy: false, now: Date.now(), run: vi.fn(async () => true) }} disabled={false} onNetwork={vi.fn()} onPause={vi.fn()} onRetire={vi.fn()} />));
  expect(div.textContent).toContain("还没有已上报的节点");
  expect(div.textContent).toContain("activate-node-role");
  expect(div.textContent).not.toContain("清除筛选");
  expect(div.querySelectorAll('a[href^="https://github.com/petauron/glivela/blob/main/"]').length).toBeGreaterThanOrEqual(2);
  const refreshBtn = [...div.querySelectorAll("button")].find((b) => b.textContent?.includes("刷新节点状态")) as HTMLButtonElement;
  expect(refreshBtn).toBeDefined();
  await act(async () => refreshBtn.click());
  expect(onRefresh).toHaveBeenCalledTimes(1);

  // With 1 reported node and a non-matching search query, shows filter-empty copy + 清除筛选
  const populated: Inventory = {
   ...emptyInventory,
   nodes: [{ id: "host-1", name: "Tokyo Node" }],
   runtimes: [{ id: "host-1", role: "entry", revision: "1", runtimeReady: true, reportedAt: "", peers: [] }],
  };
  await act(async () => root.render(<NodeWorkspace onEgressSaved={vi.fn(async () => {})} inventory={populated} names={hostNames(populated)} quality={{ results: { targets: [], checks: [] }, records: [], error: "", busy: false, startCheck: vi.fn(), startBatch: vi.fn(), reload: vi.fn() }} network={{ nodes: new Map(), error: "", busy: false, now: Date.now(), run: vi.fn(async () => true) }} disabled={false} onNetwork={vi.fn()} onPause={vi.fn()} onRetire={vi.fn()} />));
  const searchInput = div.querySelector<HTMLInputElement>('input[aria-label="搜索节点"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
   setter?.call(searchInput, "not-matching-anything");
   searchInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(div.textContent).toContain("当前筛选下没有匹配的主机");
  expect(div.textContent).toContain("清除筛选");
 } finally { await act(async () => root.unmount()); div.remove(); vi.unstubAllGlobals(); }
});

it("renders distinct state-specific guidance for empty, pending, and storage-unverified non-owned states", async () => {
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
 const cases = [
  { state: "empty", mustContain: ["尚未初始化业务数据", "docs/fresh-install.md"], mustNotContain: ["业务账本校验未通过"] },
  { state: "pending", mustContain: ["尚未确认业务数据归属", "docs/fresh-install.md", "docs/controller-ledger-storage.md"], mustNotContain: ["业务账本校验未通过"] },
  { state: "storage-unverified", mustContain: ["业务账本校验未通过", "docs/controller-ledger-storage.md"], mustNotContain: ["尚未初始化业务数据"] },
 ] as const;
 const div = document.createElement("div"); document.body.append(div); const root = createRoot(div);
 try {
  for (const tc of cases) {
   const inv: Inventory = { state: tc.state, accounts: [], endpoints: [], nodes: [], routes: [], runtimes: [] };
   vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const op = String(url).split("/v1/admin/")[1];
    const payload = op === "business" ? inv : op === "route-latencies" ? { latencies: [] } : op === "network-optimization" ? { nodes: [] } : op === "ip-quality" ? { targets: [], checks: [] } : { ok: true };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
   }));
   await act(async () => root.render(<GlivelaControl key={tc.state} standalone initialPage="nodes" />));
   for (let i = 0; i < 4; i += 1) {
    await act(async () => { await Promise.resolve(); });
   }
   const alert = div.querySelector<HTMLElement>(`[data-non-owned-state="${tc.state}"]`);
   expect(alert).not.toBeNull();
   expect(alert?.querySelector('a[href^="https://github.com/petauron/glivela/blob/main/"]')).not.toBeNull();
   for (const expected of tc.mustContain) expect(alert?.textContent).toContain(expected);
   for (const forbidden of tc.mustNotContain) expect(alert?.textContent).not.toContain(forbidden);
  }
 } finally { await act(async () => root.unmount()); div.remove(); vi.unstubAllGlobals(); }
});

it("targets only due outlets by default and supports explicit retests and selected hosts", async () => {
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
 vi.stubGlobal("crypto", {getRandomValues: crypto.getRandomValues.bind(crypto)});
 const inventory: Inventory = {
  state: "owned", accounts: [], endpoints: [], routes: [],
  nodes: [{ id: "host-dual", name: "Dual Stack Example" }],
  runtimes: [{ id: "host-dual", role: "landing", revision: "1", runtimeReady: true, reportedAt: "", peers: [] }],
 };
 const v4 = { nodeId: "host-dual", runtimeId: "host-dual", address: "192.0.2.2", available: true };
 const v6 = { ...v4, address: "2001:db8::2" };
 const assessment: IPQualityAssessment = {
  version: "1", status: "complete", score: 92, min: 92, max: 92, grade: "excellent",
  ipType: "hosting", typeCandidates: ["hosting"], typeEvidence: [], contributions: [], missing: [],
  advice: "direct", reasons: [], requiredFailed: [], requiredUnknown: [],
  preferences: { requiredServices: [], targetRegion: "" },
 };
 const results: QualityResults = {
  batchLimit: 256, targets: [v4, v6],
  checks: [{ nodeId: v4.nodeId, address: v4.address, id: "fresh", state: "succeeded", historical: false, assessment,
    report: {address: v4.address, version: "4", scores: [], services: []}, checkedAt: new Date().toISOString() }],
 };
 const startBatch = vi.fn(async (_request: QualityBatchRequest) => false);
 const container = document.createElement("div");
 document.body.append(container);
 const root = createRoot(container);
 const click = async (root: ParentNode, text: string) => {
  const control = [...root.querySelectorAll("button")].find(button => button.textContent?.trim() === text);
  expect(control).toBeDefined();
  await act(async () => control?.click());
 };
 try {
  await act(async () => root.render(<NodeWorkspace onEgressSaved={vi.fn(async () => {})} inventory={inventory} names={hostNames(inventory)}
    quality={{results, records: qualityRecords(results), error: "", busy: false, startCheck: vi.fn(), startBatch, reload: vi.fn()}}
    network={{nodes: new Map(), error: "", busy: false, now: Date.now(), run: vi.fn(async () => true)}}
    disabled={false} onNetwork={vi.fn()} onPause={vi.fn()} onRetire={vi.fn()}/>));
  await click(container, "检测待更新（1）");
  expect(document.querySelector(".gl-node-confirmation")?.textContent).toContain("1 个节点 · 1 个可检测出口");
  await click(document, "开始检测");
  expect(startBatch.mock.calls[0]?.[0]).toMatchObject({onlyDue: true, targets: [{address: v6.address}]});
  expect(startBatch.mock.calls[0]?.[0].id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  await click(document, "取消");
  const batchMenu = container.querySelector<HTMLButtonElement>('[aria-label="更多检测操作"]')!;
  await act(async () => batchMenu.click());
  const retest = document.querySelector<HTMLElement>('[role="menuitem"]')!;
  expect(retest.textContent).toBe("重测筛选全部（2）");
  await act(async () => retest.click());
  await click(document, "开始检测");
  expect(startBatch.mock.calls[1]?.[0]).toMatchObject({onlyDue: false, targets: [{address: v4.address}, {address: v6.address}]});
  await click(document, "取消");
  const checkbox = container.querySelector<HTMLElement>('[aria-label="勾选 Dual Stack Example"]')!;
  await act(async () => checkbox.click());
  await click(container, "检测选中（2）");
  expect(document.querySelector(".gl-node-confirmation")?.textContent).toContain("1 个节点 · 2 个可检测出口");
  await click(document, "开始检测");
  expect(startBatch.mock.calls[2]?.[0]).toMatchObject({onlyDue: false, targets: [{address: v4.address}, {address: v6.address}]});
 } finally {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
 }
});
