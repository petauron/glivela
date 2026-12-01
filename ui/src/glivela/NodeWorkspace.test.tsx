// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { GlivelaControl } from "./Control";
import { NodeWorkspace } from "./NodeWorkspace";
import { hostNames } from "./control-format";
import type { Inventory } from "./control-types";

it("shows one physical-host row without role filters or role groupings while preserving per-runtime maintenance actions", async () => {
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
  await act(async () => root.render(<NodeWorkspace onEgressSaved={vi.fn(async () => {})} inventory={inventory} names={names} quality={{ results: { targets: [], checks: [] }, records: [], error: "", busy: false, startCheck: vi.fn(), reload: vi.fn() }} network={{ nodes: new Map(), error: "", busy: false, now: Date.now(), run: vi.fn(async () => true) }} disabled={false} onNetwork={vi.fn()} onPause={vi.fn()} onRetire={vi.fn()} />));
  const rows = div.querySelectorAll("tr[data-node-id]");
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent).toContain("部分待核验");
  expect(div.querySelector('[aria-label="节点角色"]')).toBeNull();
  expect(div.querySelectorAll(".glivela-node-group")).toHaveLength(0);
  expect(div.querySelector(".gl-list-footer")?.textContent).toContain("共 1 台主机");
  expect(div.querySelector(".gl-list-footer")?.textContent).not.toContain("个角色实例");
  const node = rows[0].querySelector(".gl-node-name") as HTMLButtonElement;
  await act(async () => node.click());
  expect(node.getAttribute("aria-expanded")).toBe("true");
  expect(div.querySelector(".gl-overview-detail")?.textContent).not.toContain("同机入口与落地");
  const runtimes = div.querySelectorAll("[data-runtime-id]");
  expect(runtimes).toHaveLength(2);
  expect(runtimes[0].querySelector("h3")?.textContent).toContain("入口维护 · 已应用");
  expect(runtimes[1].querySelector("h3")?.textContent).toContain("出口与中转维护 · 待核验");
  await act(async () => node.click());
  expect(node.getAttribute("aria-expanded")).toBe("false");
  expect(div.querySelectorAll(".gl-overview-detail")).toHaveLength(0);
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
  await act(async () => root.render(<NodeWorkspace onEgressSaved={vi.fn(async () => {})} inventory={inventory} names={names} quality={{ results: { targets: [], checks: [] }, records: [], error: "", busy: false, startCheck: vi.fn(), reload: vi.fn() }} network={{ nodes: new Map(), error: "", busy: false, now: Date.now(), run: vi.fn(async () => true) }} disabled={false} onNetwork={vi.fn()} onPause={vi.fn()} onRetire={vi.fn()} />));
  // entry-sg + land-sg merge via verified endpoint.nodeId; distinct land-other stays separate even with the same display name
  const rows = div.querySelectorAll("tr[data-node-id]");
  expect(rows).toHaveLength(2);
  expect([...rows].map((r) => r.getAttribute("data-node-id")).sort()).toEqual(["land-other", "land-sg"]);

  // GlivelaControl subtitle uses the exact same physical-host grouping without role counts
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
   const op = String(url).split("/v1/admin/")[1];
   const payload = op === "business" ? inventory : op === "route-latencies" ? { latencies: [] } : op === "network-optimization" ? { nodes: [] } : op === "ip-quality" ? { targets: [], checks: [] } : { ok: true };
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
  await act(async () => button(header, "1 台待核验").click());
  expect(hostIds()).toEqual(["land-other"]);
  await act(async () => button(div.querySelector(".gl-node-overview")!, "清除筛选").click());
  expect(hostIds()).toEqual(["land-other", "land-sg"]);

  const diagnostics = div.querySelector(".gl-diag-triage")!;
  const nav = div.querySelector("nav")!;
  await act(async () => button(nav, "诊断").click());
  expect(diagnostics.textContent).toContain("临时停用节点角色：1 个");
  await act(async () => button(diagnostics, "未就绪节点角色：2 个（查看主机）").click());
  expect(hostIds()).toEqual(["land-other"]);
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
  await act(async () => root.render(<NodeWorkspace onEgressSaved={vi.fn(async () => {})} onRefresh={onRefresh} inventory={emptyInventory} names={new Map()} quality={{ results: { targets: [], checks: [] }, records: [], error: "", busy: false, startCheck: vi.fn(), reload: vi.fn() }} network={{ nodes: new Map(), error: "", busy: false, now: Date.now(), run: vi.fn(async () => true) }} disabled={false} onNetwork={vi.fn()} onPause={vi.fn()} onRetire={vi.fn()} />));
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
  await act(async () => root.render(<NodeWorkspace onEgressSaved={vi.fn(async () => {})} inventory={populated} names={hostNames(populated)} quality={{ results: { targets: [], checks: [] }, records: [], error: "", busy: false, startCheck: vi.fn(), reload: vi.fn() }} network={{ nodes: new Map(), error: "", busy: false, now: Date.now(), run: vi.fn(async () => true) }} disabled={false} onNetwork={vi.fn()} onPause={vi.fn()} onRetire={vi.fn()} />));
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

it("renders distinct state-specific guidance for empty, awaiting-handover, and storage-unverified non-owned states", async () => {
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
 const cases = [
  { state: "empty", mustContain: ["尚未初始化业务数据", "docs/fresh-install.md"], mustNotContain: ["等待完成离线数据接管"] },
  { state: "awaiting-handover", mustContain: ["等待完成离线数据接管", "tools/legacy-export/README.md"], mustNotContain: ["业务账本校验未通过"] },
  { state: "storage-unverified", mustContain: ["业务账本校验未通过", "docs/controller-ledger-storage.md"], mustNotContain: ["离线数据接管"] },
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
