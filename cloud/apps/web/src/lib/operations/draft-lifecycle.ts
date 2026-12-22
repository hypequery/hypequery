import { z } from "zod";

import { actorCan, defineOperation } from "./define";
import { OperationError } from "./errors";
import { draftInput, draftOf, withDraftErrors } from "./utils/drafts";
import { record, sha256Hex as identity } from "./utils/shapes";

/**
 * A named draft's lifecycle as registry operations: read, rename,
 * delete, the archived copy and reopening it, who a change affects, and
 * bringing a draft up to date with Production. Publishing (with holds) is
 * drafts.promote.
 */

/** The draft store's and update's errors; a conflict means the draft or Production moved. */
const draftCall = <T>(run: () => Promise<T>) =>
  withDraftErrors(run, {
    conflict: "The draft or Production changed; read it again.",
    update: true,
  });

export const draftsGet = defineOperation({
  name: "drafts.get",
  summary:
    "Read a draft: its model, revision, whether Production moved since it was based, its saved release and its publish gates.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/drafts/{draft}" },
  input: z.object(draftInput),
  output: z.object({ draft: record }),
  errors: ["DRAFT_NOT_FOUND", "DRAFT_READ_ONLY"],
  handler: async (context, input) => {
    const resource = await draftOf(context, input.draft);
    const [{ loadDraft }, { workingDraftView }] = await Promise.all([
      import("@/lib/semantic-draft/draft/store"),
      import("@/lib/deployments/draft-resource"),
    ]);
    return draftCall(async () => {
      // A read (GET, `readOnlyHint`): the stored draft, never created or claimed.
      const draft = await loadDraft(resource.target, context.actor.userId, input.draft);
      return {
        draft: workingDraftView(draft, resource.named, resource.target),
      };
    });
  },
});

export const draftsRename = defineOperation({
  name: "drafts.rename",
  summary: "Rename a draft. Its id and staging URL stay the same.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  http: { method: "PATCH", path: "/projects/{project}/drafts/{draft}" },
  input: z.object({ ...draftInput, name: z.string() }),
  output: z.object({ draft: z.object({ id: z.string(), name: z.string() }) }),
  errors: ["DRAFT_NOT_FOUND", "DRAFT_NAME_TAKEN", "RELEASE_CHANGE_REFUSED"],
  handler: async (context, input) => {
    await draftOf(context, input.draft);
    const { renameDraft } = await import("@/lib/deployments/draft-admin-service");
    const outcome = await renameDraft(context.actor.organizationId, input.draft, input.name);
    switch (outcome.status) {
      case "renamed":
        return { draft: outcome.draft };
      case "invalid-name":
        throw new OperationError("INVALID_INPUT", outcome.message, [
          { path: "name", message: outcome.message },
        ]);
      case "name-taken":
        throw new OperationError("DRAFT_NAME_TAKEN", "A draft with that name already exists.");
      case "refused":
        throw new OperationError("RELEASE_CHANGE_REFUSED", outcome.message);
      case "not-found":
        throw new OperationError("DRAFT_NOT_FOUND", "There is no draft with that id here.");
    }
  },
});

export const draftsDelete = defineOperation({
  name: "drafts.delete",
  summary:
    "Delete a draft and its staging URL for good. Only its creator can, unless you manage the organisation.",
  scope: "project",
  capability: "deployment:publish",
  destructive: true,
  http: { method: "DELETE", path: "/projects/{project}/drafts/{draft}" },
  input: z.object(draftInput),
  output: z.object({ deleted: z.literal(true) }),
  errors: ["DRAFT_NOT_FOUND", "RELEASE_CHANGE_REFUSED"],
  handler: async (context, input) => {
    await draftOf(context, input.draft);
    const { deleteDraft } = await import("@/lib/deployments/draft-admin-service");
    const deleted = await deleteDraft({
      organizationId: context.actor.organizationId,
      draftId: input.draft,
      userId: context.actor.userId,
      anyCreator: actorCan(context.actor, "organization:manage"),
    });
    if (deleted.status === "refused")
      throw new OperationError("RELEASE_CHANGE_REFUSED", deleted.message);
    if (deleted.status === "not-found") {
      throw new OperationError(
        "DRAFT_NOT_FOUND",
        "There is no draft with that id that you can delete.",
      );
    }
    return { deleted: true as const };
  },
});

