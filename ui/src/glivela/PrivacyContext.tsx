import { createContext, useContext, type ReactNode } from "react";
import { UNMASKED_PRIVACY, type PrivacyMask } from "./privacy-mask";

const PrivacyContext = createContext<PrivacyMask>(UNMASKED_PRIVACY);

export function PrivacyProvider({ value, children }: { value: PrivacyMask; children: ReactNode }) {
  return <PrivacyContext.Provider value={value}>{children}</PrivacyContext.Provider>;
}

export function usePrivacy(): PrivacyMask {
  return useContext(PrivacyContext);
}
