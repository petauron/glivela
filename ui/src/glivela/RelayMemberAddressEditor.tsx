import { useId } from "react";
import { SelectControl } from "@/components/SelectControl";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { RelayPoolMember } from "./control-types";
import { usePrivacy } from "./PrivacyContext";
import type { RelayHostAddresses } from "./relay-pool-model";

const addressFamilies = [
  { family: "IPv4", candidates: "ipv4", ingress: "ingressIpv4", egress: "egressIpv4", example: "198.51.100.10" },
  { family: "IPv6", candidates: "ipv6", ingress: "ingressIpv6", egress: "egressIpv6", example: "2001:db8::10" },
] as const;

export function RelayMemberAddressEditor({ member, addresses, disabled, onChange }: {
  member: RelayPoolMember;
  addresses?: RelayHostAddresses;
  disabled: boolean;
  onChange: (patch: Partial<RelayPoolMember>) => void;
}) {
  const privacy = usePrivacy();
  const id = useId();
  const missingIngress = !member.ingressIpv4?.trim() && !member.ingressIpv6?.trim();
  const missingEgress = !member.egressIpv4?.trim() && !member.egressIpv6?.trim();
  const label = missingIngress ? "地址设置 · 缺少入站地址" : missingEgress ? "地址设置 · 缺少出站源地址" : "地址设置";

  return (
    <details className="gl-context-details">
      <summary>{label}</summary>
      <div className="gl-pool-member-ip-grid mt-3">
        {addressFamilies.map(({ family, candidates, ingress, egress }) => {
          const choices = addresses?.[candidates] ?? [];
          if (choices.length < 2) return null;
          const inputId = `${id}-${candidates}`;
          const current = member[ingress] ?? "";
          return (
            <Field key={candidates}>
              <FieldLabel htmlFor={inputId}>选择节点公网 {family}</FieldLabel>
              <SelectControl
                id={inputId}
                disabled={disabled}
                value={choices.includes(current) ? current : ""}
                placeholder={`选择公网 ${family}`}
                options={choices.map((address) => ({ value: address, label: privacy.ip(address) }))}
                onValueChange={(address) => onChange({ [ingress]: address, [egress]: member[egress]?.trim() || address })}
              />
            </Field>
          );
        })}
        {addressFamilies.map(({ family, ingress, example }) => (
          <Field key={ingress}>
            <FieldLabel htmlFor={`${id}-${ingress}`}>入站 {family}（24000）</FieldLabel>
            <Input
              id={`${id}-${ingress}`}
              type={privacy.masked ? "password" : "text"}
              disabled={disabled}
              placeholder={`例如：${example}`}
              value={member[ingress] ?? ""}
              onChange={(event) => onChange({ [ingress]: event.target.value })}
            />
          </Field>
        ))}
        {addressFamilies.map(({ family, egress, example }) => (
          <Field key={egress}>
            <FieldLabel htmlFor={`${id}-${egress}`}>出站源 {family}</FieldLabel>
            <Input
              id={`${id}-${egress}`}
              type={privacy.masked ? "password" : "text"}
              disabled={disabled}
              placeholder={`例如：${example}`}
              value={member[egress] ?? ""}
              onChange={(event) => onChange({ [egress]: event.target.value })}
            />
          </Field>
        ))}
      </div>
    </details>
  );
}
