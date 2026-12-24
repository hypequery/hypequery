import { RiArrowRightSLine as ChevronRight } from "@remixicon/react";
import { DeployKeyCreator } from "@/components/credentials/deploy-key-creator";
import { DeploymentInstructionStep } from "@/components/deployments/deployment-instruction-step";
import { GitHubActionsSetup } from "@/components/deployments/github-actions-setup";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import type { deploymentCliInstructions } from "@/lib/deployments/cli-instructions";
import type { PublicationLanguage } from "@/lib/deployments/cloud-publication-source";
import type { GitHubActionsDeploymentTarget } from "@/lib/deployments/github-actions";

export type AutomationMethod = "api-key" | "github-actions";

export function DeploymentAutomation({
  open,
  method,
  commands,
  language = "typescript",
  target,
  targetFailed = false,
  onOpenChange,
  onMethodChange,
}: {
  open: boolean;
  method: AutomationMethod;
  commands: ReturnType<typeof deploymentCliInstructions>;
  /** Python deploys with an API key only: the generated workflow runs a TypeScript entrypoint. */
  language?: PublicationLanguage;
  target: GitHubActionsDeploymentTarget | null;
  /** The page says why, and can load it again. */
  targetFailed?: boolean;
  onOpenChange: (open: boolean) => void;
  onMethodChange: (method: AutomationMethod) => void;
}) {
  const python = language === "python";
  const methods: AutomationMethod[] = python ? ["api-key"] : ["api-key", "github-actions"];
  const shown = python ? "api-key" : method;
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="mt-9">
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="h-auto w-full justify-between rounded-md bg-bg-alt px-4 py-3 text-left font-sans normal-case hover:bg-bg-card"
        >
          <span>
            <span className="block text-base font-medium text-foreground">
              Other authentication methods
            </span>
            <span className="mt-1 block text-base font-normal text-muted-foreground">
              {python ? "Deploy with an API key" : "Use an API key or deploy with GitHub Actions"}
            </span>
          </span>
          <ChevronRight
            aria-hidden
            className={`shrink-0 text-text-dim transition-transform ${open ? "rotate-90" : ""}`}
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div role="group" aria-label="Automation method" className="mt-4 flex gap-2">
          {methods.map((option) => (
            <Button
              key={option}
              type="button"
              size="sm"
              variant={shown === option ? "default" : "ghost"}
              aria-pressed={shown === option}
              onClick={() => onMethodChange(option)}
              className="rounded-md"
            >
              {option === "api-key" ? "API key" : "GitHub Actions"}
            </Button>
          ))}
        </div>
        <div key={shown} className="animate-fade-slide-in pt-2">
          <DeployKeyCreator className="mt-4" />
          {shown === "api-key" ? (
            <div className="mt-5 space-y-6">
              <DeploymentInstructionStep
                number={1}
                title="Configure the CLI environment"
                description="Store the key and endpoint in a private .env file or secret manager."
                command={commands.environment}
                commandLabel=".env"
                commandPrefix=""
              />
              {python ? (
                <DeploymentInstructionStep
                  number={2}
                  title="Build and deploy the data model"
                  description="Run from your project root. The key can deploy only to the project it was created for."
                  command={[
                    commands.python.build,
                    commands.python.release,
                    commands.python.submit,
                  ].join("\n")}
                  commandPrefix=""
                />
              ) : (
                <DeploymentInstructionStep
                  number={2}
                  title="Deploy the data model"
                  description="The key can deploy only to the project it was created for."
                  command={commands.deploy}
                />
              )}
            </div>
          ) : target ? (
            <GitHubActionsSetup target={target} heading={false} className="mt-7 pt-5" />
          ) : targetFailed ? null : (
            <div
              role="status"
              aria-label="Loading deployment target"
              className="mt-7 space-y-3 pt-5"
            >
              <span className="sr-only">Loading the deployment target…</span>
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-5/6" />
            </div>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
