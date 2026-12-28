import { z } from "zod";
import { getStoredClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { verifyGrainChecks } from "@hypequery/onboard-engine/grain-check-runner";
import { readJson } from "@/lib/http/bounded-body";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import {
  loadOrCreateDraft,
  saveGrainCheckSchema,
  SemanticDraftConnectionError,
} from "@/lib/semantic-draft/draft/store";
import { queryClickHouse } from "@/lib/clickhouse/test-connection";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;
const input = z
  .object({
    revision: z.number().int().positive().optional(),
    tables: z.array(z.string().min(1).max(128)).min(1).max(100),
  })
  .strict();
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft before checking grain." }, 400);
  const parsed = input.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Choose tables and the current draft revision." }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    if (
      draft.archived ||
      (parsed.data.revision !== undefined && draft.revision !== parsed.data.revision)
    )
      return json({ error: "This draft changed. Reload before checking grain." }, 409);
    if (
      parsed.data.tables.some(
        (name) => !draft.schema.tables.some((table) => table.name === name && table.supported),
      )
    )
      return json({ error: "Choose supported tables from the current schema." }, 400);
    if (
      !draft.setupAnswers ||
      [...new Set(draft.setupAnswers.tables)].sort().join("\0") !==
        [...new Set(parsed.data.tables)].sort().join("\0")
    )
      return json({ error: "Save the selected tables before checking grain." }, 409);
    const credentials = await getStoredClickHouseConnection(auth.target.target);
    if (!credentials) throw new SemanticDraftConnectionError();
    const schema = await verifyGrainChecks(
      credentials,
      queryClickHouse,
      draft.schema,
      parsed.data.tables,
    );
    await saveGrainCheckSchema(
      auth.target.project.id,
      auth.draftId,
      draft.revision,
      auth.userId,
      schema,
      draft.schema,
    );
    return json({ revision: draft.revision + 1, schema });
  } catch (error) {
    return draftErrorResponse(error, "check selected table grain");
  }
}
