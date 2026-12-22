import { AsyncLocalStorage } from "node:async_hooks";
import { DeploymentIntakeError } from "@hypequery/deployment";
import { sql } from "drizzle-orm";
import { db } from "@/db";

const directDeployment = new AsyncLocalStorage<boolean>();
export function withDirectDeployment<T>(callback: () => T) {
  return directDeployment.run(true, callback);
}
export function isDirectDeployment() {
  return directDeployment.getStore() === true;
}

/**
 * The project's model lives with the other authoring source (0020 §6). Still an
 * intake conflict for routes; callers that tell the user why can catch it alone.
 */
export class ProjectOwnershipError extends DeploymentIntakeError {
  constructor(message: string) {
    super("HQ_INTAKE_CONFLICT", message);
    this.name = "ProjectOwnershipError";
  }
}

/**
 * Mark an unowned project as built in the app when its first draft is made, so
 * the dashboard shows the app editor. It never changes an owner and never
 * refuses: the owner follows the live release (decision 0020 §5), which is
 * set when a release is activated. An assisted code setup stays unowned while
 * it prepares a model to export.
 */
export async function claimProjectAuthoringSource(
  projectId: string,
  source: "code" | "chat",
  options: { preparing?: boolean } = {},
) {
  const preparing = source === "chat" && options.preparing === true;
  await db.execute(sql`
    UPDATE project
    SET managed_by = ${source}
    WHERE id = ${projectId}
      AND managed_by IS NULL
      AND NOT (${preparing}
        AND onboarding_preference IS NOT DISTINCT FROM '{"deployment":"code","startingPoint":"assisted"}'::jsonb
        AND current_revision IS NULL)
  `);
}

/** A model that lives in a repository takes no app release, except by rolling back to one (0020 §5). */
export async function assertCloudMayPublish(projectId: string) {
  const owner = await db.execute(sql`
    SELECT p.managed_by FROM project p WHERE p.id = ${projectId}
  `);
  if ((owner.rows[0] as { managed_by?: string } | undefined)?.managed_by === "code") {
    throw new ProjectOwnershipError(
      "This project's model lives in a repository, so it is managed in code and can only be published by deploying from there.",
    );
  }
}
