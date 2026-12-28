"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { authClient } from "@/lib/client/auth-client";
import type { OnboardingEvent } from "@/lib/onboarding/events";
import { onboardingStepHref, onboardingSteps } from "@/lib/onboarding/stage";

export async function trackOnboarding(input: OnboardingEvent) {
  try {
    await fetch("/api/onboarding/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      keepalive: true,
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    /* Best effort: navigation never depends on telemetry. */
  }
}

export function FunnelTracker() {
  const pathname = usePathname();
  const { data: organization } = authClient.useActiveOrganization();
  const organizationId = organization?.id;
  const step = onboardingSteps.find((step) => onboardingStepHref[step] === pathname);
  useOnboardingStep(organizationId ? step : undefined);
  return null;
}

export function useOnboardingStep(step: OnboardingEvent["step"] | undefined) {
  useEffect(() => {
    if (!step) return;
    const entered = () => {
      if (document.visibilityState === "visible") void trackOnboarding({ step, event: "entered" });
    };
    entered();
    const timer = window.setInterval(entered, 60_000);
    document.addEventListener("visibilitychange", entered);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", entered);
    };
  }, [step]);
}
