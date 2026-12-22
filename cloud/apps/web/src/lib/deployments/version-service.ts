import type { DeploymentActivationRecord } from "@hypequery/deployment";

import { readPublishedDeploymentContract } from "@/lib/control-plane/active-contract";
import { postgresDeploymentActivationRegistry } from "@/lib/control-plane/postgres";
import { withVersionActivation } from "@/lib/control-plane/version-activation";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { getPublishedVersion, listPublishedVersions, parseVersionLabel } from "./versions";

/**
 * A project's published versions, for every caller: the dashboard's routes
 * today, and the operation registry, CLI and connector next. The
 * caller has already authorized the member; these functions take the project
 * explicitly and never read a selection cookie.
 */
export type ProjectVersion = NonNullable<Awaited<ReturnType<typeof getPublishedVersion>>>;

export type VersionReadOutcome =
  | {
      readonly status: "found";
      readonly version: ProjectVersion;
      readonly contract: NonNullable<
        Awaited<ReturnType<typeof readPublishedDeploymentContract>>
      >["deployment"];
    }
  | { readonly status: "not-found" }
  | { readonly status: "unavailable" };

export type RollbackOutcome =
  | { readonly status: "conflict"; readonly current: DeploymentActivationRecord | null }
  | {
      readonly status: "activated" | "already-active";
      readonly activation: DeploymentActivationRecord;
      readonly version: ProjectVersion;
    };

export function listProjectVersions(
  target: ProvisionedDeploymentTarget,
  limit: number,
  before?: number,
) {
  return listPublishedVersions(target.project.id, limit, before);
}

/** A published version by its `vN` label, or undefined when there is none. */
export async function findProjectVersion(
  target: ProvisionedDeploymentTarget,
  label: string,
): Promise<ProjectVersion | undefined> {
  const number = parseVersionLabel(label);
  return number === null ? undefined : await getPublishedVersion(target.project.id, number);
}

export async function readProjectVersion(
  target: ProvisionedDeploymentTarget,
  label: string,
): Promise<VersionReadOutcome> {
  const version = await findProjectVersion(target, label);
  if (!version) return { status: "not-found" };
  const snapshot = await readPublishedDeploymentContract(
    target.target,
    version.firstActivationRevision,
  );
  if (!snapshot) return { status: "unavailable" };
  return { status: "found", version, contract: snapshot.deployment };
}

/**
 * Makes an earlier version live again. `expectedRevision` is the revision the
 * caller saw as live, so a rollback never overwrites a newer publish. Throws
 * `DeploymentActivationError` when Core refuses the activation.
 */
export async function rollbackProjectVersion(input: {
  readonly target: ProvisionedDeploymentTarget;
  readonly userId: string;
  readonly version: ProjectVersion;
  readonly expectedRevision: string;
}): Promise<RollbackOutcome> {
  const { version } = input;
  const result = await withVersionActivation(
    { userId: input.userId, rollbackVersion: version.number },
    () =>
      postgresDeploymentActivationRegistry.activate({
        target: input.target.target,
        releaseIdentity: version.releaseIdentity,
        expectedRevision: input.expectedRevision,
      }),
  );
  if (result.status === "conflict") return { status: "conflict", current: result.current };
  return { status: result.status, activation: result.activation, version };
}
