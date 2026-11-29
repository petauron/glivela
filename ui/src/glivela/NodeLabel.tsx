import { displayRegionFlag } from "@/lib/regions";
import { RegionFlag } from "@/views/RegionFlag";

export function NodeLabel({
  name,
  regionCode,
  className,
}: {
  name: string;
  regionCode?: string;
  className?: string;
}) {
  const flag = displayRegionFlag(regionCode);
  if (!flag) return <>{name}</>;
  return (
    <span className={className ? `gl-node-label ${className}` : "gl-node-label"}>
      <RegionFlag code={regionCode} language="zh-CN" />{" "}
      <span className="gl-node-label-text">{name}</span>
    </span>
  );
}
