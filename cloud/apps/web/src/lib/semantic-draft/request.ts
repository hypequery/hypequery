import {
  ClickHouseConnectionError,
  savedConnectionUnusable,
} from "@/lib/clickhouse/test-connection";
import { can, type Capability } from "@/lib/organizations/capabilities";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { json } from "@/lib/http/json";
import { LimitedHistoryError } from "@/lib/dataset-access/history-error";
import { NEEDS_EVERY_DATASET, seesEveryDataset } from "@/lib/dataset-access/member";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import {
  SemanticDraftNotFoundError,
  SemanticDraftConflictError,
  SemanticDraftConnectionError,
  SemanticDraftReadOnlyError,
} from "./draft/store";

// The draft routes import json from here with the draft helpers (and their tests mock it here).
export { json };

/**
 * The org member allowed to activate releases on the default target, which is
 * who may edit and publish its AI draft. Every request must be same-origin:
 * mutations by `Origin`; reads also by `Sec-Fetch-Site`, since browsers send
 * no `Origin` on a same-origin GET. Production's chat asks for `chat:ask`
 * instead, which Analysts hold too; a request naming a draft still needs
 * `deployment:publish`.
 */
export async function authorizeSemanticDraftRequest(
  request: Request,
  mutation: boolean,
  capability: Capability = "deployment:publish",
) {
  const sameOrigin =
    isSameOriginRequest(request) ||
    (!mutation && request.headers.get("sec-fetch-site") === "same-origin");
  if (!sameOrigin) {
    return { response: json({ error: "Invalid request origin." }, 403) } as const;
  }
  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return { response: json({ error: "Sign in to edit the data model." }, 401) } as const;
  }
  if (!can(context.membership.role, capability)) {
    return {
      response: json(
        {
          error:
            capability === "deployment:publish"
              ? "Your role cannot edit the data model."
              : "Your role cannot use the chat.",
        },
        403,
      ),
    } as const;
  }
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) {
    return { response: json({ error: "Deployment target not found." }, 404) } as const;
  }
  const draftId =
    request.headers.get("x-hypequery-draft-id") ??
    new URL(request.url).searchParams.get("draft") ??
    undefined;
  if (
    draftId !== undefined &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(draftId)
  ) {
    return { response: json({ error: "Enter a valid draft ID." }, 400) } as const;
  }
  if (draftId !== undefined && !can(context.membership.role, "deployment:publish")) {
    return { response: json({ error: "Your role cannot edit the data model." }, 403) } as const;
  }
  const userId = context.session.user.id;
  // A draft holds every table's columns, samples and SQL, so it can't be narrowed to a member.
  if (
    (draftId !== undefined || capability === "deployment:publish") &&
    !(await seesEveryDataset(target.project.id, userId))
  )
    return { response: json({ error: NEEDS_EVERY_DATASET }, 403) } as const;
  return { context, target, draftId, userId } as const;
}

/** Maps draft store and discovery failures; anything else is a 500. */
export function draftErrorResponse(error: unknown, action: string) {
  if (error instanceof LimitedHistoryError) return json({ error: error.message }, 403);
  if (error instanceof SemanticDraftNotFoundError) return json({ error: error.message }, 404);
  if (error instanceof SemanticDraftConflictError) return json({ error: error.message }, 409);
  if (error instanceof SemanticDraftReadOnlyError) {
    return json({ error: error.message, managedBy: "code" }, 409);
  }
  if (error instanceof SemanticDraftConnectionError) return json({ error: error.message }, 409);
  if (error instanceof ClickHouseConnectionError) {
    // ClickHouse was never tried, so "could not be reached" would be wrong.
    if (savedConnectionUnusable(error)) return json({ error: error.message }, 502);
    return json({ error: `ClickHouse could not be reached: ${error.message}` }, 502);
  }
  console.error(`Semantic draft ${action} failed.`, error);
  return json({ error: `Could not ${action}.` }, 500);
}
