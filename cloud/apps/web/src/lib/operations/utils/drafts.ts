import { z } from "zod";

import type { OperationContext } from "../define";
import { OperationError } from "../errors";
import { connectionFailure } from "./connection-failure";
import { uuid } from "./shapes";

/** What every operation on one draft takes. */
export const draftInput = { project: z.string(), draft: uuid };

/** The draft, if it is one of this project's, with the acting member. */
export async function draftOf(context: OperationContext<"project">, draftId: string) {
  const { loadDraftResource } = await import("@/lib/deployments/draft-resource");
  const resource = await loadDraftResource(context.actor.organizationId, draftId);
  if (!resource || resource.target.project.id !== context.project.project.id) {
    throw new OperationError("DRAFT_NOT_FOUND", "There is no draft with that id here.");
  }
  return { ...resource, userId: context.actor.userId };
}

/**
 * A working draft an operation may change: not archived and, when the caller
 * read a revision, still at it.
 */
export function assertWorkingDraft(
  draft: { readonly archived: boolean; readonly revision: number },
  expectedRevision?: number,
): void {
  if (draft.archived) {
    throw new OperationError("DRAFT_NOT_FOUND", "That draft is archived; reopen it first.");
  }
  if (expectedRevision !== undefined && draft.revision !== expectedRevision) {
    throw new OperationError("STALE_REVISION", "The draft changed since you read it.");
  }
}

type DraftErrorMapping = {
  /** STALE_REVISION's message when the draft moved; without it a conflict isn't mapped. */
  readonly conflict?: string;
  /** A missing ClickHouse connection as CONNECTION_NOT_SAVED, and a failing one by its cause. */
  readonly connection?: true;
  /** draft-update's refusals: a real conflict as UPDATE_CONFLICTS, the rest DRAFT_NOT_READY. */
  readonly update?: true;
};

/**
 * The draft store's errors as operation errors: read-only and not-found
 * always, the rest as asked. Each caller keeps its own wording.
 */
export async function withDraftErrors<T>(
  run: () => Promise<T>,
  mapping: DraftErrorMapping = {},
): Promise<T> {
  const [errors, update, clickhouse] = await Promise.all([
    import("@/lib/semantic-draft/draft/draft-errors"),
    mapping.update ? import("@/lib/deployments/draft-update") : null,
    mapping.connection ? import("@/lib/clickhouse/test-connection") : null,
  ]);
  try {
    return await run();
  } catch (error) {
    // Only a real conflict asks the user to pick sides; the rest (already up
    // to date, archived, invalid contract) are about the draft itself.
    if (update && error instanceof update.DraftUpdateInputError) {
      throw new OperationError(
        error.kind === "conflict" ? "UPDATE_CONFLICTS" : "DRAFT_NOT_READY",
        error.message,
      );
    }
    if (error instanceof errors.SemanticDraftReadOnlyError) {
      throw new OperationError("DRAFT_READ_ONLY", "This project is managed by code deploys.");
    }
    if (error instanceof errors.SemanticDraftNotFoundError) {
      throw new OperationError("DRAFT_NOT_FOUND", error.message);
    }
    if (mapping.conflict !== undefined && error instanceof errors.SemanticDraftConflictError) {
      throw new OperationError("STALE_REVISION", mapping.conflict);
    }
    if (mapping.connection && error instanceof errors.SemanticDraftConnectionError) {
      throw new OperationError("CONNECTION_NOT_SAVED", error.message);
    }
    if (clickhouse && error instanceof clickhouse.ClickHouseConnectionError) {
      throw connectionFailure(error.kind, error.message);
    }
    throw error;
  }
}
