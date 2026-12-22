import type { AnalysisDocument } from "@/lib/analyses/document";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { can } from "@/lib/organizations/capabilities";
import { memberQueryableDatasets } from "./member-query";
import type { RunQuery } from "./run-query";

/**
 * One saved funnel or retention tile (AN-V3), run as the viewer: the server
 * reads the tile from the dashboard, so a viewer can't run anything else
 * through it. The dashboard's filters and date range don't narrow it; the
 * operation carries its own bounded range.
 */
export async function runSavedEventTile(input: {
  /** The dashboard as the viewer may see it, or null when they can't. */
  readonly dashboard: { readonly document: AnalysisDocument } | null;
  readonly tileId: string | undefined;
  readonly role: string;
  readonly active: ActiveDeploymentContract | undefined;
  /** The viewer's gateway member path, which sends the operation to the events route. */
  readonly run: RunQuery;
}): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  const tile = input.dashboard?.document.eventTiles?.find((item) => item.id === input.tileId);
  if (!input.dashboard || !tile) return json({ error: "Dashboard not found." }, 404);
  if (!input.active) return json({ error: "Nothing is published yet." }, 409);
  const queryable = memberQueryableDatasets(
    input.active.deployment,
    can(input.role, "data:all-customers"),
  );
  if (!queryable.includes(tile.dataset))
    return json({ error: `There is no dataset named "${tile.dataset}".` }, 404);
  const outcome = await input.run(tile.dataset, tile.operation);
  const response = outcome.ok
    ? json({ rows: outcome.rows })
    : json({ error: outcome.message }, outcome.status >= 400 ? outcome.status : 502);
  if (outcome.requestId) response.headers.set("X-Hypequery-Request-Id", outcome.requestId);
  return response;
}
