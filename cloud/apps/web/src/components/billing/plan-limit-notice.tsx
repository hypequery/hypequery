"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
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
 * Starts Stripe Checkout for a plan, monthly. Admins only; anyone else,
 * or a deployment without billing, gets the route's own one-line reason.
 */
async function checkoutUrl(plan: PaidPlan): Promise<{ url: string } | { error: string }> {
  try {
    const response = await fetch("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan, interval: "month" }),
    });
    const body = (await response.json().catch(() => null)) as { url?: unknown; error?: unknown };
    if (response.ok && typeof body?.url === "string") return { url: body.url };
    return { error: typeof body?.error === "string" ? body.error : "Checkout couldn't start." };
  } catch {
    return { error: "Checkout couldn't start." };
  }
}

/** Upgrade to Build or Scale, or book a call to have the trial extended. */
export function TrialLimitActions() {
  const [pending, setPending] = useState<PaidPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const upgrade = async (plan: PaidPlan) => {
    setPending(plan);
    setError(null);
    const result = await checkoutUrl(plan);
    if ("url" in result) {
      window.location.assign(result.url);
      return;
    }
    setError(result.error);
    setPending(null);
  };
  return (
    <div data-slot="trial-limit-actions" className="mt-2 flex flex-wrap items-center gap-2">
      <Button size="sm" disabled={pending !== null} onClick={() => void upgrade("starter")}>
        Upgrade to Build
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={pending !== null}
        onClick={() => void upgrade("pro")}
      >
        Upgrade to Scale
      </Button>
      <Button size="sm" variant="ghost" asChild>
        <a href={TRIAL_EXTENSION_URL} target="_blank" rel="noopener noreferrer">
          Book a call to extend
        </a>
      </Button>
      {error ? (
        <p role="status" className="w-full text-muted-foreground">
          {error}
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
