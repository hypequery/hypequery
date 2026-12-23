"use client";

import type { ReactNode } from "react";
import { QueryRefusalContext, type QueryRefusal } from "@hypequery/embed/internal/ui";

import { isPlanLimitMessage } from "@/lib/billing/plan-limits";

import { PlanLimitNotice } from "./plan-limit-notice";

/** A card's or tile's plan refusal as the app's notice; null leaves the rest to the card. */
export function renderPlanLimitRefusal({ message }: QueryRefusal): ReactNode {
  return isPlanLimitMessage(message) ? (
    <PlanLimitNotice message={message} className="w-full max-w-lg text-left" />
  ) : null;
}

/**
 * Answer cards and dashboard tiles in the app show a plan refusal with its way
 * on (Upgrade, or book a call while on the trial) instead of "Try again".
 */
export function PlanLimitRefusals({ children }: { readonly children: ReactNode }) {
  return (
    <QueryRefusalContext.Provider value={renderPlanLimitRefusal}>
      {children}
    </QueryRefusalContext.Provider>
  );
}
