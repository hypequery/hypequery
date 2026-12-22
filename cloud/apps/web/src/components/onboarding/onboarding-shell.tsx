"use client";

import { useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { RiCalendarLine as Calendar, RiLogoutBoxRLine as LogOut } from "@remixicon/react";

import { DeploymentTargetSelector } from "@/components/app/deployment-target-selector";
import { Button, IconButton } from "@/components/ui/button";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { HypequeryMark } from "@/components/ui/hypequery-mark";
import { resetAnalytics } from "@/lib/analytics/browser";
import { TRIAL_EXTENSION_URL } from "@/lib/billing/plan-limits";
import { authClient } from "@/lib/client/auth-client";
import { onboardingFormSteps, onboardingStepHref } from "@/lib/onboarding/stage";
import { cn } from "@/lib/utils";

/** The form steps before the setup chat, which has its own full-screen frame. */
export const ONBOARDING_STEPS = onboardingFormSteps.map((step) => onboardingStepHref[step]);

export function OnboardingMark({ label = "hypequery" }: { label?: string }) {
  return (
    <span className="flex items-center gap-2">
      <HypequeryMark className="h-6" />
      <span className="text-base font-medium">{label}</span>
    </span>
  );
}

/** Segmented progress over the form steps, as in the design. */
export function OnboardingProgress({ step }: { step: number }) {
  return (
    <div
      role="progressbar"
      aria-label="Setup progress"
      aria-valuemin={1}
      aria-valuemax={ONBOARDING_STEPS.length}
      aria-valuenow={step}
      className="mb-8 flex gap-1.5"
    >
      {ONBOARDING_STEPS.map((href, index) => (
        <span
          key={href}
          className={cn("h-[3px] flex-1 rounded-full", index < step ? "bg-accent" : "bg-border")}
        />
      ))}
    </div>
  );
}

export function OnboardingShell({
  children,
  projects,
  founderCall,
}: {
  children: ReactNode;
  /** Our hosted service offers a call with the founders; a self-hosted instance has no one to call. */
  founderCall: boolean;
  /** Set when the organisation has another project to switch back to. */
  projects?:
    | {
        targets: ProvisionedDeploymentTarget[];
        selectedProjectId: string;
        connectedProjectIds: string[];
      }
    | undefined;
}) {
  const pathname = usePathname();
  const index = ONBOARDING_STEPS.findIndex((step) => step === pathname);
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    setSigningOut(true);
    try {
      await authClient.signOut();
      resetAnalytics();
      window.location.assign("/login");
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className="fixed inset-0 flex flex-col overflow-hidden overscroll-none bg-bg">
      <header className="flex h-12 shrink-0 items-center gap-3 px-4 sm:px-5">
        <OnboardingMark />
        {/* A way back: setting up this project is not the only thing left to do. */}
        {projects ? (
          <>
            <span aria-hidden className="text-text-dim">
              /
            </span>
            <DeploymentTargetSelector {...projects} canCreate={false} />
          </>
        ) : null}
        {/* Open sign-up: a call with the founders, on every setup step. */}
        <div className="ml-auto flex items-center gap-3">
          {founderCall ? (
            <Button
              asChild
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground"
            >
              <a href={TRIAL_EXTENSION_URL} target="_blank" rel="noopener noreferrer">
                <Calendar aria-hidden />
                Book a call
              </a>
            </Button>
          ) : null}
          {index >= 0 ? (
            <span className="text-base text-muted-foreground">
              Step {index + 1} of {ONBOARDING_STEPS.length}
            </span>
          ) : null}
          <IconButton
            type="button"
            variant="ghost"
            tooltip="Sign out"
            onClick={signOut}
            loading={signingOut}
            className="size-7 text-text-dim hover:text-foreground"
          >
            <LogOut className="size-3.5" />
          </IconButton>
        </div>
      </header>
      {/* Every step, and its skeleton, starts at the same height: centering moved a short
          screen (or its loading state) down the page and a tall one up. */}
      <main className="flex min-h-0 flex-1 overflow-y-auto overscroll-none px-4 pb-12 pt-[8vh] sm:pt-12">
        <div className="flex w-full justify-center">{children}</div>
      </main>
    </div>
  );
}
