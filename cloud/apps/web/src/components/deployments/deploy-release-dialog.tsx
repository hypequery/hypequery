"use client";

import type { ComponentProps } from "react";
import {
  RiGitBranchLine as GitBranch,
  RiRocketLine as Rocket,
  RiTerminalBoxLine as Terminal,
} from "@remixicon/react";

import { DeploymentCredentialManager } from "@/components/credentials/deployment-credential-manager";
import { DeploymentInstructionStep } from "@/components/deployments/deployment-instruction-step";
import { GitHubActionsSetup } from "@/components/deployments/github-actions-setup";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAppOrigin } from "@/lib/client/browser-state";
import { deploymentCliInstructions } from "@/lib/deployments/cli-instructions";
import type { GitHubActionsDeploymentTarget } from "@/lib/deployments/github-actions";

export function DeployReleaseDialog({
  target,
  triggerVariant = "default",
  triggerSize = "sm",
  triggerClassName,
}: {
  target: GitHubActionsDeploymentTarget;
  triggerVariant?: ComponentProps<typeof Button>["variant"];
  triggerSize?: Exclude<ComponentProps<typeof Button>["size"], "icon">;
  triggerClassName?: string;
}) {
  const cloudOrigin = useAppOrigin();
  const deploymentEndpoint = `${cloudOrigin}/v1/deployments/submissions`;

  const commands = deploymentCliInstructions({
    target,
    cloudOrigin,
    deploymentEndpoint,
  });

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant={triggerVariant}
          size={triggerSize}
          className={triggerClassName}
        >
          <Rocket className="size-3.5" />
          Deploy release
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100vh-2rem)] max-w-4xl overflow-y-auto overflow-x-hidden p-0">
        <DialogHeader className="border-b border-border px-6 pb-5 pt-6 pr-12">
          <DialogTitle>Deploy a release</DialogTitle>
          <DialogDescription>
            Upload your data model to{" "}
            <code className="font-mono text-foreground">{target.project}</code>. The release is
            validated before it becomes available.
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="terminal" className="px-6 pb-7">
          <TabsList aria-label="Deployment method" className="pt-1">
            <TabsTrigger value="terminal" className="gap-2">
              <Terminal className="size-3.5" />
              Terminal
            </TabsTrigger>
            <TabsTrigger value="github-actions" className="gap-2">
              <GitBranch className="size-3.5" />
              GitHub Actions
            </TabsTrigger>
          </TabsList>

          <TabsContent value="terminal" className="animate-fade-slide-in">
            <DeploymentInstructionStep
              number={1}
              title="Sign in to hypequery"
              description="The CLI opens a browser and authorizes deployments to this project. You can safely run this again if you are already signed in."
              command={commands.login}
            />
            <DeploymentInstructionStep
              number={2}
              title="Deploy the data model"
              description="Run this from your project root. Replace analytics/cloud.ts if your hypequery publication lives elsewhere."
              command={commands.deploy}
            />
            <p className="mt-5 text-base leading-relaxed text-text-dim">
              This page refreshes automatically while the release is uploading, validating, and
              activating.
            </p>
          </TabsContent>

          <TabsContent value="github-actions" className="animate-fade-slide-in">
            <DeploymentCredentialManager className="mt-5" showList={false} />
            <GitHubActionsSetup target={target} heading={false} className="mt-7" />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
