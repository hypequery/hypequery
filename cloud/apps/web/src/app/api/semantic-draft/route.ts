import { readJson } from "@/lib/http/bounded-body";
import { draftView } from "@/lib/semantic-draft/draft-view";
import { readSharedDatasets } from "@/lib/customer-access/shared-datasets-store";
import { readOnboardingPreference } from "@/lib/onboarding/preference-store";
import { can } from "@/lib/organizations/capabilities";
import { z } from "zod";

import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { resetPhrase } from "@/lib/semantic-draft/draft/reset";
import { firstPublishDraftRefusal } from "@/lib/deployments/first-publish";
import {
  readManagedBy,
  readDraft,
  SemanticDraftNotFoundError,
  loadOrCreateDraft,
  rescanSchema,
  resetDataModel,
  saveDraftContract,
  startFromLive,
} from "@/lib/semantic-draft/draft/store";
import { applyTool } from "@/lib/semantic-draft/tools/tools";
import { upgradeContract2To3 } from "@/lib/contracts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const copyEditSchema = z
  .object({
    dataset: z.string(),
    kind: z.enum(["dataset", "dimension", "measure", "filter"]),
    name: z.string(),
    label: z.string().optional(),
    description: z.string().optional(),
    synonyms: z.array(z.string()).optional(),
  })
  .strict();
const actionBody = z.object({ action: z.enum(["rescan", "start-from-live"]) }).strict();

export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false);
  if (auth.response) return auth.response;
  try {
    const draft =
      auth.draftId && (await readManagedBy(auth.target.project.id)) === "code"
        ? await readDraft(auth.target.project.id, auth.draftId)
        : // A read never claims the project for chat; only a created working copy does.
          await loadOrCreateDraft(auth.target, auth.userId, auth.draftId, { claim: false });
    if (!draft) throw new SemanticDraftNotFoundError();
    return json(
      await draftView(
        auth.target,
        draft,
        auth.context.organization.slug,
        auth.context.membership.role,
        readOnboardingPreference,
        readSharedDatasets,
      ),
    );
  } catch (error) {
    return draftErrorResponse(error, "load the data model");
  }
}

/** Inline copy edit from the review pane; same rules as the chat's `update_copy`. */
export async function PATCH(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft before editing." }, 400);
  const parsed = copyEditSchema.safeParse(await readJson(request));
  if (!parsed.success) {
    return json({ error: "Enter a valid edit.", issues: parsed.error.issues }, 400);
  }
  const { kind, name, ...edit } = parsed.data;
  for (const field of ["label", "description"] as const) {
    if (edit[field]?.trim() === "") {
      return json({ error: `The ${field} can't be empty.` }, 400);
    }
  }
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    const outcome = applyTool(
      "update_copy",
      { ...edit, target: kind, ...(kind === "dataset" ? {} : { name }) },
      draft.contract,
      draft.schema,
    );
    if (outcome.isError) {
      const { error } = JSON.parse(outcome.content) as { error: unknown };
      return json({ error: "The edit could not be applied.", issues: error }, 400);
    }
    await saveDraftContract(
      auth.target.project.id,
      outcome.contract,
      auth.userId,
      auth.draftId,
      draft.revision,
    );
    return json(
      await draftView(
        auth.target,
        { ...draft, contract: upgradeContract2To3(outcome.contract), revision: draft.revision + 1 },
        auth.context.organization.slug,
        auth.context.membership.role,
        readOnboardingPreference,
        readSharedDatasets,
      ),
    );
  } catch (error) {
    return draftErrorResponse(error, "save the edit");
  }
}

export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  const body = actionBody.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Unknown action." }, 400);
  try {
    if (body.data.action === "start-from-live") {
      const refusal = await firstPublishDraftRefusal(auth.target, auth.userId);
      if (refusal) return json({ error: refusal, code: "first-publish-pending" }, 409);
      const fresh = await startFromLive(auth.target, auth.userId);
      return json(
        await draftView(
          auth.target,
          fresh,
          auth.context.organization.slug,
          auth.context.membership.role,
          readOnboardingPreference,
          readSharedDatasets,
        ),
      );
    }
    if (!auth.draftId) return json({ error: "Select a draft before rescanning." }, 400);
    await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    await rescanSchema(auth.target, auth.userId, auth.draftId);
    const draft = await readDraft(auth.target.project.id, auth.draftId);
    if (!draft) throw new SemanticDraftNotFoundError();
    return json(
      await draftView(
        auth.target,
        draft,
        auth.context.organization.slug,
        auth.context.membership.role,
        readOnboardingPreference,
        readSharedDatasets,
      ),
    );
  } catch (error) {
    return draftErrorResponse(error, "rescan ClickHouse");
  }
}

const resetBody = z.object({ confirmation: z.string() }).strict();

/** Resets to a blank canvas: drops the draft and everything chat or code published. */
export async function DELETE(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!can(auth.context.membership.role, "organization:manage"))
    return json({ error: "Ask an organisation admin to reset the data model." }, 403);
  const parsed = resetBody.safeParse(await readJson(request));
  if (parsed.data?.confirmation !== resetPhrase(auth.context.organization.slug)) {
    return json({ error: "Type the confirmation phrase to reset the data model." }, 400);
  }
  try {
    await resetDataModel(auth.target.project.id);
    return json({ deleted: true });
  } catch (error) {
    return draftErrorResponse(error, "delete the data model");
  }
}
