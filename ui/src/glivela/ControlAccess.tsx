import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";

type Request = <T>(operation: string, body: unknown, signal?: AbortSignal) => Promise<T>;
const HOST_BUSINESS_EVENT_SCOPES_HEADER = "X-Vastora-Business-Event-Scopes";

function parseScopesHeader(raw: string | null): string[] {
  if (!raw) return [];
  return raw.split(",").map((item) => item.trim()).filter(Boolean);
}

function client(base: string, managed: boolean, onHostScopes?: (scopes: string[]) => void): Request {
  return async <T,>(operation: string, body: unknown, signal?: AbortSignal): Promise<T> => {
    if (!/^[a-z-]+$/.test(operation)) throw new Error("应用操作无效。");
    const headers = new Headers({ "Content-Type": "application/json" });
    if (managed) {
      const cookie = document.cookie.split(";").map(v => v.trim()).find(v => v.startsWith("vastora_csrf="));
      if (cookie) headers.set("X-CSRF-Token", decodeURIComponent(cookie.slice("vastora_csrf=".length)));
    }
    const response = await fetch(`${base}/${operation}`, { method: "POST", credentials: "same-origin", cache: "no-store", headers, body: JSON.stringify(body), signal });
    if (!response.ok && operation === "link-speeds" && response.status === 409) { const code = (await response.text()).trim(); throw new Error(/^[a-z0-9_]{1,64}$/.test(code) ? code : "测速请求未确认，请刷新后再试。"); }
    if (!response.ok && operation === "node-egress") {
      const code = (await response.text()).trim();
      if (/^egress_[a-z_]{1,64}$/.test(code)) throw new Error(code);
    }
    if (!response.ok) {
      if (response.status === 409 && operation === "subscription-order") throw new Error("排序或可发布代理已变化，请重新读取后调整；未覆盖其他更改。");
      if (response.status === 409 && operation === "path-mtu") { const reason = (await response.text()).trim(); throw new Error(reason && reason.length <= 256 ? reason : "路径 MTU 操作未确认，请重新检测。"); }
      if (response.status === 409 && operation === "retire-landing") throw new Error("清退尚未完成：请刷新状态，确认无限期停用、关联线路均已停用、没有共享发布依赖或未结束测速；已撤销的身份不会自动恢复。重试前须核对原节点标识和证书。");
      if (response.status === 409 && operation === "retire-returned-entry") throw new Error("永久清退未确认：请核对已退租身份、无限期维护、离线至少五分钟、关联线路停用，以及是否有其他角色或未结束任务。请刷新状态后再操作。");
      if (response.status === 409 && operation === "retire-entry") throw new Error("退役未确认：请检查入口是否离线、已暂停，服务端专属传输是否已退役，以及是否有配置变更待处理。");
      if (response.status === 409 && operation === "relay-pools") throw new Error("中转池变更未确认：请刷新状态，核对修订号、成员节点与证书，以及删除前是否仍有线路引用该中转池。");
      if (response.status === 409 && operation === "landing-groups") throw new Error("落地组变更未确认。请刷新状态，核对成员与组修订，以及是否仍有线路引用。");
      if (response.status === 409 && operation === "landing-group-routes") throw new Error("落地组线路变更未确认。请刷新状态，核对入口版本、候选地址族和当前探测结果。");
      if (response.status === 409 && operation === "entry-observatory") throw new Error("入口探测与源地址配置未确认：请刷新状态，核对入口修订号、有效公网源地址与探测间隔（≥ 10 秒）。");
      if (response.status === 409 && operation === "socket-cutover") throw new Error("端口 24000 切窗未确认：目标修订、受影响消费方范围或切窗阶段可能已变化，请刷新状态并重新检查占用与影响范围后再试。");
      if (response.status === 409 && operation === "routes" && body && typeof body === "object" && "delete" in body && body.delete === true) throw new Error("删除未确认：请先停用线路，等待相关节点应用后再试。");
      if (response.status === 401) throw new Error("登录已过期，请重新登录 Vastora 后重试。");
      if (response.status === 403) throw new Error("当前身份没有此应用的管理权限。");
      if (response.status === 502 || response.status === 503) throw new Error("Glivela 暂时无法连接，或应用访问更新尚未完成。请稍后重试或查看应用更新状态。");
      throw new Error("操作未确认，请刷新实际状态后重试。");
    }
    if (managed && operation === "business" && onHostScopes) {
      onHostScopes(parseScopesHeader(response.headers?.get?.(HOST_BUSINESS_EVENT_SCOPES_HEADER) ?? null));
    }
    return response.json() as Promise<T>;
  };
}
function controlAccess(applicationId?: string, hostBusinessEventScopes: readonly string[] | null = null, onHostScopes?: (scopes: string[]) => void) {
  const base = applicationId ? `/api/v1/applications/${encodeURIComponent(applicationId)}/panel/v1/admin` : "/v1/admin";
  return { request: client(base, Boolean(applicationId), onHostScopes), businessEventsURL: `${base}/business/events`, hostBusinessEventScopes };
}
const Access = createContext(controlAccess());
export function ControlAccessProvider({ applicationId, children }: { applicationId: string; children: ReactNode }) {
  const [hostScopes, setHostScopes] = useState<string[]>([]);
  const lastScopesKey = useRef("");
  const request = useMemo(() => {
    const base = `/api/v1/applications/${encodeURIComponent(applicationId)}/panel/v1/admin`;
    return client(base, true, (next) => {
      const key = next.join(",");
      if (key === lastScopesKey.current) return;
      lastScopesKey.current = key;
      setHostScopes(next);
    });
  }, [applicationId]);
  const access = useMemo(
    () => ({
      request,
      businessEventsURL: `/api/v1/applications/${encodeURIComponent(applicationId)}/panel/v1/admin/business/events`,
      hostBusinessEventScopes: hostScopes as readonly string[],
    }),
    [applicationId, hostScopes, request],
  );
  return <Access.Provider value={access}>{children}</Access.Provider>;
}
export const useControlRequest = () => useContext(Access).request;
export const useBusinessEventsURL = () => useContext(Access).businessEventsURL;
export const useHostBusinessEventScopes = () => useContext(Access).hostBusinessEventScopes;
