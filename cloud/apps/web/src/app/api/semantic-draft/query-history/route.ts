import { z } from "zod";
import {
  getClickHouseConnection,
  getStoredClickHouseConnection,
} from "@/lib/clickhouse/connection-store";
import {
  inspectQueryHistory,
  historySchemaFingerprint,
} from "@hypequery/onboard-engine/query-history";
import { readHistoryConsent } from "@/lib/clickhouse/query-history-store";
import { readJson } from "@/lib/http/bounded-body";
import { saveQueryHistory } from "@/lib/semantic-draft/evidence/query-history";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";
import { loadOrCreateDraft, SemanticDraftConflictError } from "@/lib/semantic-draft/draft/store";
import { queryClickHouse } from "@/lib/clickhouse/test-connection";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 20;
const input = z.object({ revision: z.number().int().positive() }).strict();
export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft." }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId, {
      claim: false,
    });
    const connection = await getClickHouseConnection(
      auth.context.organization.id,
      auth.target.project.id,
    );
    const consent = await readHistoryConsent(auth.target.project.id, connection);
    const report = draft.schema.queryHistory;
    return json({
      revision: draft.revision,
      enabled: consent.enabled,
      report:
        consent.enabled &&
        report?.consentRevision === consent.revision &&
        report.connectionFingerprint === consent.connectionFingerprint &&
        report.schemaFingerprint === historySchemaFingerprint(draft.schema)
          ? report
          : null,
    });
  } catch {
    return json({ error: "Could not load query observations." }, 500);
  }
}
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft." }, 400);
  const parsed = input.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Use the current draft revision." }, 400);
  try {
    const connection = await getClickHouseConnection(
      auth.context.organization.id,
      auth.target.project.id,
    );
    const consent = await readHistoryConsent(auth.target.project.id, connection);
    if (!consent.enabled || !connection)
      return json({ error: "An admin must enable query history for this connection first." }, 409);
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    if (draft.archived || draft.revision !== parsed.data.revision)
      throw new SemanticDraftConflictError();
    const credentials = await getStoredClickHouseConnection(auth.target.target);
    if (
      !credentials ||
      credentials.host !== connection.host ||
      credentials.database !== connection.database ||
      credentials.username !== connection.username
    )
      throw new SemanticDraftConflictError();
    const report = await inspectQueryHistory(credentials, queryClickHouse, draft.schema, consent);
    await saveQueryHistory(draft, report, connection, auth.userId);
    return json({ revision: draft.revision + 1, report, enabled: true });
  } catch (error) {
    // ClickHouse errors can contain customer SQL; never log or return them.
    return json(
      {
        error:
          error instanceof SemanticDraftConflictError
            ? "The draft, connection or consent changed. Reload and try again."
            : "Could not inspect query history.",
      },
      error instanceof SemanticDraftConflictError ? 409 : 500,
    );
  }
}
