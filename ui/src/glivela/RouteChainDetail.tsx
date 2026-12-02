import { Globe } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NodeLabel } from "./NodeLabel";
import type { RouteLatency } from "./RouteLatency";
import type { Route, RouteCumulativeTraffic } from "./control-types";
import {
  evaluateTwoHopLatencyState,
  formatSampleAge,
  formatTrafficRate,
  usesLandingGroup,
  type FullPathStatus,
  type RouteLiveTraffic,
  type RouteOverviewPooledRouteItem,
  type TopologyTwoHopEdge,
} from "./relay-pool-model";

type Tone = "good" | "warning" | "bad" | "muted";

const DECIMAL_UINT_RE = /^\d+$/;
const KIB = 1024n;
const MIB = 1024n * 1024n;
const GIB = 1024n * 1024n * 1024n;
const TIB = 1024n * 1024n * 1024n * 1024n;

function formatScaledUnit(bytes: bigint, unit: bigint, suffix: string): string {
  // Compute scaled integer with 2 decimal places using BigInt to avoid losing precision on 64-bit counters.
  const hundredths = (bytes * 100n + unit / 2n) / unit;
  const whole = hundredths / 100n;
  const frac = Number(hundredths % 100n);
  if (whole >= 100n) {
    const tenths = (bytes * 10n + unit / 2n) / unit;
    return `${tenths / 10n}.${Number(tenths % 10n)} ${suffix}`;
  }
  return `${whole}.${String(frac).padStart(2, "0")} ${suffix}`;
}

export function formatBytesCompact(value: string | undefined): string {
  if (!value) return "0 B";
  const trimmed = value.trim();
  if (!DECIMAL_UINT_RE.test(trimmed)) return "0 B";
  const bytes = BigInt(trimmed);
  if (bytes < KIB) return `${bytes} B`;
  if (bytes < MIB) return formatScaledUnit(bytes, KIB, "KB");
  if (bytes < GIB) return formatScaledUnit(bytes, MIB, "MB");
  if (bytes < TIB) return formatScaledUnit(bytes, GIB, "GB");
  return formatScaledUnit(bytes, TIB, "TB");
}

export function formatCompactLatencyMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms > 0 && ms < 0.1) return "<0.1ms";
  if (ms > 0 && ms < 0.95) return `${ms.toFixed(1)}ms`;
  return `${Math.round(ms)}ms`;
}

export function formatTransportKindLabel(
  route: Pick<Route, "transportKind" | "ipv4TransportKind" | "relayPoolId" | "port" | "ipv4Port" | "landingGroup">,
  options?: { isIpv4Split?: boolean },
): string {
  const isIpv4Split = Boolean(options?.isIpv4Split);
  const kind = isIpv4Split ? route.ipv4TransportKind : route.transportKind;
  switch (kind) {
    case "relay-pool-eih":
    case "landing-group-eih":
    case "ss2022-eih":
      return "SS2022 EIH";
    case "lan-ss2022":
      return "内网 SS2022";
    case "ipv6-ss2022":
      return "IPv6 SS2022";
    case "public-ss2022":
      return "SS2022 公网";
    case "ss2022":
      return "SS2022";
    case "socks":
      return "SOCKS";
    default: {
      const legPort = isIpv4Split ? (route.ipv4Port ?? 0) : route.port;
      const legUsesLandingGroup = isIpv4Split
        ? Boolean(route.landingGroup?.active && route.landingGroup.ipv4GroupId)
        : Boolean(route.landingGroup?.active && route.landingGroup.primaryGroupId);
      if ((!isIpv4Split && route.relayPoolId) || legUsesLandingGroup || legPort === 24000) {
        return "SS2022 EIH";
      }
      return "SS2022 直转";
    }
  }
}

export function formatTrafficActivityAge(lastActiveAt: string | undefined, now: number): string {
  if (!lastActiveAt || lastActiveAt.startsWith("0001-")) return "";
  const at = Date.parse(lastActiveAt);
  if (!Number.isFinite(at)) return "";
  const sec = Math.max(0, Math.round((now - at) / 1000));
  if (sec < 10) return "刚刚有流量";
  if (sec < 60) return `${sec}秒前有流量`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}分钟前有流量`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}小时前有流量`;
  return `${Math.floor(hours / 24)}天前有流量`;
}

