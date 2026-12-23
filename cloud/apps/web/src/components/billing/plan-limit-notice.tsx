"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import {
  TRIAL_EXTENSION_URL,
  trialLimitInMessage,
  type TrialLimit,
} from "@/lib/billing/plan-limits";

/** The trial's own one line, in place of the refusal's full message. */
const TRIAL_LINES: Readonly<Record<TrialLimit, string>> = {
  aiCredit: "Your free trial's AI credit is used up.",
  executions: "Your free trial's query executions are used up.",
  trialEnded: "Your free trial has ended.",
};

type PaidPlan = "starter" | "pro";

/**
 * Starts Stripe Checkout for a plan, monthly, and answers its address. Admins
 * only; anyone else, or a deployment without billing, gets the route's reason.
 */
const startCheckout = (plan: PaidPlan) =>
  requestJson<{ url: string }>(
    "/api/billing/checkout",
    withJson("POST", { plan, interval: "month" }),
  );

/** Upgrade to Build or Scale, or book a call to have the trial extended. */
export function TrialLimitActions() {
  const checkout = useAsyncAction({ fallback: "Checkout couldn't start." });
  const [leaving, setLeaving] = useState(false);
  const pending = checkout.running || leaving;
  const upgrade = (plan: PaidPlan) =>
    checkout.run(async () => {
      const { url } = await startCheckout(plan);
      setLeaving(true);
      window.location.assign(url);
    });
  return (
    <div data-slot="trial-limit-actions" className="mt-2 flex flex-wrap items-center gap-2">
      <Button size="sm" disabled={pending} onClick={() => void upgrade("starter")}>
        Upgrade to Build
      </Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => void upgrade("pro")}>
        Upgrade to Scale
      </Button>
      <Button size="sm" variant="ghost" asChild>
        <a href={TRIAL_EXTENSION_URL} target="_blank" rel="noopener noreferrer">
          Book a call to extend
        </a>
      </Button>
      {checkout.error ? (
        <p role="status" className="w-full text-muted-foreground">
          {checkout.error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A plan refusal where it happened (a chat turn, a compaction, a card or a
 * tile). The trial's says which allowance ran out and offers both ways on;
 * any other plan's shows its message, which names the upgrade.
 */
export function PlanLimitNotice({
  message,
  className,
}: {
  readonly message: string;
  readonly className?: string;
}) {
  const trial = trialLimitInMessage(message);
  return (
    <Callout role="alert" variant="warning" data-slot="plan-limit" className={className}>
      {trial ? (
        <>
          <p className="font-medium">{TRIAL_LINES[trial]}</p>
          <TrialLimitActions />
        </>
      ) : (
        <p>{message}</p>
      )}
    </Callout>
  );
}