export const draftsArchived = defineOperation({
  name: "drafts.archived",
  summary:
    "Read an archived draft: the release it published and whether it can be reopened against current Production.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/drafts/{draft}/archive" },
  input: z.object(draftInput),
  output: z.object({ archive: record }),
  errors: ["DRAFT_NOT_FOUND", "STALE_REVISION"],
  handler: async (context, input) => {
    const resource = await draftOf(context, input.draft);
    const { readArchivedDraft } = await import("@/lib/deployments/draft-archive");
    return draftCall(async () => ({ archive: await readArchivedDraft(resource) }));
  },
});

export const draftsReopen = defineOperation({
  name: "drafts.reopen",
  summary: "Reopen an archived draft as a working draft, from the release you read.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  http: { method: "POST", path: "/projects/{project}/drafts/{draft}/reopen" },
  input: z.object({
    ...draftInput,
    expectedBaseRevision: identity.describe("baseRevision from drafts_archived."),
    expectedReleaseIdentity: identity.describe("releaseIdentity from drafts_archived."),
  }),
  output: z.object({ draft: record }),
  errors: ["DRAFT_NOT_FOUND", "STALE_REVISION", "DRAFT_READ_ONLY"],
  handler: async (context, input) => {
    const resource = await draftOf(context, input.draft);
    const [{ reopenArchivedDraft }, { readManagedBy }] = await Promise.all([
      import("@/lib/deployments/draft-archive"),
      import("@/lib/semantic-draft/draft/store"),
    ]);
    // An app draft can't reopen on a project whose model now lives in a repository.
    const owner = await readManagedBy(resource.target.project.id);
    if (owner !== null && owner !== resource.named.source) {
      throw new OperationError(
        "DRAFT_READ_ONLY",
        owner === "code"
          ? "This project's model lives in a repository."
          : "This code draft belongs to a project now built in hypequery.",
      );
    }
    return draftCall(async () => ({
      draft: await reopenArchivedDraft(resource, {
        expectedBaseRevision: input.expectedBaseRevision,
        expectedReleaseIdentity: input.expectedReleaseIdentity,
      }),
    }));
  },
});

export const draftsImpact = defineOperation({
  name: "drafts.impact",
  summary:
    "Who a saved draft affects: which apps and customers called the datasets, measures and fields it changes or removes, recently.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/drafts/{draft}/impact" },
  input: z.object({
    ...draftInput,
    releaseIdentity: identity.describe("The saved release you reviewed (drafts_review)."),
  }),
  output: z.object({ impact: record }),
  errors: ["DRAFT_NOT_FOUND", "RELEASE_MOVED"],
  handler: async (context, input) => {
    const resource = await draftOf(context, input.draft);
    const moved = () =>
      new OperationError(
        "RELEASE_MOVED",
        "The draft's saved release or Production changed; review it again.",
      );
    if (resource.named.latestReleaseIdentity !== input.releaseIdentity) throw moved();
    const { readDraftConsumerImpact } = await import("@/lib/deployments/impact/draft-impact");
    const impact = await readDraftConsumerImpact(
      resource.target.project.id,
      resource.target.target,
      resource.named,
    );
    if (
      !impact ||
      impact.releaseIdentity !== input.releaseIdentity ||
      impact.publishedRevision !== resource.target.project.currentRevision
    ) {
      throw moved();
    }
    return { impact };
  },
});

const updateIdentities = {
  expectedRevision: z.number().int().positive().describe("workingRevision from drafts_update."),
  expectedBaseRevision: identity.nullable().describe("baseRevision from drafts_update."),
  expectedPublishedRevision: identity.nullable().describe("publishedRevision from drafts_update."),
  expectedReleaseIdentity: identity
    .nullable()
    .describe("latestReleaseIdentity from drafts_update."),
};

export const draftsUpdate = defineOperation({
  name: "drafts.update",
  summary:
    "When Production moved since a draft was based, show the merge onto current Production: what merges cleanly and each conflict to choose.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  http: { method: "GET", path: "/projects/{project}/drafts/{draft}/update" },
  input: z.object(draftInput),
  output: z.object({ update: record }),
  errors: ["DRAFT_NOT_FOUND", "STALE_REVISION", "UPDATE_CONFLICTS", "DRAFT_NOT_READY"],
  handler: async (context, input) => {
    const resource = await draftOf(context, input.draft);
    const { readDraftUpdate } = await import("@/lib/deployments/draft-update");
    return draftCall(async () => ({ update: (await readDraftUpdate(resource)).update }));
  },
});

