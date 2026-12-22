import { z } from "zod";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";
import { can } from "@/lib/organizations/capabilities";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";
import { getClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { readHistoryConsent } from "@/lib/clickhouse/query-history-store";
import { saveHistoryConsent } from "@/lib/semantic-draft/evidence/query-history";
import { SemanticDraftConflictError } from "@/lib/semantic-draft/draft/store";
const input = z
  .object({
    enabled: z.boolean(),
    expectedRevision: z.number().int().nonnegative(),
    serviceAccounts: z
      .array(
        z
          .string()
          .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
          .max(64),
      )
      .max(20),
  })
  .strict();
export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false);
  if (auth.response) return auth.response;
  try {
    const connection = await getClickHouseConnection(
      auth.context.organization.id,
      auth.target.project.id,
    );
    return json({
      consent: await readHistoryConsent(auth.target.project.id, connection),
      canManage: can(auth.context.membership.role, "connection:manage"),
      connected: Boolean(connection),
    });
  } catch {
    return json({ error: "Could not load query-history settings." }, 500);
  }
}
export async function PATCH(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!can(auth.context.membership.role, "connection:manage"))
    return json({ error: "Only admins can change query-history consent." }, 403);
  let value: unknown;
  try {
    value = JSON.parse(await readBoundedBody(request, 8192));
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError)
      return json({ error: "Setting is too large." }, 413);
    return json({ error: "Invalid setting." }, 400);
  }
  const parsed = input.safeParse(value);
  if (!parsed.success)
    return json({ error: "Choose a valid consent setting and technical-account names." }, 400);
  try {
    const connection = await getClickHouseConnection(
      auth.context.organization.id,
      auth.target.project.id,
    );
    if (parsed.data.enabled && !connection)
      return json({ error: "Save a connection before enabling query history." }, 409);
    return json({
      consent: await saveHistoryConsent(
        auth.target.project.id,
        auth.userId,
        connection,
        parsed.data.expectedRevision,
        parsed.data.enabled,
        [...new Set(parsed.data.serviceAccounts)],
      ),
    });
  } catch (error) {
    return json(
      {
        error:
          error instanceof SemanticDraftConflictError
            ? "Settings or connection changed. Reload and try again."
            : "Could not save query-history settings.",
      },
      error instanceof SemanticDraftConflictError ? 409 : 500,
    );
  }
}
