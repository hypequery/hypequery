import { z } from "zod";
import { readJson } from "@/lib/http/bounded-body";
import { confirmDraftMeasures } from "@/lib/semantic-draft/publish/confirm-measures";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { loadOrCreateDraft, saveMeasureConfirmations } from "@/lib/semantic-draft/draft/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const bodySchema = z
  .object({
    expectedWorkingRevision: z.number().int().positive(),
    dataset: z.string().min(1).max(128),
    measure: z.string().min(1).max(128),
    confirmed: z.boolean(),
    // Confirmed as correct (an Owner's or Admin's then counts as verified), or accepted as
    // unverified, which stays unverified whoever accepts (0014). Required to confirm.
    asVerified: z.boolean().optional(),
  })
  .strict()
  .refine((body) => !body.confirmed || body.asVerified !== undefined);

/**
 * Confirm (or withdraw) publishing a measure whose remaining checks the app cannot run, or
 * record that a member reviewed a passing one (C2's "Looks right", confirming no checks).
 * The server decides what may be confirmed: a failed, refused or unfinished check never can.
 */
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft before confirming measures." }, 400);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Choose a measure to confirm." }, 400);
  const { dataset, measure, confirmed, asVerified } = parsed.data;
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    if (draft.archived || draft.revision !== parsed.data.expectedWorkingRevision)
      return json({ error: "This draft changed. Reload and try again." }, 409);
    const others = (draft.schema.measureConfirmations ?? []).filter(
      (item) => item.dataset !== dataset || item.measure !== measure,
    );
    if (!confirmed) {
      await saveMeasureConfirmations(draft, others);
      return json({ confirmed: false });
    }
    const outcome = await confirmDraftMeasures({
      draft,
      userId: auth.userId,
      measures: [{ dataset, measure }],
      asVerified,
    });
    const refused = outcome.refused[0];
    if (refused)
      return json(
        {
          error:
            refused.reason === "Not in the draft"
              ? "This measure is not in the draft. Review measures again."
              : "This measure is held for a reason a confirmation cannot clear. Review its reasons.",
        },
        409,
      );
    return json({ confirmed: true, checks: outcome.confirmed[0]!.checks });
  } catch (error) {
    return draftErrorResponse(error, "confirm the measure");
  }
}
