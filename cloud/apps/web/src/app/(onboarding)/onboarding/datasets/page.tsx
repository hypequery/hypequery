"use client";

import { useEffect, useState } from "react";
import { CliPublicationSteps } from "@/components/onboarding/cli-publication-steps";
import {
  DeploymentAutomation,
  type AutomationMethod,
} from "@/components/onboarding/deployment-automation";
import {
  DeploymentStatusPanel,
  deploymentStatusGate,
  type DeploymentStatus,
} from "@/components/onboarding/deployment-status-panel";
import { trackOnboarding } from "@/components/onboarding/funnel-tracker";
import {
  OnboardingActions,
  OnboardingBackButton,
  OnboardingNext,
} from "@/components/onboarding/onboarding-actions";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { ONBOARDING_STEP } from "@/components/onboarding/onboarding-styles";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWindowOrigin } from "@/lib/client/browser-state";
import { useLoaded } from "@/lib/client/use-loaded";
import { usePoll } from "@/lib/client/use-poll";
import { deploymentCliInstructions } from "@/lib/deployments/cli-instructions";
import type { PublicationLanguage } from "@/lib/deployments/cloud-publication-source";
import type { DeploymentReadiness } from "@/lib/deployments/readiness";
import { PLACEHOLDER_APP_ORIGIN } from "@/lib/endpoints/placeholder-origin";
import { onboardingApi } from "@/lib/onboarding/client";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";

const LANGUAGES: readonly { value: PublicationLanguage; label: string }[] = [
  { value: "typescript", label: "TypeScript" },
  { value: "python", label: "Python" },
];

/** What the CLI deploys to: this project. The step needs one, so having none is a failure. */
async function loadTarget() {
  const project = await onboardingApi.project();
  if (!project) throw new Error("Create a project before deploying to it.");
  return projectProtocolTarget(project.protocolName);
}

export default function DatasetsOnboardingPage() {
  const target = useLoaded(loadTarget, { fallback: "Could not load the project." });
  const [language, setLanguage] = useState<PublicationLanguage>("typescript");
  const [automationOpen, setAutomationOpen] = useState(false);
  const [automationMethod, setAutomationMethod] = useState<AutomationMethod>("api-key");
  const [readiness, setReadiness] = useState<DeploymentReadiness | null>(null);
  useEffect(() => {
    void trackOnboarding({ step: "model", event: "skipped" });
  }, []);
  const origin = useWindowOrigin();
  const deploymentTarget = target.data ?? null;
  const commands = deploymentCliInstructions({
    target: deploymentTarget,
    cloudOrigin: origin ?? PLACEHOLDER_APP_ORIGIN,
    deploymentEndpoint: `${origin ?? ""}/v1/deployments/submissions`,
  });

  // A failed check is retried with backoff; only repeated failures show, and Check again restarts.
  const { error: statusError, refresh: checkDeployment } = usePoll(
    "deployment-status",
    async (signal) => {
      const result = await onboardingApi.deploymentStatus(signal);
      setReadiness(result);
      return deploymentStatusGate(result.status).poll ? 3_000 : null;
    },
  );
  // A failed check shows as an error, not as the last status it read.
  const status: DeploymentStatus = statusError ? "error" : (readiness?.status ?? "checking");

  return (
    <div className={ONBOARDING_STEP}>
      <OnboardingPageHeading
        title="Set up with the CLI"
        description="Deploy the data model in your repository."
      />
      {target.error ? (
        <ErrorNotice message={target.error} onRetry={() => void target.reload()} className="mt-7" />
      ) : null}
      <Tabs
        value={language}
        onValueChange={(next) => setLanguage(next as PublicationLanguage)}
        className="mt-8"
      >
        <TabsList aria-label="Model language">
          {LANGUAGES.map(({ value, label }) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {LANGUAGES.map(({ value }) => (
          <TabsContent key={value} value={value} className="animate-fade-slide-in">
            <CliPublicationSteps language={value} commands={commands} />
          </TabsContent>
        ))}
      </Tabs>
      <DeploymentAutomation
        open={automationOpen}
        method={automationMethod}
        commands={commands}
        language={language}
        target={deploymentTarget}
        targetFailed={Boolean(target.error)}
        onOpenChange={setAutomationOpen}
        onMethodChange={setAutomationMethod}
      />
      <DeploymentStatusPanel
        readiness={statusError ? null : readiness}
        status={status}
        onCheck={checkDeployment}
      />
      <OnboardingActions className="mt-8" back={<OnboardingBackButton href="/onboarding/model" />}>
        {/* Customer access (with the customer scope review) comes before Finish. */}
        <OnboardingNext
          label="Continue"
          href="/onboarding/access"
          ready={deploymentStatusGate(status).canContinue}
        />
      </OnboardingActions>
    </div>
  );
}