export const draftsApplyUpdate = defineOperation({
  name: "drafts.applyUpdate",
  summary:
    "Merge a draft onto current Production with the user's choice for each conflict (keep the draft's or Production's). Preview first; apply once every conflict is chosen.",
  scope: "project",
  capability: "deployment:publish",
  destructive: false,
  surfaces: { connectorScope: "build" },
  http: { method: "POST", path: "/projects/{project}/drafts/{draft}/update" },
  input: z.object({
    ...draftInput,
    action: z.enum(["preview", "apply"]),
    ...updateIdentities,
    resolutions: z
      .record(z.string().max(8192), z.enum(["draft", "published"]))
      .describe("Each conflict's key from drafts_update, and which side the user chose."),
  }),
  output: z.object({ update: record.optional(), draft: record.optional() }),
  errors: ["DRAFT_NOT_FOUND", "STALE_REVISION", "UPDATE_CONFLICTS", "DRAFT_NOT_READY"],
  handler: async (context, input) => {
    const resource = await draftOf(context, input.draft);
    const { readDraftUpdate, applyDraftUpdate } = await import("@/lib/deployments/draft-update");
    return draftCall(async () => {
      // Always recomputed from stored state: no client contract is accepted.
      const { update } = await readDraftUpdate(resource, input.resolutions);
      if (
        update.workingRevision !== input.expectedRevision ||
        update.baseRevision !== input.expectedBaseRevision ||
        update.publishedRevision !== input.expectedPublishedRevision ||
        update.latestReleaseIdentity !== input.expectedReleaseIdentity
      ) {
        throw new OperationError(
          "STALE_REVISION",
          "The draft or Production changed; read it again.",
        );
      }
      if (input.action === "preview") return { update };
      if (!update.canApply) {
        throw new OperationError(
          "UPDATE_CONFLICTS",
          "Choose a side for every conflict and fix every validation error before applying.",
        );
      }
      const result = await applyDraftUpdate(resource, update);
      return {
        draft: {
          id: input.draft,
          baseRevision: update.publishedRevision,
          latestReleaseIdentity: null,
          ...result,
        },
      };
    });
  },
});

export const draftsRefreshBase = defineOperation({
  name: "drafts.refreshBase",
  summary:
    "For a code draft whose base Production moved: acknowledge that publishing it will replace current Production as it is, dropping the changes made there since. Nothing is merged.",
  scope: "project",
  capability: "deployment:publish",
  // The dashboard asks for the same acknowledgement with a checkbox.
  destructive: true,
  http: { method: "POST", path: "/projects/{project}/drafts/{draft}/refresh-base" },
  input: z.object({
    ...draftInput,
    expectedBaseRevision: identity.nullable().describe("baseRevision from drafts_review."),
    expectedPublishedRevision: identity.nullable().describe("expectedRevision from drafts_review."),
    expectedReleaseIdentity: identity.describe("releaseIdentity from drafts_review."),
  }),
  output: z.object({ draft: record }),
  errors: ["DRAFT_NOT_FOUND", "STALE_REVISION"],
  handler: async (context, input) => {
    const resource = await draftOf(context, input.draft);
    if (resource.named.source !== "code" || resource.named.archivedAt) {
      throw new OperationError(
        "DRAFT_NOT_FOUND",
        "Only an active code draft can refresh its base.",
      );
    }
    const [{ readDraftReview }, { refreshCodeDraftBase }] = await Promise.all([
      import("@/lib/deployments/draft-review"),
      import("@/lib/deployments/code-draft-base"),
    ]);
    const stale = () =>
      new OperationError("STALE_REVISION", "The draft or Production changed; review it again.");
    const review = await readDraftReview(resource);
    if (
      !review ||
      review.archived ||
      review.baseRevision !== input.expectedBaseRevision ||
      review.expectedRevision !== input.expectedPublishedRevision ||
      review.releaseIdentity !== input.expectedReleaseIdentity
    ) {
      throw stale();
    }
    const updated = await refreshCodeDraftBase({
      expectedBaseRevision: input.expectedBaseRevision,
      expectedPublishedRevision: input.expectedPublishedRevision,
      expectedReleaseIdentity: input.expectedReleaseIdentity,
      organizationId: context.actor.organizationId,
      projectId: resource.target.project.id,
      draftId: input.draft,
    });
    if (!updated) throw stale();
    return {
      draft: {
        id: input.draft,
        baseRevision: input.expectedPublishedRevision,
        latestReleaseIdentity: input.expectedReleaseIdentity,
      },
    };
  },
});
