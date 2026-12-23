"use client";
import type { DeploymentReadiness } from "@/lib/deployments/readiness";

import { useEffect, useState } from "react";
import Link from "next/link";
import { DeploymentInstructionStep } from "@/components/deployments/deployment-instruction-step";
import {
  DeploymentAutomation,
  type AutomationMethod,
} from "@/components/onboarding/deployment-automation";
import {
  DeploymentStatusPanel,
  deploymentStatusGate,
  type DeploymentStatus,
} from "@/components/onboarding/deployment-status-panel";
import { usePoll } from "@/lib/client/use-poll";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import {
  OnboardingActions,
  OnboardingBackButton,
} from "@/components/onboarding/onboarding-actions";
import { ONBOARDING_PRIMARY, ONBOARDING_STEP } from "@/components/onboarding/onboarding-styles";
import { Button } from "@/components/ui/button";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWindowOrigin } from "@/lib/client/browser-state";
import { PLACEHOLDER_APP_ORIGIN } from "@/lib/endpoints/placeholder-origin";
import { deploymentCliInstructions } from "@/lib/deployments/cli-instructions";
import {
  PYTHON_CLOUD_PUBLICATION,
  TYPESCRIPT_CLOUD_PUBLICATION,
  type PublicationLanguage,
} from "@/lib/deployments/cloud-publication-source";
import { trackOnboarding } from "@/components/onboarding/funnel-tracker";
import type { GitHubActionsDeploymentTarget } from "@/lib/deployments/github-actions";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import { ErrorNotice } from "@/components/ui/error-notice";

