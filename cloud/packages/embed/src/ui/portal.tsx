"use client";
import { createContext, useContext } from "react";

/**
 * Where popovers and tooltips mount. Null (the app) is the page body; the
 * embed sets its own root, so overlays stay inside `.hq-embed`, keep its
 * scoped styles and theme, and stay inside an iframe's frame.
 */
export const PortalContainerContext = createContext<HTMLElement | null>(null);

export function usePortalContainer(): HTMLElement | undefined {
  return useContext(PortalContainerContext) ?? undefined;
}
