import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { TileEditorPage } from "@/components/dashboards/page/tile-editor-page";
import { loadDashboardView } from "@/lib/dashboards/view";
import { dashboardHref, NEW_TILE, safeBack } from "@/lib/dashboards/routes";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { setupRoute } from "@/lib/onboarding/stage";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tileId: string }>;
}): Promise<Metadata> {
  const { tileId } = await params;
  return { title: tileId === NEW_TILE ? "Add tile" : "Edit tile" };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABS = new Set(["data", "filters", "display"]);

/**
 * The tile editor on a page of its own: one tile of a dashboard, or
 * `new` for one to add, with room for the editor and a larger preview. Only
 * the dashboard's owner edits it (decision 0022 §5); anyone else goes back to
 * the dashboard. `view` is the dashboard's filters as the member saw them,
 * and `back` where Cancel and Save return.
 */
export default async function TileEditorRoute({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; tileId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id, tileId }, query] = await Promise.all([params, searchParams]);
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  const role = context.membership.role;
  if (!can(role, "chat:ask")) return <WorkspaceAccessNotice />;
  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  if (!target) redirect(setupRoute({ organization: context, target }));
  if (!UUID.test(id)) notFound();

  const view = await loadDashboardView({
    projectId: target.project.id,
    target: target.target,
    userId: context.session.user.id,
    role,
    dashboardId: id,
  });
  if (!view) notFound();
  const one = (value: string | string[] | undefined) =>
    typeof value === "string" ? value : undefined;
  const back = safeBack(one(query.back), dashboardHref(id));
  if (!view.canEdit || !view.dashboard.mine) redirect(back);
  const adding = tileId === NEW_TILE;
  const document = view.dashboard.document;
  const known =
    document.tiles.some((tile) => tile.id === tileId) ||
    (document.eventTiles ?? []).some((tile) => tile.id === tileId);
  if (!adding && !known) notFound();
  const tab = one(query.tab);
  // A new funnel or retention tile; an existing one is known by its id.
  const kindParam = one(query.kind);
  const kind =
    adding && (kindParam === "funnel" || kindParam === "retention") ? kindParam : undefined;

  // "Save as a measure" writes into a draft: model editors only, and not where code owns the model.
  const canSaveMeasures =
    can(role, "deployment:publish") && (await readManagedBy(target.project.id)) !== "code";

  return (
    <TileEditorPage
      dashboard={view.dashboard}
      catalog={view.catalog}
      fields={view.fields}
      tileId={adding ? null : tileId}
      tab={tab && TABS.has(tab) ? (tab as "data" | "filters" | "display") : "data"}
      view={one(query.view) ?? ""}
      back={back}
      theme={view.theme}
      canSaveMeasures={canSaveMeasures}
      {...(kind ? { kind } : {})}
      canViewSql={can(role, "query:view-sql")}
    />
  );
}
