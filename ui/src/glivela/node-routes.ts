import type { Inventory, Runtime } from "./control-types";

export type RouteListRequest = { seq: number; filter: "all" | "attention"; hostId?: string };

// A host can own several runtime identities. Only route configurations refer to
// those identities. An account's native entry authorization is a separate item.
export function relatedRoutesForHost(inventory: Inventory, runtimes: readonly Runtime[]) {
  const ids = new Set(runtimes.map((runtime) => runtime.id));
  const poolMembers = new Map((inventory.relayPools ?? []).map((pool) =>
    [pool.id, pool.members.filter((member) => ids.has(member.nodeId))],
  ));
  const landingMembers = new Map((inventory.landingGroups ?? []).map((group) =>
    [group.id, group.members.filter((member) => ids.has(member.nodeId))],
  ));
  const related = new Map<string, string[]>();
  for (const route of inventory.routes) {
    const roles = new Set<string>();
    if (ids.has(route.entryId)) roles.add("入口");
    if (route.relayId && ids.has(route.relayId)) roles.add("固定中转");
    for (const member of poolMembers.get(route.relayPoolId ?? "") ?? []) {
      const status = member.drained ? "已排空" : route.activeRelayIds?.includes(member.nodeId) ? "已准入" : "配置候选";
      roles.add(`中转池成员（${status}）`);
    }
    for (const member of poolMembers.get(route.pendingRelayPoolId ?? "") ?? []) {
      roles.add(member.drained ? "待切换中转池成员（已排空）" : "待切换中转池成员");
    }
    const binding = route.landingGroup;
    const addLanding = (leg: string, fixedId?: string, groupId?: string, readyIds?: string[]) => {
      if (!fixedId) return;
      if (ids.has(fixedId)) {
        const fixedCutoverComplete = binding?.fixedTransportRetired || binding?.applied;
        const fixedStatus = binding?.active && groupId
          ? fixedCutoverComplete ? "（历史配置）" : "（切换待应用）"
          : "";
        roles.add(`${leg}固定出口${fixedStatus}`);
      }
      if (!groupId) return;
      for (const member of landingMembers.get(groupId) ?? []) {
        const status = !binding?.active ? "待切换" : readyIds?.includes(member.nodeId) ? "路径可用" : "配置候选";
        roles.add(`${leg}落地组成员（${status}）`);
      }
    };
    addLanding("主", route.egressId, binding?.primaryGroupId, binding?.primaryReadyIds);
    addLanding("IPv4 ", route.ipv4EgressId, binding?.ipv4GroupId, binding?.ipv4ReadyIds);
    if (roles.size > 0) related.set(route.id, [...roles]);
  }
  return related;
}
