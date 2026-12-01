import type { Inventory, Route } from "./control-types";
import { NodeLabel } from "./NodeLabel";
import { LatencyCell, type RouteLatency } from "./RouteLatency";
import { usePrivacy } from "./PrivacyContext";
import { isSuspensionActive } from "./control-format";
import {
  evaluateObservatorySample,
  findRelayPoolLegLatencies,
  formatSampleAge,
  landingGroupPathSamples,
  type TwoHopLatencyIndex,
} from "./relay-pool-model";

const probeStatus = {
  healthy: { label: "探活通过", tone: "good" },
  unhealthy: { label: "探活失败", tone: "bad" },
  stale: { label: "结果已过期", tone: "muted" },
  "no-sample": { label: "暂无探活结果", tone: "muted" },
} as const;

export function LandingGroupPathDetails({
  inventory, route, latencies, latencyIndex, now, latencyFailed, nodeName, regions,
}: {
  inventory: Inventory;
  route: Route;
  latencies: Map<string, RouteLatency>;
  latencyIndex: TwoHopLatencyIndex;
  now: number;
  latencyFailed: boolean;
  nodeName: (id: string) => string;
  regions?: Map<string, string>;
}) {
  const privacy = usePrivacy();
  const binding = route.landingGroup;
  if (!binding?.active) return null;

  const pool = inventory.relayPools?.find((item) => item.id === route.relayPoolId);
  const relays = new Map(pool?.members.map((member) => [member.nodeId, member]));
  const entry = inventory.runtimes.find((item) => item.id === route.entryId);
  const paused = (id: string) => isSuspensionActive(inventory.availability?.nodes[id], now);
  const entryPaused = paused(route.entryId);
  const legs = [
    { groupId: binding.primaryGroupId, readyIds: binding.primaryReadyIds, label: route.ipv4EgressId ? "IPv6" : "落地组" },
    { groupId: binding.ipv4GroupId, readyIds: binding.ipv4ReadyIds, label: "IPv4" },
  ];

  return <>
    <h3>落地组探活</h3>
    {!binding.applied ? <p className="gl-secondary">入口配置待确认。</p> : null}
    {legs.filter((leg) => leg.groupId).map(({ groupId, readyIds, label }) => {
      const group = inventory.landingGroups?.find((item) => item.id === groupId);
      if (!group) return <p key={groupId} className="gl-secondary">{label} · 暂无落地组资料</p>;

      const samplesByMember = new Map<string, NonNullable<Inventory["observatoryPaths"]>>();
      for (const sample of landingGroupPathSamples(inventory.observatoryPaths, route, group)) {
        const samples = samplesByMember.get(sample.egressId);
        if (samples) samples.push(sample);
        else samplesByMember.set(sample.egressId, [sample]);
      }
      const ready = new Set(binding.applied ? readyIds : []);
      const primary = group.members[0];
      const readyCount = group.members.filter((member) => ready.has(member.nodeId)).length;
      return <section key={group.id} className="gl-context-details">
        <h4>{label === "落地组" ? "" : `${label} · `}{privacy.landingGroupName(group.id, group.name)}</h4>
        {route.enabled && readyCount > 0 && primary && !ready.has(primary.nodeId) ? (
          <p className="gl-status" data-tone="warning">主用暂无可用路径，备用可用</p>
        ) : null}
        {group.members.length === 0 ? <p className="gl-secondary">落地组为空。</p> : null}
        <ol className="gl-route-pool-paths">
          {group.members.map((member, index) => {
            const samples = samplesByMember.get(member.nodeId) ?? [];
            const memberPaused = paused(member.nodeId);
            return <li key={member.nodeId} className="gl-route-pool-path-item">
              <div className="gl-route-pool-path-head">
                <strong><NodeLabel name={nodeName(member.nodeId)} regionCode={regions?.get(member.nodeId)} /></strong>
                <span className="gl-secondary">{index === 0 ? "配置主用" : "备用"}</span>
              </div>
              {samples.length === 0 ? <p className="gl-secondary">暂无探活结果</p> : null}
              {samples.map((sample) => {
                // Landing-group readiness on the controller expires after one minute.
                const telemetry = evaluateObservatorySample(sample, route.entryId, undefined, now);
                const relay = relays.get(sample.relayNodeId);
                const inactiveStatus = !route.enabled ? "线路已停用"
                  : entryPaused || memberPaused || (relay && (relay.nodeSuspended || paused(relay.nodeId))) ? "节点已暂停"
                  : relay?.drained ? "中转已排空" : undefined;
                const { label: probeLabel, tone } = probeStatus[telemetry.state];
                const segment = relay?.runtimeReady && !inactiveStatus ? findRelayPoolLegLatencies(
                  latencies, { ...route, egressId: member.nodeId, landingAddress: undefined },
                  relay, inventory.entryRelayConfigs, latencyIndex, entry,
                ) : undefined;
                return <div key={sample.outboundTag} className="gl-route-pool-legs">
                  <div className="gl-route-pool-path-head">
                    <span>{sample.relayNodeId ? <>经 <NodeLabel name={nodeName(sample.relayNodeId)} regionCode={regions?.get(sample.relayNodeId)} /></> : "入口直达"}</span>
                    <span className="gl-status" data-tone={inactiveStatus ? "muted" : tone}>
                      {inactiveStatus ?? probeLabel}{!inactiveStatus && telemetry.state === "healthy" && telemetry.delayMs != null ? ` · ${telemetry.delayMs} ms` : ""}
                    </span>
                  </div>
                  {!inactiveStatus && telemetry.sampledAt ? <small className="gl-route-meta">端到端 · {formatSampleAge(telemetry.sampledAt, now)}</small> : null}
                  {!inactiveStatus && telemetry.state === "unhealthy" && telemetry.lastErrorReason ? (
                    <details className="gl-context-details">
                      <summary>失败详情</summary>
                      <p>{privacy.sanitizeMessage(telemetry.lastErrorReason)}</p>
                    </details>
                  ) : null}
                  {segment?.leg1 ? (
                    <div className="gl-route-pool-leg-row">
                      <span>入口 → 中转 TCP</span>
                      <LatencyCell value={segment.leg1} now={now} failed={latencyFailed} title="入口到中转的 TCP 建连检测" />
                    </div>
                  ) : null}
                  {segment?.leg2 ? (
                    <div className="gl-route-pool-leg-row">
                      <span>中转 → 落地 TCP</span>
                      <LatencyCell value={segment.leg2} now={now} failed={latencyFailed} title="中转到落地成员的 TCP 建连检测" />
                    </div>
                  ) : null}
                </div>;
              })}
            </li>;
          })}
        </ol>
      </section>;
    })}
    <details className="gl-context-details">
      <summary>探活说明</summary>
      <p>主备表示配置顺序。当前选路尚未上报。端到端探活和节点间 TCP 检测分别采样。</p>
    </details>
  </>;
}
