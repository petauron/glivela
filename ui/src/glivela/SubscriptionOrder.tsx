import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useControlRequest } from "./ControlAccess";
import type {
  SubscriptionOrderItem,
  SubscriptionOrderStatus,
  SubscriptionOrderView,
} from "./route-delivery";
import { usePrivacy } from "./PrivacyContext";

type Props = {
  accountId: string;
  active: boolean;
  disabled: boolean;
  refreshToken?: string;
  onDirtyChange: (dirty: boolean) => void;
  onStatusChange?: (status: SubscriptionOrderStatus) => void;
  save: (operation: string, body: unknown) => Promise<boolean>;
};

const kindLabel: Record<string, string> = { native: "单跳代理", route: "服务端转发" };
const sameOrder = (left: SubscriptionOrderItem[], right: SubscriptionOrderItem[]) =>
  left.length === right.length && left.every((item, index) => item.id === right[index].id);

export function SubscriptionOrderEditor({
  accountId,
  active,
  disabled,
  refreshToken = "",
  onDirtyChange,
  onStatusChange,
  save,
}: Props) {
  const privacy = usePrivacy();
  const request = useControlRequest();
  const [view, setView] = useState<SubscriptionOrderView>();
  const [draft, setDraft] = useState<SubscriptionOrderItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [staleDueToDraft, setStaleDueToDraft] = useState(false);
  const [announcement, setAnnouncement] = useState<{ item: SubscriptionOrderItem; position: number } | null>(null);

  const mounted = useRef(true);
  const lastLoadedKey = useRef("");
  const activeController = useRef<AbortController | null>(null);
  const loadSeq = useRef(0);
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  const changed = !!view && !sameOrder(draft, view.items);
  const changedRef = useRef(changed);
  changedRef.current = changed;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeController.current?.abort();
      activeController.current = null;
    };
  }, []);

  const syncKey = `${accountId}|${refreshToken}`;

  // Single owner of AbortController lifecycle: every new request cancels only the previous request,
  // passes a fresh non-aborted signal to request(), and checks seq + signal before committing state.
  const startLoad = useCallback(
    (forceKey: string): { controller: AbortController; promise: Promise<void> } => {
      activeController.current?.abort();
      const controller = new AbortController();
      activeController.current = controller;
      const seq = ++loadSeq.current;

      setLoading(true);
      setError("");

      const promise = (async () => {
        try {
          const result = await request<SubscriptionOrderView>(
            "subscription-order",
            { accountId },
            controller.signal,
          );
          if (controller.signal.aborted || !mounted.current || loadSeq.current !== seq) return;
          setView(result);
          setDraft(result.items);
          setStaleDueToDraft(false);
          lastLoadedKey.current = forceKey;
          setAnnouncement(null);
          onDirtyChange(false);
        } catch (failure) {
          if (!controller.signal.aborted && mounted.current && loadSeq.current === seq) {
            setError(failure instanceof Error ? failure.message : "订阅顺序读取失败。");
          }
        } finally {
          if (activeController.current === controller) activeController.current = null;
          if (!controller.signal.aborted && mounted.current && loadSeq.current === seq) {
            setLoading(false);
          }
        }
      })();

      return { controller, promise };
    },
    [accountId, onDirtyChange, request],
  );

  const reloadManual = useCallback(() => {
    void startLoad(syncKey).promise;
  }, [startLoad, syncKey]);

  // Auto-load on first activation AND whenever account revision / delivery token updates,
  // while preserving any unsaved sort draft (and aborting ONLY its own controller on cleanup).
  useEffect(() => {
    if (!active) return;
    if (lastLoadedKey.current === syncKey) return;
    if (lastLoadedKey.current !== "" && changedRef.current) {
      setStaleDueToDraft(true);
      return;
    }
    const { controller } = startLoad(syncKey);
    return () => {
      controller.abort();
      if (activeController.current === controller) activeController.current = null;
    };
  }, [active, startLoad, syncKey]);

  // Share the single subscription-order read state upward so AccountWorkspace never double-fetches.
  useEffect(() => {
    const phase: SubscriptionOrderStatus["phase"] = loading
      ? "loading"
      : error
        ? "error"
        : view
          ? "loaded"
          : "idle";
    onStatusChangeRef.current?.({
      accountId,
      phase,
      view,
      error: error || undefined,
      staleDueToDraft,
      reload: reloadManual,
    });
  }, [accountId, error, loading, reloadManual, staleDueToDraft, view]);

  const blocked = disabled || loading;
  const itemDisplayName = (item: SubscriptionOrderItem, index: number) => privacy.subscriptionItemName(item.name, index);
  const move = (index: number, direction: number) => {
    const nextIndex = index + direction;
    if (blocked || !view || nextIndex < 0 || nextIndex >= draft.length) return;
    const next = draft.slice();
    [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
    setDraft(next);
    onDirtyChange(!sameOrder(next, view.items));
    setAnnouncement({ item: draft[index], position: nextIndex });
  };
  const commit = async () => {
    if (blocked || !changed || !view) return;
    const saved = await save("subscription-order", {
      accountId,
      expectedRevision: view.revision,
      inventory: view.inventory,
      ids: draft.map((item) => item.id),
    });
    if (saved && mounted.current) await startLoad(syncKey).promise;
  };
  return (
    <section className="gl-subscription-order" aria-label="订阅排序">
      <h3>订阅排序</h3>
      <p>
        调整本账户代理顺序并保存，OpenClash 刷新订阅后生效。仅列出当前可发布代理；暂不可发布项保留已保存的位置。新增单跳代理排在现有单跳代理之后。首次添加单跳代理会排到最前，其他新增代理排在末尾。
      </p>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{privacy.sanitizeMessage(error)}</AlertDescription>
        </Alert>
      ) : null}
      {staleDueToDraft ? (
        <p role="status" className="gl-inline-error">
          已保留排序草稿；可发布清单尚未重新读取，请先保存顺序，或点击「重新读取并放弃更改」查看最新结果。
        </p>
      ) : null}
      {loading ? (
        <p role="status">正在读取订阅代理…</p>
      ) : view && !view.available ? (
        <p>暂无可排序的已发布代理，请核对账户和线路状态后重新读取。</p>
      ) : null}
      <ol className="gl-subscription-order-list" aria-label="OpenClash 代理顺序" aria-busy={loading}>
        {draft.map((item, index) => {
          const displayName = itemDisplayName(item, index);
          return (
          <li key={item.id} data-subscription-item-id={item.id}>
            <span className="gl-subscription-position" aria-hidden="true">
              {index + 1}
            </span>
            <div className="gl-subscription-label">
              <strong>{displayName}</strong>
              <small>{kindLabel[item.kind] ?? item.kind}</small>
            </div>
            <div className="gl-subscription-order-actions">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`上移 ${displayName}`}
                disabled={blocked || index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUp aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`下移 ${displayName}`}
                disabled={blocked || index === draft.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown aria-hidden="true" />
              </Button>
            </div>
          </li>
          );
        })}
      </ol>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement ? `${itemDisplayName(announcement.item, announcement.position)} 已移至第 ${announcement.position + 1} 项。` : ""}
      </p>
      <div className="gl-subscription-order-footer">
        <Button type="button" disabled={blocked || !changed} onClick={() => void commit()}>
          保存顺序
        </Button>
        <Button type="button" variant="outline" disabled={loading} onClick={reloadManual}>
          {changed ? "重新读取并放弃更改" : "重新读取"}
        </Button>
      </div>
    </section>
  );
}
