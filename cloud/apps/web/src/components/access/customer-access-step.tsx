"use client";
import { useState } from "react";
import {
  OnboardingActions,
  OnboardingBackButton,
  OnboardingNext,
} from "@/components/onboarding/onboarding-actions";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { CustomerAccess } from "./customer-access";

/**
 * Customer access as an onboarding step: Finish waits until it's done, and
 * skipping leaves the "Customer access not set up" badge beside Connect.
 */
export function CustomerAccessStep({
  canView,
  canManage,
}: {
  canView: boolean;
  canManage: boolean;
}) {
  const [done, setDone] = useState(false);
  return (
    <div className="w-full max-w-[640px]">
      <OnboardingPageHeading
        title="Customers"
        description="Make sure each of your customers' users only ever sees that customer's rows."
      />
      <div className="mt-6">
        {canView ? (
          <CustomerAccess canManage={canManage} onDoneChange={setDone} />
        ) : (
          <p className="text-base text-muted-foreground">
            Ask an organisation owner or admin to set up customer access. You can finish now.
          </p>
        )}
      </div>
      <OnboardingActions
        className="mt-8"
        back={<OnboardingBackButton href="/onboarding/datasets" />}
      >
        <OnboardingNext label="Finish" href="/datasets" ready={done || !canView} />
      </OnboardingActions>
    </div>
  );
}
