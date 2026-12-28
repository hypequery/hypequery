import { z } from "zod";
import { getStoredClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { resolveFieldColumn } from "@hypequery/onboard-engine/introspection";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import { verifyColumnSemantics } from "@hypequery/onboard-engine/column-semantics-runner";
import { readJson } from "@/lib/http/bounded-body";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import {
  loadOrCreateDraft,
  saveColumnSemantics,
  SemanticDraftConnectionError,
} from "@/lib/semantic-draft/draft/store";
import { queryClickHouse } from "@/lib/clickhouse/test-connection";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;
const input = z
  .object({
    revision: z.number().int().positive(),
    tables: z.array(z.string().min(1).max(128)).min(1).max(20),
    unitBindings: z
      .array(
        z
          .object({
            dataset: z.string().min(1).max(128),
            measure: z.string().min(1).max(128),
            column: z.string().min(1).max(128),
          })
          .strict(),
      )
      .max(100)
      .default([]),
  })
  .strict();
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft before reviewing columns." }, 400);
  const parsed = input.safeParse(await readJson(request));
  if (!parsed.success)
    return json({ error: "Choose supported tables and the current draft revision." }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    if (draft.archived || draft.revision !== parsed.data.revision)
      return json({ error: "This draft changed. Reload before reviewing columns." }, 409);
    if (
      parsed.data.tables.some(
        (name) => !draft.schema.tables.some((table) => table.name === name && table.supported),
      )
    )
      return json({ error: "Choose supported tables from the current schema." }, 400);
    if (
      new Set(parsed.data.unitBindings.map((binding) => `${binding.dataset}.${binding.measure}`))
        .size !== parsed.data.unitBindings.length
    )
      return json({ error: "Choose at most one unit field per measure." }, 400);
    if (
      parsed.data.unitBindings.some((binding) => {
        const dataset = draft.contract.datasets.find((item) => item.name === binding.dataset);
        const measure = dataset?.measures.find((item) => item.name === binding.measure);
        // A SQL-sourced dataset reads no table, so it has no column to bind.
        const source = dataset && tableSourceOf(dataset);
        return (
          !dataset ||
          !measure ||
          !source ||
          "kind" in measure ||
          !["sum", "avg"].includes(measure.aggregation) ||
          !parsed.data.tables.includes(source) ||
          !draft.schema.tables
            .find((table) => table.name === source)
            ?.columns.some((column) => column.name === binding.column && column.supported) ||
          !resolveFieldColumn(dataset, measure.field)
        );
      })
    )
      return json(
        {
          error: "Bind supported fields to current sum or average measures on the selected tables.",
        },
        400,
      );
    const credentials = await getStoredClickHouseConnection(auth.target.target);
    if (!credentials) throw new SemanticDraftConnectionError();
    const report = await verifyColumnSemantics(
      credentials,
      queryClickHouse,
      draft.schema,
      draft.contract,
      [...new Set(parsed.data.tables)],
      parsed.data.unitBindings,
    );
    report.requestedBy = auth.userId;
    await saveColumnSemantics(draft, report, auth.userId);
    return json({ revision: draft.revision + 1, report });
  } catch (error) {
    return draftErrorResponse(error, "review column semantics");
  }
}
