// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import type { EntryObservatoryPathView, Inventory, Route } from "./control-types";
import { LandingGroupPathDetails } from "./LandingGroupPathDetails";
import { degradedLandingGroups } from "./relay-pool-model";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps landing-group probes scoped to the route, leg and configured member", async () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const route: Route = {
    id: "route-a", entryId: "entry-a", accountId: "account-a", egressId: "primary", ipv4EgressId: "backup",
    enabled: true, hideNative: false, port: 24000, state: "verified",
    landingGroup: {
      revision: "1", active: true, applied: true,
      primaryGroupId: "group-v6", ipv4GroupId: "group-v4",
      primaryReadyIds: ["backup"], ipv4ReadyIds: [],
    },
  };
  const sample: EntryObservatoryPathView = {
    entryId: route.entryId, grantId: route.id, poolId: "group-v6", relayNodeId: "",
    egressId: "primary", outboundTag: "v6-primary", alive: false, delayMs: 0,
    lastErrorReason: "合成握手失败", sampledAt: new Date(now).toISOString(),
  };
  const primary = { nodeId: "primary", certificateId: "a".repeat(64) };
  const backup = { nodeId: "backup", certificateId: "b".repeat(64) };
  const inventory: Inventory = {
    accounts: [], endpoints: [], nodes: [], runtimes: [], state: "owned", routes: [route],
    landingGroups: [
      { id: "group-v6", name: "合成落地组一", revision: "1", members: [primary, backup], availableMemberIds: ["backup"] },
      { id: "group-v4", name: "合成落地组二", revision: "1", members: [backup, primary], availableMemberIds: ["backup"] },
    ],
    observatoryPaths: [
      sample,
      { ...sample, egressId: "backup", outboundTag: "v6-backup", alive: true, delayMs: 28 },
      { ...sample, poolId: "group-v4", egressId: "backup", outboundTag: "v4-backup", alive: true, delayMs: 58, sampledAt: new Date(now - 61_000).toISOString() },
      { ...sample, poolId: "group-v4", grantId: "unrelated-route", egressId: "primary", outboundTag: "other-route", alive: true, delayMs: 99 },
    ],
  };
  const div = document.createElement("div");
  const root = createRoot(div);
  try {
    await act(async () => root.render(
      <LandingGroupPathDetails
        inventory={inventory} route={route} nodeName={(id) => id} now={now}
        latencies={new Map()} latencyIndex={new Map()} latencyFailed={false}
      />,
    ));
    const [primaryLeg, splitLeg] = div.querySelectorAll("section");
    expect(primaryLeg.textContent).toContain("主用暂无可用路径，备用可用");
    expect(primaryLeg.textContent).toContain("合成握手失败");
    expect(primaryLeg.textContent).toContain("探活通过 · 28 ms");
    expect(splitLeg.textContent).toContain("结果已过期");
    expect(splitLeg.textContent).toContain("暂无探活结果");
    expect(splitLeg.textContent).not.toMatch(/28 ms|58 ms|99 ms/);
    const groups = new Map(inventory.landingGroups!.map((group) => [group.id, group]));
    const bothDegraded = { ...route, landingGroup: { ...route.landingGroup!, ipv4ReadyIds: ["primary"] } };
    expect(degradedLandingGroups(bothDegraded, groups).map(({ id }) => id)).toEqual(["group-v6", "group-v4"]);

    const suspendedInventory = {
      ...inventory,
      availability: { revision: "2", nodes: { primary: { reason: "合成维护", changedAt: sample.sampledAt } } },
      observatoryPaths: [{ ...sample, alive: true, delayMs: 22 }, ...inventory.observatoryPaths!.slice(1)],
    };
    await act(async () => root.render(
      <LandingGroupPathDetails
        inventory={suspendedInventory} route={route} nodeName={(id) => id} now={now}
        latencies={new Map()} latencyIndex={new Map()} latencyFailed={false}
      />,
    ));
    expect(primaryLeg.textContent).toContain("主用暂无可用路径，备用可用");
    expect(primaryLeg.textContent).toContain("节点已暂停");
    expect(primaryLeg.textContent).toContain("探活通过 · 28 ms");
    expect(primaryLeg.textContent).not.toContain("22 ms");
  } finally {
    await act(async () => root.unmount());
  }
});
