import { ClickHouseConnectionError } from "@/lib/clickhouse/test-connection";
import { OperationError } from "@/lib/operations/errors";
import { connectionFailure } from "@/lib/operations/utils/connection-failure";
import { openDraftSession } from "@/lib/assistant/draft-session";
import {
  SemanticDraftConnectionError,
  SemanticDraftNotFoundError,
  SemanticDraftReadOnlyError,
} from "@/lib/semantic-draft/draft/draft-errors";
import type { DraftTools } from "./executor";
import { draftMcpTool, draftToolSpecs, isReadOnlyDraftTool, runDraftTool } from "./draft-tools";

/**
 * Draft tools for the connector: the member's working draft (or the one
 * named), opened with edits applied directly. Claude asks the member in its
 * own chat before changing anything, as the instructions say.
 */
export function connectorDraftTools(): DraftTools {
  return {
    tools: draftToolSpecs().map(draftMcpTool),
    run: async ({ name, args, target, actor, requestId }) => {
      const { draft: draftId, ...toolInput } = args;
      if (draftId !== undefined && typeof draftId !== "string") {
        throw new OperationError("INVALID_INPUT", "draft must be a draft id.", [
          { path: "draft", message: "Expected a string" },
        ]);
      }
      try {
        const session = await openDraftSession({
          target,
          organizationId: actor.organizationId,
          userId: actor.userId,
          ...(draftId ? { draftId } : {}),
          approval: "auto",
          // A read-only tool runs without the member being asked, so it opens
          // what exists and never creates a draft or claims the project.
          create: !isReadOnlyDraftTool(name),
        });
        if (session.draft.archived) {
          throw new OperationError("DRAFT_NOT_FOUND", "That draft is archived; reopen it first.");
        }
        return await runDraftTool(
          name,
          toolInput,
          session.mode,
          { projectId: target.project.id, userId: actor.userId, ...session.context },
          requestId,
        );
      } catch (error) {
        if (error instanceof SemanticDraftReadOnlyError) {
          throw new OperationError(
            "DRAFT_READ_ONLY",
            "This project is managed by code deploys; change it in its repository.",
          );
        }
        if (error instanceof SemanticDraftNotFoundError) {
          throw new OperationError("DRAFT_NOT_FOUND", error.message);
        }
        if (error instanceof SemanticDraftConnectionError) {
          throw new OperationError("CONNECTION_NOT_SAVED", error.message);
        }
        if (error instanceof ClickHouseConnectionError) {
          throw connectionFailure(error.kind, error.message);
        }
        throw error;
      }
    },
  };
}
