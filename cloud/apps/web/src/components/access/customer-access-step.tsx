"use client";
import {
  OnboardingActions,
  OnboardingBackButton,
  OnboardingNext,
} from "@/components/onboarding/onboarding-actions";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { CustomerAccess } from "./customer-access";

/**
 * Customer access as an onboarding step. Nothing here holds Finish: it can all
 * wait until there are customers.
 */
export function CustomerAccessStep({
  canView,
  canManage,
}: {
  canView: boolean;
  canManage: boolean;
}) {
  return (
    <div className="w-full max-w-[640px]">
      <OnboardingPageHeading
        title="Customers"
        description="Make sure each of your customers' users only ever sees that customer's rows."
      />
      <div className="mt-6">
        {canView ? (
          <CustomerAccess canManage={canManage} />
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
        <OnboardingNext label="Finish" href="/datasets" ready />
      </OnboardingActions>
    </div>
  );
}
