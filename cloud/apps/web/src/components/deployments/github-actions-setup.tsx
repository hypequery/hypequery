"use client";

import { SectionHeading } from "@/components/ui/page-section";
import { useId, useMemo, useState } from "react";

import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import {
  GITHUB_ACTIONS_ENVIRONMENT,
  githubActionsWorkflow,
  type GitHubActionsDeploymentTarget,
} from "@/lib/deployments/github-actions";
import { useWindowOrigin } from "@/lib/client/browser-state";
import { Input } from "@/components/ui/input";
import {
  DEFAULT_GITHUB_ACTIONS_LAYOUT,
  githubActionsLayoutError,
  type GitHubActionsRepositoryLayout,
} from "@/lib/deployments/github-actions-layout";
import { cn } from "@/lib/utils";

export function GitHubActionsSetup({
  target,
  className,
  heading = true,
}: {
  target: GitHubActionsDeploymentTarget;
  className?: string;
  heading?: boolean;
}) {
  const formId = useId();
  const [layout, setLayout] = useState(DEFAULT_GITHUB_ACTIONS_LAYOUT);
  const layoutError = githubActionsLayoutError(layout);
  const deploymentEndpoint = `${useWindowOrigin() ?? ""}/v1/deployments/submissions`;

  const workflow = useMemo(
    () => (layoutError ? "" : githubActionsWorkflow({ target, deploymentEndpoint, ...layout })),
    [deploymentEndpoint, target, layout, layoutError],
  );

  return (
    <section
      className={cn(heading ? "mt-10" : "", className)}
      aria-labelledby={heading ? "github-actions-heading" : undefined}
    >
      {heading ? (
        <div className="border-b border-border pb-3">
          <SectionHeading
            id="github-actions-heading"
            title="GitHub Actions"
            description="Deploy this project from CI with an explicit, fixed target."
          />
        </div>
      ) : null}

      <ol className="mt-5 space-y-5">
        <li className="flex gap-3">
          <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border-strong font-mono text-base text-text-dim">
            1
          </span>
          <div>
            <p className="text-base font-medium text-foreground">Add the deploy key to GitHub</p>
            <p className="mt-1 text-base leading-relaxed text-muted-foreground">
              In repository settings, create a GitHub environment named{" "}
              <code className="font-mono text-foreground">{GITHUB_ACTIONS_ENVIRONMENT}</code> and
              add the key as <code className="font-mono text-foreground">HYPEQUERY_API_TOKEN</code>.
              GitHub environment protection can require approval before this job runs.
            </p>
          </div>
        </li>

        <li className="flex gap-3">
          <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border-strong font-mono text-base text-text-dim">
            2
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-base font-medium text-foreground">Add the workflow</p>
            <p className="mt-1 text-base leading-relaxed text-muted-foreground">
              Configure your repository layout, then save this workflow. Paths are relative to the
              repository root; the entrypoint is relative to the source directory.
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {(
                [
                  ["branch", "Deploy branch", "Exact branch that triggers a deploy."],
                  [
                    "installDirectory",
                    "Install directory",
                    "Directory containing the workspace lockfile.",
                  ],
                  ["sourceDirectory", "Source directory", "Directory to run the CLI from."],
                  ["sourcePath", "Entrypoint", "Path to cloud.ts from the source directory."],
                ] satisfies [keyof GitHubActionsRepositoryLayout, string, string][]
              ).map(([key, label, hint]) => (
                <div key={key}>
                  <label className="text-base font-medium" htmlFor={`${formId}-${key}`}>
                    {label}
                  </label>
                  <Input
                    id={`${formId}-${key}`}
                    value={layout[key]}
                    className="mt-1"
                    onChange={(event) =>
                      setLayout((current) => ({ ...current, [key]: event.target.value }))
                    }
                  />
                  <p className="mt-1 text-base text-text-dim">{hint}</p>
                </div>
              ))}
            </div>
            {layoutError ? (
              <p role="alert" className="mt-3 text-base text-destructive">
                {layoutError}
              </p>
            ) : (
              <CopyableCodeBlock
                label={`.github/workflows/hypequery-${encodeURIComponent(target.project)}-${GITHUB_ACTIONS_ENVIRONMENT}.yml`}
                code={workflow}
                className="mt-3"
              />
            )}
          </div>
        </li>
      </ol>

      <p className="mt-4 text-base leading-relaxed text-text-dim">
        To deploy another project from the same branch, create a key while that project is selected
        and add a separate workflow with its own explicit target.
      </p>
    </section>
  );
}
