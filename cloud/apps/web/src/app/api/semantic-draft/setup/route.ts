import { z } from "zod";
import { readJson } from "@/lib/http/bounded-body";
import { setupAnswersSchema } from "@/lib/semantic-draft/setup/setup-answers";
import { setupTables } from "@/lib/semantic-draft/setup/setup";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { loadOrCreateDraft, saveSetupAnswers } from "@/lib/semantic-draft/draft/store";

export const dynamic = "force-dynamic";
const bodySchema = z
  .object({ revision: z.number().int().positive(), answers: setupAnswersSchema })
  .strict();

export async function PATCH(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft before saving setup context." }, 400);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success)
    return json({ error: "Enter valid setup context.", issues: parsed.error.issues }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    if (draft.revision !== parsed.data.revision || draft.archived)
      return json({ error: "This draft changed. Reload before saving setup context." }, 409);
    const available = new Set(setupTables(draft.schema).map((table) => table.name));
    if (parsed.data.answers.tables.some((name) => !available.has(name)))
      return json(
        { error: "The selected tables changed or are unsupported. Reload and choose again." },
        409,
      );
    const answers = {
      ...parsed.data.answers,
      tables: [...new Set(parsed.data.answers.tables)],
      audiences: [...new Set(parsed.data.answers.audiences)],
    };
    await saveSetupAnswers(
      auth.target.project.id,
      auth.draftId,
      draft.revision,
      auth.userId,
      answers,
    );
    return json({ revision: draft.revision + 1, answers });
  } catch (error) {
    return draftErrorResponse(error, "save setup context");
  }
}
