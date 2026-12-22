import { eq } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
import { listProjectDrafts } from "@/lib/deployments/drafts";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";

/**
 * Until a project's first publish a member has one working copy
 * (decision 0014 §3): the drafts list and New draft are hidden, and
 * the API refuses a second chat draft. Returns the refusal, or null when a new
 * draft may be created: the project has been published, or this member
 * has no open chat draft on it yet (their first one is created normally).
 */
export async function firstPublishDraftRefusal(
  target: Pick<ProvisionedDeploymentTarget, "project">,
  userId: string,
): Promise<string | null> {
  if (target.project.currentRevision) return null;
  // The target may predate a publish that just happened; the stored revision decides.
  const [stored] = await db
    .select({ currentRevision: projects.currentRevision })
    .from(projects)
    .where(eq(projects.id, target.project.id))
    .limit(1);
  if (stored?.currentRevision) return null;
  const drafts = await listProjectDrafts(target.project.id);
  const working = drafts.find(
    (draft) => draft.source === "chat" && draft.createdByUserId === userId,
  );
  return working
    ? `Publish your first version before starting another draft. Keep working in ${working.name}.`
    : null;
}
