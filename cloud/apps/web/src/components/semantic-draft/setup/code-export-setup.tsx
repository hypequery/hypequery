"use client";

import { Button } from "@/components/ui/button";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { GitHubActionsSetup } from "@/components/deployments/github-actions-setup";
import { DeploymentInstructionStep } from "@/components/deployments/deployment-instruction-step";
import { deploymentCliInstructions } from "@/lib/deployments/cli-instructions";
import { HYPEQUERY_CLI_VERSION } from "@/lib/code/cli";
import type { GitHubActionsDeploymentTarget } from "@/lib/deployments/github-actions";
import { useAppOrigin } from "@/lib/client/browser-state";
import { useRouter } from "next/navigation";

export type ExportedPublication = {
  source: string;
  identity: string;
  revision: number;
  target: GitHubActionsDeploymentTarget;
};

export function CodeExportSetup({ publication }: { publication: ExportedPublication }) {
  const origin = useAppOrigin();
  const router = useRouter();
  const commands = deploymentCliInstructions({
    target: publication.target,
    cloudOrigin: origin,
    deploymentEndpoint: `${origin}/v1/deployments/submissions`,
  });
  return (
    <section
      className="space-y-5 rounded-xl border border-border p-4"
      aria-label="Deploy your exported model"
    >
      <div className="space-y-2">
        <h2 className="text-lg font-semibold">Your model is ready to deploy from code</h2>
        <p className="text-base text-muted-foreground">
          Save this file as <code>analytics/cloud.ts</code> in your repository. It contains the
          reviewed model as a declarative hypequery publication, including access and tenant rules.
          Connection credentials stay in hypequery. Your model remains here until you deploy; your
          first code deployment makes the project code-managed.
        </p>
        <Button
          size="default"
          variant="outline"
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob([publication.source], { type: "text/plain;charset=utf-8" }),
            );
            const link = document.createElement("a");
            link.href = url;
            link.download = "cloud.ts";
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 0);
          }}
        >
          Download cloud.ts
        </Button>
        <div className="max-h-80 overflow-auto">
          <CopyableCodeBlock label="analytics/cloud.ts" code={publication.source} />
        </div>
      </div>
      <p className="text-base text-muted-foreground">
        Use a Node.js project with a package.json. For reproducible CI, install the CLI and commit
        your package-manager lockfile.
      </p>
      <CopyableCodeBlock
        label="Install the CLI"
        language="shell"
        code={`npm install --save-dev @hypequery/cli@${HYPEQUERY_CLI_VERSION}`}
      />
      <DeploymentInstructionStep
        number={1}
        title="Sign in to the project"
        description="An Admin can authorize CLI login. Developers can use an Admin-issued deploy key."
        command={commands.login}
      />
      <DeploymentInstructionStep
        number={2}
        title="Deploy the exported model"
        description="Run this from the repository root. A successful deployment makes the code publication live."
        command={commands.deploy}
      />
      <GitHubActionsSetup target={publication.target} />
      <Button size="default" variant="outline" onClick={() => router.refresh()}>
        Check deployment
      </Button>
    </section>
  );
}
