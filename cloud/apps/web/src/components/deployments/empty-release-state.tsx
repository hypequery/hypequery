import type { RemixiconComponentType } from "@remixicon/react";

import { DeployReleaseDialog } from "@/components/deployments/deploy-release-dialog";
import type { GitHubActionsDeploymentTarget } from "@/lib/deployments/github-actions";
import { cn } from "@/lib/utils";

export function EmptyReleaseState({
  icon: Icon,
  target,
  canDeploy,
  className,
}: {
  icon: RemixiconComponentType;
  target: GitHubActionsDeploymentTarget;
  canDeploy: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn("flex flex-col items-center justify-center px-6 py-16 text-center", className)}
    >
      <div className="flex size-10 items-center justify-center rounded-full bg-bg-alt text-text-dim">
        <Icon className="size-4" />
      </div>
      <h2 className="mt-4 text-lg font-medium text-foreground">No release deployed</h2>
      <p className="mt-2 max-w-sm text-base leading-relaxed text-muted-foreground">
        Deploy a release to make your data model and APIs available.
      </p>
      {canDeploy ? (
        <DeployReleaseDialog target={target} triggerClassName="mt-5 text-base" />
      ) : (
        <p className="mt-4 text-base text-text-dim">Ask an admin to deploy a release.</p>
      )}
    </div>
  );
}
