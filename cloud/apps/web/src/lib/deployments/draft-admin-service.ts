import { DeploymentIntakeError } from "@hypequery/deployment";
import { and, eq, inArray, isNull } from "drizzle-orm";

import { db } from "@/db";
import { deploymentActivations, deploymentDrafts, projects, semanticDrafts } from "@/db/schema";
import { validateDraftName } from "@/lib/control-plane/drafts";
import { draftManagementRefusal } from "./draft-status";

/**
 * Renaming and deleting a named draft: shared by the dashboard's draft route
 * and the registry operations, so both apply the same rules.
 */

function inOrganization(draftId: string, organizationId: string) {
  return and(
    eq(deploymentDrafts.id, draftId),
    inArray(
      deploymentDrafts.projectId,
      db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.organizationId, organizationId)),
    ),
  );
}

/** The facts `draftManagementRefusal` decides on, read in one query. */
async function managedDraft(draftId: string, organizationId: string) {
  const [row] = await db
    .select({
      source: deploymentDrafts.source,
      archivedAt: deploymentDrafts.archivedAt,
      workingArchivedAt: semanticDrafts.archivedAt,
      createdByUserId: deploymentDrafts.createdByUserId,
      latestReleaseIdentity: deploymentDrafts.latestReleaseIdentity,
      currentRevision: projects.currentRevision,
      currentReleaseIdentity: deploymentActivations.releaseIdentity,
    })
    .from(deploymentDrafts)
    .innerJoin(projects, eq(projects.id, deploymentDrafts.projectId))
    .leftJoin(semanticDrafts, eq(semanticDrafts.deploymentDraftId, deploymentDrafts.id))
    .leftJoin(
      deploymentActivations,
      and(
        eq(deploymentActivations.projectId, projects.id),
        eq(deploymentActivations.revision, projects.currentRevision),
      ),
    )
    .where(and(eq(deploymentDrafts.id, draftId), eq(projects.organizationId, organizationId)))
    .limit(1);
  if (!row) return undefined;
  return {
    ...row,
    refusal: (action: "rename" | "delete") =>
      draftManagementRefusal(action, {
        source: row.source,
        archived: Boolean(row.archivedAt || row.workingArchivedAt),
        currentRevision: row.currentRevision,
        releaseIsLive:
          row.latestReleaseIdentity !== null &&
          row.latestReleaseIdentity === row.currentReleaseIdentity,
      }),
  };
}

function isUniqueViolation(error: unknown): boolean {
  const { code, cause } = error as { code?: string; cause?: { code?: string } };
  return (code ?? cause?.code) === "23505";
}

export type RenameDraftOutcome =
  | { readonly status: "renamed"; readonly draft: { readonly id: string; readonly name: string } }
  | { readonly status: "invalid-name"; readonly message: string }
  | { readonly status: "name-taken" }
  | { readonly status: "refused"; readonly message: string }
  | { readonly status: "not-found" };

/** Renames only the label: the id, and so the staging URL, stay the same. */
export async function renameDraft(
  organizationId: string,
  draftId: string,
  rawName: string,
): Promise<RenameDraftOutcome> {
  let name: string;
  try {
    name = validateDraftName(rawName);
  } catch (error) {
    if (error instanceof DeploymentIntakeError) {
      return { status: "invalid-name", message: error.message };
    }
    throw error;
  }
  const draft = await managedDraft(draftId, organizationId);
  if (!draft) return { status: "not-found" };
  const refusal = draft.refusal("rename");
  if (refusal) return { status: "refused", message: refusal };
  try {
    const updated = await db
      .update(deploymentDrafts)
      .set({ name, updatedAt: new Date() })
      .where(and(inOrganization(draftId, organizationId), isNull(deploymentDrafts.archivedAt)))
      .returning({ id: deploymentDrafts.id, name: deploymentDrafts.name });
    return updated[0] ? { status: "renamed", draft: updated[0] } : { status: "not-found" };
  } catch (error) {
    if (isUniqueViolation(error)) return { status: "name-taken" };
    throw error;
  }
}

export type DeleteDraftOutcome =
  | { readonly status: "deleted" }
  | { readonly status: "refused"; readonly message: string }
  | { readonly status: "not-found" };

/**
 * Hard delete: the gateway answers 404 on the staging URL right after. Only
 * the draft's creator, unless `anyCreator` (organisation managers). Refuses
 * the pre-first-publish working copy and a draft whose release is live.
 * Inbox feedback that waited in it goes back to open.
 */
export async function deleteDraft(input: {
  readonly organizationId: string;
  readonly draftId: string;
  readonly userId: string;
  readonly anyCreator: boolean;
}): Promise<DeleteDraftOutcome> {
  const draft = await managedDraft(input.draftId, input.organizationId);
  if (!draft || (!input.anyCreator && draft.createdByUserId !== input.userId))
    return { status: "not-found" };
  const refusal = draft.refusal("delete");
  if (refusal) return { status: "refused", message: refusal };
  const deleted = await db
    .delete(deploymentDrafts)
    .where(
      and(
        inOrganization(input.draftId, input.organizationId),
        input.anyCreator ? undefined : eq(deploymentDrafts.createdByUserId, input.userId),
      ),
    )
    .returning({ id: deploymentDrafts.id, projectId: deploymentDrafts.projectId });
  const gone = deleted[0];
  if (!gone) return { status: "not-found" };
  // Feedback waiting in the draft is open again: it won't ship with it.
  await import("@/lib/chat-record/feedback")
    .then((feedback) =>
      feedback.reopenDraftFeedback({ projectId: gone.projectId, draftId: gone.id }),
    )
    .catch((error: unknown) =>
      console.error("Could not reopen the draft's feedback.", { name: (error as Error)?.name }),
    );
  return { status: "deleted" };
}