export default function DatasetsOnboardingPage() {
  const [targetError, setTargetError] = useState<string | null>(null);
  const [deploymentTarget, setDeploymentTarget] = useState<GitHubActionsDeploymentTarget | null>(
    null,
  );
  const [language, setLanguage] = useState<PublicationLanguage>("typescript");
  const [automationOpen, setAutomationOpen] = useState(false);
  const [automationMethod, setAutomationMethod] = useState<AutomationMethod>("api-key");
  useEffect(() => {
    void trackOnboarding({ step: "model", event: "skipped" });
  }, []);
  const origin = useWindowOrigin();
  const deploymentEndpoint = `${origin ?? ""}/v1/deployments/submissions`;
  const cloudOrigin = origin ?? PLACEHOLDER_APP_ORIGIN;
  const [readiness, setReadiness] = useState<DeploymentReadiness | null>(null);
  const commands = deploymentCliInstructions({
    target: deploymentTarget,
    cloudOrigin,
    deploymentEndpoint,
  });

  // A failed check is retried with backoff; only repeated failures show, and Check again restarts.
  const { error: statusError, refresh: checkDeployment } = usePoll(
    "deployment-status",
    async (signal) => {
      const response = await fetch("/api/onboarding/deployment-status", {
        cache: "no-store",
        signal,
      });
      const result = (await response.json()) as DeploymentReadiness & { error?: string };
      if (!response.ok || typeof result.deployed !== "boolean")
        throw new Error(result.error ?? "Could not check deployment status.");
      setReadiness(result);
      return deploymentStatusGate(result.status).poll ? 3_000 : null;
    },
    { errorMessage: "Could not check deployment status." },
  );
  // A failed check shows as an error, not as the last status it read.
  const shownReadiness = statusError ? null : readiness;
  const deploymentStatus: DeploymentStatus = statusError
    ? "error"
    : (readiness?.status ?? "checking");
  const gate = deploymentStatusGate(deploymentStatus);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/onboarding/deployment-target", { cache: "no-store" })
      .then(async (response) => {
        const result = (await response.json()) as {
          target?: { project?: { protocolName?: unknown } };
          error?: string;
        };
        const protocolName = result.target?.project?.protocolName;
        if (!response.ok || typeof protocolName !== "string")
          throw new Error(result.error ?? "Could not load the project.");
        if (!cancelled) setDeploymentTarget(projectProtocolTarget(protocolName));
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setTargetError(error instanceof Error ? error.message : "Could not load the project.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className={ONBOARDING_STEP}>
      <OnboardingPageHeading
        title="Set up with the CLI"
        description="Deploy the data model in your repository."
      />
      {targetError ? <ErrorNotice message={targetError} className="mt-7" /> : null}
      <Tabs
        value={language}
        onValueChange={(next) => {
          if (next !== "typescript" && next !== "python") return;
          setLanguage(next);
          // The generated GitHub Actions workflow deploys TypeScript only.
          if (next === "python") setAutomationMethod("api-key");
        }}
        className="mt-8"
      >
        <TabsList aria-label="Model language">
          <TabsTrigger value="typescript">TypeScript</TabsTrigger>
          <TabsTrigger value="python">Python</TabsTrigger>
        </TabsList>
        <TabsContent value="typescript" className="animate-fade-slide-in">
          <section className="mt-5 space-y-3" aria-label="Publish existing datasets">
            <p className="text-base">
              Add a hypequery publication entrypoint alongside your dataset definitions.
            </p>
            <CopyableCodeBlock label="analytics/cloud.ts" code={TYPESCRIPT_CLOUD_PUBLICATION} />
            <p className="text-base text-muted-foreground">
              Use your existing dataset export and review its access policy. Empty roles and scopes
              still require authentication. hypequery uses the ClickHouse connection configured in
              this project; your local Serve API and its middleware are not deployed.
            </p>
          </section>
          <div className="mt-4 space-y-6">
            <DeploymentInstructionStep
              number={1}
              title="Sign in to hypequery"
              description="The CLI opens a browser so you can securely select this project."
              command={commands.login}
            />
            <DeploymentInstructionStep
              number={2}
              title="Deploy the data model"
              description="Build, verify, and upload the model. This page will update when it is live."
              command={commands.deploy}
            />
          </div>
        </TabsContent>
        <TabsContent value="python" className="animate-fade-slide-in">
          <section className="mt-5 space-y-3" aria-label="Publish existing Python datasets">
            <p className="text-base">
              Add a script alongside your dataset definitions that writes the deployment bundle.
            </p>
            <CopyableCodeBlock label="analytics/cloud.py" code={PYTHON_CLOUD_PUBLICATION} />
            <p className="text-base text-muted-foreground">
              Import your existing datasets and review the access policy. Empty roles and scopes
              still require authentication. The hypequery CLI signs in and uploads the bundle, so
              these steps also need Node.js. hypequery uses the ClickHouse connection configured in
              this project; your local server is not deployed.
            </p>
          </section>
          <div className="mt-4 space-y-6">
            <DeploymentInstructionStep
              number={1}
              title="Sign in to hypequery"
              description="The CLI opens a browser so you can securely select this project."
              command={commands.login}
            />
            <DeploymentInstructionStep
              number={2}
              title="Build the deployment bundle"
              description="Run from your project root. The script validates every dataset and rewrites the bundle each time."
              command={commands.python.build}
            />
            <DeploymentInstructionStep
              number={3}
              title="Bind the bundle to this project"
              description="Writes a release file beside the bundle."
              command={commands.python.release}
            />
            <DeploymentInstructionStep
              number={4}
              title="Deploy the data model"
              description="Verify and upload the bundle. This page will update when it is live."
              command={commands.python.submit}
            />
          </div>
        </TabsContent>
      </Tabs>
      <DeploymentAutomation
        open={automationOpen}
        method={automationMethod}
        commands={commands}
        language={language}
        target={deploymentTarget}
        onOpenChange={setAutomationOpen}
        onMethodChange={setAutomationMethod}
      />
      <DeploymentStatusPanel
        readiness={shownReadiness}
        status={deploymentStatus}
        onCheck={checkDeployment}
      />
      <OnboardingActions className="mt-8" back={<OnboardingBackButton href="/onboarding/model" />}>
        {/* Customer access (with the customer scope review) comes before Finish. */}
        {gate.canContinue ? (
          <Button asChild className={ONBOARDING_PRIMARY}>
            <Link href="/onboarding/access">
              Continue<span aria-hidden>→</span>
            </Link>
          </Button>
        ) : (
          <div className="flex items-center gap-4">
            <Link
              href="/datasets"
              className="font-mono text-base uppercase tracking-[0.08em] text-text-dim underline decoration-border-strong underline-offset-4 transition hover:text-foreground"
            >
              Skip for now
            </Link>
            <Button type="button" disabled className={ONBOARDING_PRIMARY}>
              Continue<span aria-hidden>→</span>
            </Button>
          </div>
        )}
      </OnboardingActions>
    </div>
  );
}
