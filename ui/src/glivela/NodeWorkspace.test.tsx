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
  expect(div.querySelector(".gl-list-footer")?.textContent).toContain("共 1 个节点");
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
  endpoints: [{ id: "ep-sg", entryId: "entry-sg", nodeId: "land-sg", name: "Same Name Host", retired: false }],
  nodes: [
   { id: "land-sg", name: "Same Name Host" },
   { id: "land-other", name: "Same Name Host" },
  ],
  routes: [],
  runtimes: [
   { id: "entry-sg", role: "entry", revision: "2", runtimeReady: true, reportedAt: "", peers: [] },
   { id: "land-sg", role: "landing", revision: "2", runtimeReady: true, reportedAt: "", peers: [] },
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
  expect(div.textContent).toContain("2 个节点 · 1 个已应用 · 1 个待核验");
  expect(div.textContent).not.toContain("个角色");
 } finally { await act(async () => root.unmount()); div.remove(); vi.unstubAllGlobals(); }
});