export function formatCumulativeTrafficText(cumulative?: RouteCumulativeTraffic): string | null {
  if (!cumulative) return null;
  return `↑ ${formatBytesCompact(cumulative.uploadBytes)} ↓ ${formatBytesCompact(cumulative.downloadBytes)}`;
}

function summarizeRecentLatencyHistory(latency?: RouteLatency): string | null {
  const history = latency?.history;
  if (!history || history.length < 2) return null;
  const delays: number[] = [];
  let failed = 0;
  for (const sample of history) {
    if (sample.latencyMs != null && Number.isFinite(sample.latencyMs)) {
      delays.push(sample.latencyMs);
    } else {
      failed += 1;
    }
  }
  if (delays.length === 0) return null;
  const minMs = Math.min(...delays);
  const maxMs = Math.max(...delays);
  const range =
    formatCompactLatencyMs(minMs) === formatCompactLatencyMs(maxMs)
      ? formatCompactLatencyMs(minMs)
      : `${formatCompactLatencyMs(minMs)}–${formatCompactLatencyMs(maxMs)}`;
  const failPct = Math.round((failed / history.length) * 100);
  return `近${history.length}轮 ${range}${failPct > 0 ? ` · ${failPct}% 失败` : ""}`;
}

export function formatLegLatencyPill(
  latency: RouteLatency | undefined,
  now: number,
  latencyFailed: boolean,
): { text: string; tone: Tone } | null {
  if (!latency) return null;
  const state = evaluateTwoHopLatencyState(latency, now, latencyFailed);
  if (state === "ready" && latency.latencyMs != null) {
    return { text: formatCompactLatencyMs(latency.latencyMs), tone: "good" };
  }
  if (state === "slow" && latency.latencyMs != null) {
    return { text: formatCompactLatencyMs(latency.latencyMs), tone: "warning" };
  }
  if (state === "unreachable") {
    return { text: "不通", tone: "bad" };
  }
  if (state === "stale" && latency.latencyMs != null) {
    return { text: `${formatCompactLatencyMs(latency.latencyMs)} 过期`, tone: "muted" };
  }
  return null;
}

function HopSegment({
  label,
  latency,
  title,
}: {
  label: string;
  latency?: { text: string; tone: Tone } | null;
  title?: string;
}) {
  return (
    <span className="gl-chain-seg" title={title}>
      <span className="gl-chain-seg-line" aria-hidden="true" />
      <span className="gl-chain-seg-label">{label}</span>
      {latency ? (
        <span className="gl-chain-seg-ms" data-tone={latency.tone}>
          {latency.text}
        </span>
      ) : null}
      <span className="gl-chain-seg-arrow" aria-hidden="true">→</span>
    </span>
  );
}

