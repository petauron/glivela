import { useState } from "react";
import { SelectControl } from "@/components/SelectControl";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { usePrivacy } from "./PrivacyContext";

type SubscriptionPreset = "auto" | "mihomo-aethersailor" | "shadowrocket-aethersailor";

function withSubscriptionParams(raw: string, params: Record<string, string>): string {
  const url = new URL(raw);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

export function SubscriptionAccess({ token, suggestConnection = true }: { token: string; suggestConnection?: boolean }) {
  const privacy = usePrivacy();
  const [preset, setPreset] = useState<SubscriptionPreset>("auto");
  const [notice, setNotice] = useState("");
  let isURL = false;
  let link = token;
  let shadowrocketNodesLink = token;
  let shadowrocketConfigLink = token;
  try {
    const parsed = new URL(token);
    isURL = parsed.protocol === "https:" || parsed.protocol === "http:";
    if (isURL) {
      if (preset === "mihomo-aethersailor") {
        link = withSubscriptionParams(token, { format: "mihomo", profile: "aethersailor" });
      } else if (preset === "shadowrocket-aethersailor") {
        shadowrocketNodesLink = withSubscriptionParams(token, { format: "shadowrocket", profile: "nodes" });
        shadowrocketConfigLink = withSubscriptionParams(token, { format: "shadowrocket", profile: "aethersailor" });
        link = shadowrocketConfigLink;
      }
    }
  } catch { /* A newly created account may only have an identifier. */ }

  const copyText = async (value: string, targetLabel: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`已复制：${targetLabel}`);
    } catch {
      setNotice(`复制${targetLabel}失败，请选中上方链接手动复制`);
    }
  };

  const isShadowrocketFull = isURL && preset === "shadowrocket-aethersailor";

  return <div className="gl-secret-field">
    {isURL ? <>
      <SelectControl
        aria-label="客户端与导入方式"
        value={preset}
        onValueChange={value => { setPreset(value as SubscriptionPreset); setNotice(""); }}
        options={[
          { value: "auto", label: "通用订阅（仅节点 · 自动适配客户端）" },
          { value: "mihomo-aethersailor", label: "OpenClash / Mihomo（附带 Aethersailor 分流规则）" },
          { value: "shadowrocket-aethersailor", label: "Shadowrocket 小火箭（附带 Aethersailor 原生配置）" },
        ]}
      />
      <p>
        {preset === "auto"
          ? "保留原订阅链接协议、节点顺序与自动格式协商，可直接导入 Shadowrocket、OpenClash / Mihomo 或其他客户端；如果已有本地分流规则，直接用这条链接。"
          : preset === "shadowrocket-aethersailor"
            ? "按下方两步操作：第 1 步在首页导入「配套节点订阅」，第 2 步在配置页下载「原生配置链接」。"
            : "适用于 OpenClash / Mihomo，包含 Aethersailor 服务分组与分流规则，沿用客户端 DNS；公司和内网自定义规则请保留在本地并优先匹配。如只需节点列表，请切回「通用订阅（仅节点）」。"}
      </p>
    </> : null}

    {isShadowrocketFull ? <>
      <div className="gl-secret-step">
        <label>
          第 1 步 · 配套节点订阅（小火箭首页导入）
          <Input aria-label="配套节点订阅" readOnly value={privacy.secret(shadowrocketNodesLink)} autoComplete="off" />
        </label>
        <Button
          type="button"
          variant="outline"
          onClick={() => void copyText(shadowrocketNodesLink, "节点订阅链接（小火箭首页导入）")}
        >
          复制节点订阅链接
        </Button>
      </div>
      <div className="gl-secret-step">
        <label>
          第 2 步 · 原生配置链接（小火箭配置页下载）
          <Input aria-label="原生配置链接" readOnly value={privacy.secret(shadowrocketConfigLink)} autoComplete="off" />
        </label>
        <Button
          type="button"
          variant="outline"
          onClick={() => void copyText(shadowrocketConfigLink, "原生配置链接（小火箭配置页下载）")}
        >
          复制原生配置链接
        </Button>
      </div>
    </> : <>
      <label>
        {isURL ? (preset === "mihomo-aethersailor" ? "OpenClash / Mihomo 分流订阅链接" : "订阅链接") : "订阅链接或新账户标识"}
        <Input aria-label="订阅链接或新账户标识" readOnly value={privacy.secret(link)} autoComplete="off" />
      </label>
      {isURL ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => void copyText(link, preset === "mihomo-aethersailor" ? "OpenClash / Mihomo 分流订阅链接" : "订阅链接")}
        >
          {preset === "mihomo-aethersailor" ? "复制分流订阅链接" : "复制链接"}
        </Button>
      ) : null}
    </>}

    {notice ? <p role="status">{notice}</p> : null}
    {isURL ? (
      <p className="gl-delivery-client-next" role="note">
        {isShadowrocketFull
          ? "按上方两步在首页导入节点并在配置页下载配置，然后刷新订阅。"
          : "第一次使用时，在客户端新增 URL 订阅并粘贴此链接。更新已有订阅时，请在客户端刷新订阅。"}
        {suggestConnection ? "导入或刷新后，选择目标节点并试连。" : ""}
      </p>
    ) : null}
    {isShadowrocketFull ? (
      <details className="gl-context-details">
        <summary>查看兼容性与规则说明（指纹版本、规则差异与自定义规则）</summary>
        <p>
          REALITY 使用支持 ML-KEM 的 Chrome140 指纹，请使用支持该指纹的小火箭版本。策略组按原节点名称匹配；导入不会自动合并旧配置。小火箭不支持上游正则域名（DOMAIN-REGEX）和源端口（SRC-PORT）规则，这些流量按后续规则或兜底策略处理，与 OpenClash 不完全等价。保留本地 DNS、公司和内网规则，使用前将自定义规则置于分流规则之前。
        </p>
      </details>
    ) : null}
  </div>;
}
