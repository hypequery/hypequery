import { prepareDraftContract } from "@/lib/contracts";
import {
  authorizeDraftResource,
  seesDraftDatasets,
  workingDraftView,
  draftResourceError,
} from "@/lib/deployments/draft-resource";
import { NEEDS_EVERY_DATASET } from "@/lib/dataset-access/member";
import { MAX_MODEL_BODY_BYTES, readJson } from "@/lib/http/bounded-body";
import { loadOrCreateDraft, saveDraftContract } from "@/lib/semantic-draft/draft/store";
import { staticGates } from "@/lib/semantic-draft/checks/gates";
import { withEndpointPaths } from "@hypequery/onboard-engine/endpoint-paths";
import { z } from "zod";

import { deleteDraft, renameDraft } from "@/lib/deployments/draft-admin-service";
import { can } from "@/lib/organizations/capabilities";
import { noStoreJson as json } from "@/lib/deployments/activation-response";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const renameSchema = z.object({ name: z.string() }).strict();

type Params = { params: Promise<{ draftId: string }> };

async function authorize(request: Request) {
  if (!isSameOriginRequest(request))
    return { error: json({ error: "Invalid request origin." }, 403) };
  const context = await getOrganizationRequestContext(request);
  if (!context) return { error: json({ error: "Sign in to manage deployments." }, 401) };
  if (!can(context.membership.role, "deployment:publish")) {
    return {
      error: json({ error: "Your role cannot manage drafts." }, 403),
    };
  }
  return {
    organizationId: context.organization.id,
    role: context.membership.role,
    userId: context.session.user.id,
  };
}

/** Renames only the label: the id, and so the staging URL, stay the same. */
export async function PATCH(request: Request, { params }: Params) {
  const auth = await authorize(request);
  if (auth.error) return auth.error;

  const parsed = renameSchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Enter a draft name." }, 400);

  const { draftId } = await params;
  if (!(await seesDraftDatasets(auth.organizationId, draftId, auth.userId)))
    return json({ error: NEEDS_EVERY_DATASET }, 403);
  try {
    const outcome = await renameDraft(auth.organizationId, draftId, parsed.data.name);
    switch (outcome.status) {
      case "renamed":
        return json({ draft: outcome.draft }, 200);
      case "invalid-name":
        return json({ error: outcome.message }, 400);
      case "name-taken":
        return json({ error: "A draft with that name already exists." }, 409);
      case "refused":
        return json({ error: outcome.message }, 409);
      case "not-found":
        return json({ error: "Draft not found." }, 404);
    }
  } catch (error) {
    console.error("Draft rename failed.", error);
    return json({ error: "Could not rename the draft." }, 500);
  }
}

/** Hard delete: the gateway answers 404 on the staging URL right after. */
export async function DELETE(request: Request, { params }: Params) {
  const auth = await authorize(request);
  if (auth.error) return auth.error;

  const { draftId } = await params;
  if (!(await seesDraftDatasets(auth.organizationId, draftId, auth.userId)))
    return json({ error: NEEDS_EVERY_DATASET }, 403);
  try {
    const deleted = await deleteDraft({
      organizationId: auth.organizationId,
      draftId,
      userId: auth.userId,
      anyCreator: can(auth.role, "organization:manage"),
    });
    if (deleted.status === "refused") return json({ error: deleted.message }, 409);
    if (deleted.status === "not-found") return json({ error: "Draft not found." }, 404);
    return json({ deleted: true }, 200);
  } catch (error) {
    console.error("Draft deletion failed.", error);
    return json({ error: "Could not delete the draft." }, 500);
  }
}

const workingSchema = z
  .object({
    contract: z.unknown(),
    expectedRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .strict();

export async function GET(request: Request, { params }: Params) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, false);
  if (auth.response) return auth.response;
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, draftId, { claim: false });
    return json({ draft: workingDraftView(draft, auth.named, auth.target) }, 200);
  } catch (error) {
    return draftResourceError(error, "load the draft");
  }
}

/** Full working model replacement, guarded by the revision the caller read. */
export async function PUT(request: Request, { params }: Params) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, true);
  if (auth.response) return auth.response;
  const parsed = workingSchema.safeParse(await readJson(request, MAX_MODEL_BODY_BYTES));
  if (!parsed.success)
    return json({ error: "Enter a contract and its expected working revision." }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, draftId);
    if (draft.revision !== parsed.data.expectedRevision || draft.archived)
      return json({ error: "This draft changed. Reload it before editing again." }, 409);
    // Onboarding holds block publishing, not editing: a held measure must stay fixable here.
    const gates = staticGates(parsed.data.contract, draft.schema);
    if (!gates.slice(0, 2).every((gate) => gate.ok)) return json({ gates }, 422);
    // Stored as `readDraft` returns it, so the identity in this response is the one Save checks.
    const contract = withEndpointPaths(prepareDraftContract(parsed.data.contract));
    await saveDraftContract(
      auth.target.project.id,
      contract,
      auth.userId,
      draftId,
      parsed.data.expectedRevision,
    );
    return json(
      {
        draft: workingDraftView(
          { ...draft, contract, revision: draft.revision + 1, updatedAt: new Date() },
          auth.named,
          auth.target,
        ),
      },
      200,
    );
  } catch (error) {
    return draftResourceError(error, "update the draft");
  }
}
