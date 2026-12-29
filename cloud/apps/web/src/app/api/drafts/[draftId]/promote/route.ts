import { DeploymentActivationError } from "@hypequery/deployment";
import { z } from "zod";

import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import { can } from "@/lib/organizations/capabilities";
import {
  activationErrorResponse,
  noStoreJson as json,
} from "@/lib/deployments/activation-response";
import { promoteDraft } from "@/lib/deployments/promote-service";
import { seesDraftDatasets } from "@/lib/deployments/draft-resource";
import { NEEDS_EVERY_DATASET_TO_PUBLISH } from "@/lib/dataset-access/member";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// A code draft whose number checks haven't run runs them before activating.
export const maxDuration = 60;

const identitySchema = z.string().regex(SHA256_HEX);
const promoteSchema = z
  .object({
    releaseIdentity: identitySchema,
    expectedRevision: identitySchema.nullable(),
    expectedWorkingRevision: z.number().int().positive().optional(),
    takeOwnership: z.boolean().optional(),
  })
  .strict();

/**
 * Activates the exact release the caller reviewed, never "whatever is latest".
 * The draft keeps existing; a later save only moves its pointer.
 */
export async function POST(request: Request, { params }: { params: Promise<{ draftId: string }> }) {
  if (!isSameOriginRequest(request)) return json({ error: "Invalid request origin." }, 403);

  const context = await getOrganizationRequestContext(request);
  if (!context) return json({ error: "Sign in to manage deployments." }, 401);
  if (!can(context.membership.role, "deployment:publish")) {
    return json({ error: "Your role cannot manage drafts." }, 403);
  }

  const parsed = promoteSchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Enter valid deployment activation details." }, 400);

  const { draftId } = await params;
  if (!(await seesDraftDatasets(context.organization.id, draftId, context.session.user.id)))
    return json({ error: NEEDS_EVERY_DATASET_TO_PUBLISH }, 403);
  try {
    const outcome = await promoteDraft({
      organizationId: context.organization.id,
      userId: context.session.user.id,
      draftId,
      ...parsed.data,
    });
    switch (outcome.status) {
      case "not-found":
        return json({ error: "Draft not found." }, 404);
      case "release-changed":
        return json({ error: "This draft was saved again since you reviewed it." }, 409);
      case "base-changed":
        return json(
          {
            error:
              "Production has changed since this draft was created. Update this draft before publishing.",
          },
          409,
        );
      case "working-changed":
        return json(
          { error: "This working draft changed. Review it again before publishing." },
          409,
        );
      case "not-verified-subset":
        return json(
          {
            error:
              "This release contains held measures or is not the current verified subset. Publish again to check what's ready.",
            held: outcome.held,
            blockingReasons: outcome.blockingReasons,
          },
          422,
        );
      case "checks-failed":
        return json({ error: outcome.error, failures: outcome.failures }, 422);
      case "held-measures":
        return json(
          { error: "Resolve or remove held measures before publishing.", issues: outcome.issues },
          422,
        );
      case "empty":
        return json({ error: "Add a dataset before publishing." }, 400);
      case "conflict":
        return json(
          {
            error: "Production or this draft changed. Update this draft before publishing.",
            reason: outcome.reason,
            current: outcome.current,
          },
          409,
        );
      case "ownership-change":
        return json(
          {
            error:
              "The live model was built in hypequery. Publishing this code draft replaces it, and the project is then managed in code. Publish it from the draft's review, which asks you to confirm.",
            ownershipChange: true,
          },
          409,
        );
      default:
        return json(
          {
            status: outcome.status,
            draftArchived: outcome.draftArchived,
            activation: outcome.activation,
            version: outcome.version,
          },
          outcome.status === "activated" ? 201 : 200,
        );
    }
  } catch (error) {
    if (error instanceof DeploymentActivationError) return activationErrorResponse(error);
    console.error("Draft promotion failed.", error);
    return json({ error: "Could not update the active deployment." }, 500);
  }
}
