"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  ClickHouseConnectionSummary,
  type SavedConnection,
} from "@/components/clickhouse/clickhouse-connection-summary";
import {
  OnboardingActions,
  OnboardingBackButton,
} from "@/components/onboarding/onboarding-actions";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { ONBOARDING_PRIMARY, ONBOARDING_STEP } from "@/components/onboarding/onboarding-styles";
import { Button } from "@/components/ui/button";
import { requestedReturnPath } from "./return-path";

/**
 * The data step for a member who can build the model but not change the
 * connection (a Developer): what is connected and the way on, or who to ask.
 */
export function ReadOnlyConnection({ connection }: { connection: SavedConnection | null }) {
  const router = useRouter();
  const [advancing, setAdvancing] = useState(false);
  const onContinue = () => {
    setAdvancing(true);
    router.push(requestedReturnPath() ?? "/chat");
  };
  if (!connection)
    return (
      <div className={ONBOARDING_STEP}>
        <OnboardingPageHeading
          step={2}
          title="No data yet"
          description="Ask an organisation owner or admin to add this project's data, then reload this page."
        />
        <OnboardingActions className="mt-6" back={<OnboardingBackButton href="/datasets" />} />
      </div>
    );
  if (connection.origin === "upload")
    return (
      <div className={ONBOARDING_STEP}>
        <OnboardingPageHeading
          step={2}
          title="Your data"
          description="This project reads uploaded files. An organisation owner or admin can change them."
        />
        <OnboardingActions className="mt-6">
          <Button
            type="button"
            className={ONBOARDING_PRIMARY}
            loading={advancing}
            loadingText="Continuing…"
            onClick={onContinue}
          >
            Continue
          </Button>
        </OnboardingActions>
      </div>
    );
  return (
    <div className={ONBOARDING_STEP}>
      <OnboardingPageHeading
        step={2}
        title="Your data"
        description="An organisation owner or admin can change this connection."
      />
      <ClickHouseConnectionSummary
        connection={connection}
        advancing={advancing}
        onContinue={onContinue}
        className="mt-6"
      />
    </div>
  );
}
