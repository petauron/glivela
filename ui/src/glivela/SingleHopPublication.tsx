import type { Account, Inventory } from "./control-types";
import { isSuspensionActive, used } from "./control-format";
import type { SubscriptionOrderItem } from "./route-delivery";

export function singleHopPublication(items: readonly SubscriptionOrderItem[] | undefined) {
  const publishedEntries = new Map<string, Set<string>>();
  let complete = items !== undefined;
  for (const item of items ?? []) {
    if (item.kind !== "native") continue;
    if (!item.entryId) {
      complete = false;
      continue;
    }
    const protocol = item.protocol === "vless-reality" || item.protocol === "vless"
      ? "VLESS" : item.protocol === "hysteria2" ? "Hysteria2" : item.protocol;
    const protocols = publishedEntries.get(item.entryId) ?? new Set<string>();
    if (protocol) protocols.add(protocol);
    publishedEntries.set(item.entryId, protocols);
  }
  return { publishedEntries, complete };
}

export function SingleHopPublishStatus({ inventory, account, entryId, publication, now }: {
  inventory: Inventory;
  account: Account;
  entryId: string;
  publication: ReturnType<typeof singleHopPublication>;
  now: number;
}) {
  const protocols = publication.publishedEntries.get(entryId);
  if (protocols) {
    return <span className="gl-status" data-tone="good">可发布{protocols.size ? ` · ${[...protocols].join(" / ")}` : ""}</span>;
  }
  if (!publication.complete) {
    return <span className="gl-status" data-tone="muted">发布状态待确认</span>;
  }
  const { plan } = account.account;
  const expiry = Number(plan.expiryTime);
  const limit = BigInt(plan.totalBytes || "0");
  let reason = "";
  if (!plan.enabled) {
    reason = "账户已停用";
  } else if (expiry > 0 && expiry <= now) {
    reason = "账户已到期";
  } else if (limit > 0n && BigInt(used(account)) >= limit) {
    reason = "账户用量已达上限";
  } else if (isSuspensionActive(inventory.availability?.nodes[entryId], now)) {
    reason = "入口临时停用";
  } else if (inventory.routes.some((route) =>
    route.accountId === account.account.id && route.entryId === entryId &&
    route.enabled && route.hideNative && route.state !== "policy-disabled" && route.state !== "disabled",
  )) {
    reason = "有关联转发设置了隐藏单跳 VLESS";
  }
  return (
    <span>
      <span className="gl-status" data-tone="warning">未列入订阅</span>
      {reason ? <small className="gl-secondary"> · {reason}</small> : null}
    </span>
  );
}
