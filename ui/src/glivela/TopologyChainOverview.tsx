import {
  formatTrafficRate,
  type CorridorBlock,
  type CorridorExitCard,
  type CorridorPathEdge,
  type TopologySelection,
} from "./relay-pool-model";

type ChainSelection = Extract<TopologySelection, { kind: "landing" }>;

function chainStatus(exit: CorridorExitCard, path: CorridorPathEdge | undefined) {
  if (exit.blocked) return { text: "已阻断", tone: "bad" };
  if (exit.suspended) return { text: "已暂停", tone: "warning" };
  if (exit.tone === "muted") return { text: "已停用", tone: "muted" };
  if (!exit.ready) return { text: "未就绪", tone: "warning" };
  if (exit.tone === "warning" || path?.partial) {
    return { text: path?.flowEligible ? "部分可用" : "待核验", tone: "warning" };
  }
  return { text: "已就绪", tone: "good" };
}

function chainTraffic(path: CorridorPathEdge | undefined) {
  const traffic = path?.traffic;
  if (!traffic) return "暂无流量数据";
  switch (traffic.state) {
    case "active":
      return [
        traffic.uploadBytesPerSec > 0 ? `↑ ${formatTrafficRate(traffic.uploadBytesPerSec)}` : "",
        traffic.downloadBytesPerSec > 0 ? `↓ ${formatTrafficRate(traffic.downloadBytesPerSec)}` : "",
      ].filter(Boolean).join(" · ");
    case "idle":
      return "当前空闲";
    case "waiting":
      return "流量待采样";
    case "stale":
      return "流量采样过期";
    default:
      return "暂无流量数据";
  }
}

export function TopologyChainOverview({ corridors, selection, onSelect }: {
  corridors: readonly CorridorBlock[];
  selection: TopologySelection;
  onSelect: (target: ChainSelection) => void;
}) {
  return (
    <aside className="gl-corridor-overview" aria-label="链路一览">
      <h3>链路一览</h3>
      <ul>
        {corridors.flatMap((corridor) => corridor.exits.map((exit) => {
          const path = corridor.paths.find((edge) => edge.arrowEnd && edge.landingIds.includes(exit.landingId));
          const status = chainStatus(exit, path);
          const splitRouteCount = path?.traffic.unattributableRouteCount ?? 0;
          const label = corridor.hub ? `${corridor.hub.name} → ${exit.name}` : `双跳直达 → ${exit.name}`;
          const selected = selection?.kind === "landing"
            && selection.corridorId === corridor.id
            && selection.id === exit.landingId;
          return (
            <li key={exit.key}>
              <button
                type="button"
                className="gl-corridor-overview-row"
                aria-pressed={selected}
                onClick={() => onSelect({ kind: "landing", id: exit.landingId, corridorId: corridor.id })}
              >
                <span className="gl-corridor-overview-main">
                  <span className="gl-corridor-swatch-line" data-tone={path?.kind ?? exit.tone} aria-hidden="true" />
                  <strong>{label}</strong>
                  <span className="gl-status" data-tone={status.tone}>{status.text}</span>
                </span>
                <span className="gl-corridor-overview-metrics">
                  <span>{exit.routeIds.length} 条</span>
                  <span>{exit.latencyText ?? "暂无延迟采样"}</span>
                  {path?.traffic.state !== "unattributable" ? <span title="实时流量">{chainTraffic(path)}</span> : null}
                  {splitRouteCount > 0 ? <span>{splitRouteCount} 条分流按整线计量</span> : null}
                </span>
              </button>
            </li>
          );
        }))}
      </ul>
    </aside>
  );
}