export function RouteChainMetrics({
  cumulative,
  liveTraffic,
  accountLabel,
  isIpv4Split = false,
  now,
}: {
  cumulative?: RouteCumulativeTraffic;
  liveTraffic?: RouteLiveTraffic;
  accountLabel?: string;
  isIpv4Split?: boolean;
  now: number;
}) {
  const showLive = Boolean(liveTraffic && liveTraffic.state !== "unavailable");
  const isActive = liveTraffic?.state === "active";
  const activityAge = formatTrafficActivityAge(cumulative?.lastActiveAt, now);
  const showActivity = Boolean(accountLabel && (isActive || activityAge || cumulative || showLive));

  if (!cumulative && !showLive && !showActivity) return null;

  const wholeRouteNote = isIpv4Split ? "（整线）" : "";

  return (
    <div className="gl-chain-metrics" data-state={liveTraffic?.state ?? "idle"}>
      <div className="gl-chain-traffic-group">
        {cumulative ? (
          <span className="gl-chain-metric-block" data-metric="cumulative">
            <span className="gl-chain-metric-label">周期累计{wholeRouteNote}</span>
            <span className="gl-chain-up">↑ {formatBytesCompact(cumulative.uploadBytes)}</span>
            <span className="gl-chain-down">↓ {formatBytesCompact(cumulative.downloadBytes)}</span>
          </span>
        ) : null}
        {showLive && liveTraffic ? (
          <span className="gl-chain-metric-block" data-metric="live">
            <span className="gl-chain-metric-label">实时速率{wholeRouteNote}</span>
            {liveTraffic.state === "active" ? (
              <>
                <span className="gl-chain-up">↑ {formatTrafficRate(liveTraffic.uploadBytesPerSec)}</span>
                <span className="gl-chain-down">↓ {formatTrafficRate(liveTraffic.downloadBytesPerSec)}</span>
              </>
            ) : liveTraffic.state === "idle" ? (
              <span className="gl-chain-idle">空闲（0 B/s）</span>
            ) : liveTraffic.state === "waiting" ? (
              <span className="gl-chain-idle">等待采样</span>
            ) : (
              <span className="gl-chain-idle">采样过期</span>
            )}
          </span>
        ) : null}
      </div>
      {showActivity ? (
        <span className="gl-chain-activity" data-active={isActive || undefined}>
          <span className="gl-chain-activity-dot" data-tone={isActive ? "good" : "muted"} aria-hidden="true" />
          <span>
            账号：<strong>{accountLabel}</strong>
          </span>
          {isActive ? (
            <span className="gl-chain-activity-age">（活跃）</span>
          ) : activityAge ? (
            <span className="gl-chain-activity-age">（{activityAge}）</span>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

function pooledCandidateEndToEnd(
  path: FullPathStatus,
  routeState: RouteOverviewPooledRouteItem["state"],
  now: number,
): { text: string; tone: Tone } {
  if (routeState === "disabled" || !path.desiredRouteEnabled) return { text: "已停用", tone: "muted" };
  if (routeState === "temporarily-suspended") return { text: "临时暂停", tone: "warning" };
  if (routeState === "policy-disabled") return { text: "策略停用", tone: "warning" };
  if (routeState === "unverified") return { text: "待节点确认", tone: "warning" };
  if (path.telemetry.state === "healthy" && path.telemetry.delayMs != null) {
    return { text: `候选路径端到端 ${formatCompactLatencyMs(path.telemetry.delayMs)}`, tone: "good" };
  }
  if (path.telemetry.state === "unhealthy") return { text: "探活失败", tone: "bad" };
  if (path.telemetry.state === "stale") {
    return {
      text: path.telemetry.sampledAt ? `探活过期 · ${formatSampleAge(path.telemetry.sampledAt, now)}` : "探活过期",
      tone: "warning",
    };
  }
  return { text: "暂无探活", tone: "muted" };
}

export function PooledRouteChainCard({
  item,
  status,
  qualifier,
  accountLabel,
  liveTraffic,
  nodeName,
  regions,
  now,
  latencyFailed,
  onOpenRouteDetail,
}: {
  item: RouteOverviewPooledRouteItem;
  status: { text: string; tone: Tone };
  qualifier?: string;
  accountLabel?: string;
  liveTraffic?: RouteLiveTraffic;
  nodeName: (id: string) => string;
  regions?: Map<string, string>;
  now: number;
  latencyFailed: boolean;
  onOpenRouteDetail?: (route: Route, landingId?: string) => void;
}) {
  const transportLabel = formatTransportKindLabel(item.route);
  const showActiveTelemetry =
    item.state !== "disabled" &&
    item.state !== "policy-disabled" &&
    item.state !== "temporarily-suspended" &&
    item.state !== "blocked" &&
    item.state !== "unverified";
  const healthyAdmitted = showActiveTelemetry
    ? item.admittedPaths.filter(
        (path) => path.telemetry.state === "healthy" && path.telemetry.delayMs != null,
      )
    : [];
  const bestPathId =
    healthyAdmitted.length > 0
      ? healthyAdmitted.reduce((best, curr) =>
          (curr.telemetry.delayMs ?? Number.POSITIVE_INFINITY) <
          (best.telemetry.delayMs ?? Number.POSITIVE_INFINITY)
            ? curr
            : best,
        ).id
      : undefined;

  return (
    <li className="gl-overview-route-row gl-chain-card" data-route-id={item.route.id} data-chain-kind="pooled">
      <div className="gl-chain-head">
        <div className="gl-chain-badges">
          {item.route.name ? <strong className="gl-chain-route-title">{item.route.name}</strong> : null}
          <span className="gl-chain-badge" data-kind="protocol">VLESS / REALITY</span>
          <span className="gl-chain-badge" data-kind="transport">{transportLabel}</span>
          {item.route.port > 0 ? <span className="gl-chain-badge" data-kind="meta">:{item.route.port}</span> : null}
          {item.route.udp ? <span className="gl-chain-badge" data-kind="meta">UDP</span> : null}
          {qualifier ? <small className="gl-chain-qualifier">{qualifier}</small> : null}
        </div>
        <div className="gl-overview-route-metric">
          <span className="gl-status" data-tone={status.tone}>
            {status.text}
          </span>
          {onOpenRouteDetail && (item.state === "blocked" || item.state === "unverified" || item.state === "unhealthy") ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              aria-label={`查看 ${item.entryName} → ${item.landingName} 线路详情`}
              onClick={() => onOpenRouteDetail(item.route, item.landingId)}
            >
              查看线路详情
            </Button>
          ) : null}
        </div>
      </div>

      <div className="gl-chain-paths">
        {item.admittedPaths.length > 0 ? (
          item.admittedPaths.map((path, index) => {
            const isPrimary = bestPathId ? path.id === bestPathId : index === 0;
            const leg1 = showActiveTelemetry ? formatLegLatencyPill(path.leg1Latency, now, latencyFailed) : null;
            const leg2 = showActiveTelemetry ? formatLegLatencyPill(path.leg2Latency, now, latencyFailed) : null;
            const e2e = pooledCandidateEndToEnd(path, item.state, now);
            return (
              <div
                key={path.id}
                className="gl-chain-flow-row"
                data-primary={isPrimary || undefined}
                data-standby={!isPrimary && item.admittedPaths.length > 1 ? "true" : undefined}
              >
                <div className="gl-chain-flow">
                  <span className="gl-chain-client">
                    {isPrimary ? "客户端" : `候选 #${path.memberOrder}`}
                  </span>
                  <span className="gl-chain-short-arrow" aria-hidden="true">→</span>
                  <span className="gl-chain-hop">
                    <NodeLabel name={item.entryName} regionCode={regions?.get(item.entryId)} />
                  </span>
                  <HopSegment
                    label={transportLabel}
                    latency={leg1}
                    title="第一跳（入口到中转 24000）TCP 建连延迟"
                  />
                  <span className="gl-chain-hop" data-role="relay" data-preferred={bestPathId === path.id || undefined}>
                    <span className="gl-chain-hop-prefix">候选：</span>
                    <NodeLabel name={nodeName(path.relayNodeId)} regionCode={regions?.get(path.relayNodeId)} />
                    {bestPathId === path.id && item.admittedPaths.length > 1 ? (
                      <span className="gl-chain-star" title="当前端到端延迟最低">★</span>
                    ) : null}
                  </span>
                  <HopSegment
                    label={transportLabel}
                    latency={leg2}
                    title="第二跳（中转到落地 24000）TCP 建连延迟"
                  />
                  <span className="gl-chain-hop" data-role="landing">
                    <NodeLabel name={item.landingName} regionCode={regions?.get(item.landingId)} />
                  </span>
                  <span className="gl-chain-short-arrow" aria-hidden="true">⇒</span>
                  <Globe className="gl-chain-globe" aria-hidden="true" />
                </div>
                <span className="gl-chain-path-tail" data-tone={e2e.tone}>
                  {e2e.text}
                </span>
              </div>
            );
          })
        ) : (() => {
          const isBlocked = item.state === "blocked";
          const emptyRelayLabel = isBlocked
            ? "无可用中转候选"
            : item.state === "disabled"
              ? "线路已停用"
              : item.state === "policy-disabled"
                ? "策略停用"
                : item.state === "temporarily-suspended"
                  ? "临时暂停"
                  : item.state === "unverified"
                    ? "待节点确认"
                    : "中转池";
          return (
            <div
              className="gl-chain-flow-row"
              data-blocked={isBlocked || undefined}
              data-standby={!isBlocked || undefined}
            >
              <div className="gl-chain-flow">
                <span className="gl-chain-client">客户端</span>
                <span className="gl-chain-short-arrow" aria-hidden="true">→</span>
                <span className="gl-chain-hop">
                  <NodeLabel name={item.entryName} regionCode={regions?.get(item.entryId)} />
                </span>
                <span className="gl-chain-short-arrow" aria-hidden="true">→</span>
                <span className="gl-chain-hop" data-blocked={isBlocked || undefined}>
                  {emptyRelayLabel}
                </span>
                <span className="gl-chain-short-arrow" aria-hidden="true">→</span>
                <span className="gl-chain-hop" data-role="landing">
                  <NodeLabel name={item.landingName} regionCode={regions?.get(item.landingId)} />
                </span>
              </div>
            </div>
          );
        })()}
      </div>

      <RouteChainMetrics
        cumulative={item.route.cumulativeTraffic}
        liveTraffic={liveTraffic}
        accountLabel={accountLabel}
        isIpv4Split={Boolean(item.route.ipv4EgressId)}
        now={now}
      />
    </li>
  );
}

export function DirectRouteChainCard({
  edge,
  entryName,
  landingName,
  status,
  qualifier,
  accountLabel,
  liveTraffic,
  regions,
  now,
  latencyFailed,
  onOpenRouteDetail,
}: {
  edge: TopologyTwoHopEdge;
  entryName: string;
  landingName: string;
  status: { text: string; tone: Tone; showSampleAge: boolean };
  qualifier?: string;
  accountLabel?: string;
  liveTraffic?: RouteLiveTraffic;
  regions?: Map<string, string>;
  now: number;
  latencyFailed: boolean;
  onOpenRouteDetail?: (route: Route, landingId?: string) => void;
}) {
  const transportLabel = formatTransportKindLabel(edge.route, { isIpv4Split: edge.isIpv4Split });
  const edgePort = edge.isIpv4Split ? (edge.route.ipv4Port ?? 0) : edge.route.port;
  const legLatency =
    !status.showSampleAge || usesLandingGroup(edge.route, edge.landingId)
      ? null
      : formatLegLatencyPill(edge.latency, now, latencyFailed);
  const historySummary =
    status.showSampleAge && !usesLandingGroup(edge.route, edge.landingId)
      ? summarizeRecentLatencyHistory(edge.latency)
      : null;

  return (
    <li className="gl-overview-route-row gl-chain-card" data-route-id={edge.route.id} data-chain-kind="direct">
      <div className="gl-chain-head">
        <div className="gl-chain-badges">
          {edge.route.name ? <strong className="gl-chain-route-title">{edge.route.name}</strong> : null}
          <span className="gl-chain-badge" data-kind="protocol">VLESS / REALITY</span>
          <span className="gl-chain-badge" data-kind="transport">{transportLabel}</span>
          {edgePort > 0 ? <span className="gl-chain-badge" data-kind="meta">:{edgePort}</span> : null}
          {edge.route.udp ? <span className="gl-chain-badge" data-kind="meta">UDP</span> : null}
          {edge.isIpv4Split ? <span className="gl-chain-badge" data-kind="split">IPv4 分流</span> : null}
          {qualifier ? <small className="gl-chain-qualifier">{qualifier}</small> : null}
        </div>
        <div className="gl-overview-route-metric">
          <span className="gl-status" data-tone={status.tone}>
            {status.text}
          </span>
          {status.showSampleAge && edge.checkedAt ? (
            <small title={`样本时间：${new Date(edge.checkedAt).toLocaleString()}`}>
              {formatSampleAge(edge.checkedAt, now)}
            </small>
          ) : null}
          {onOpenRouteDetail ? (
            <Button type="button" variant="link" size="sm"
              aria-label={`查看 ${entryName} → ${landingName}${qualifier ? `（${qualifier}）` : ""} 线路详情`}
              onClick={() => onOpenRouteDetail(edge.route, edge.landingId)}>
              查看线路详情
            </Button>
          ) : null}
        </div>
      </div>

      <div className="gl-chain-paths">
        <div className="gl-chain-flow-row" data-primary="true">
          <div className="gl-chain-flow">
            <span className="gl-chain-client">客户端</span>
            <span className="gl-chain-short-arrow" aria-hidden="true">→</span>
            <span className="gl-chain-hop">
              <NodeLabel name={entryName} regionCode={regions?.get(edge.entryId)} />
            </span>
            <HopSegment
              label={transportLabel}
              latency={legLatency}
              title="入口到落地 TCP 建连延迟"
            />
            <span className="gl-chain-hop" data-role="landing">
              <NodeLabel name={landingName} regionCode={regions?.get(edge.landingId)} />
            </span>
            <span className="gl-chain-short-arrow" aria-hidden="true">⇒</span>
            <Globe className="gl-chain-globe" aria-hidden="true" />
          </div>
          {historySummary ? <span className="gl-chain-path-tail">{historySummary}</span> : null}
        </div>
      </div>

      <RouteChainMetrics
        cumulative={edge.route.cumulativeTraffic}
        liveTraffic={liveTraffic}
        accountLabel={accountLabel}
        isIpv4Split={Boolean(edge.route.ipv4EgressId)}
        now={now}
      />
    </li>
  );
}
