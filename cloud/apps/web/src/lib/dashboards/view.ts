import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { memberQueryableDatasets } from "@/lib/analyses/member-query";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { readMemberContract } from "@/lib/control-plane/member-contract";
import { memberContract } from "@/lib/dataset-access/member";
import { executorSupports } from "@/lib/execution/executor-capabilities";
import { can } from "@/lib/organizations/capabilities";
import type { DashboardJson } from "./client";
import { dashboardFieldCatalog } from "./field-catalog";
import { dashboardFilterCatalog } from "./filter-catalog";
import { dashboardAsViewed } from "./limited-tiles";
import { readDashboard } from "./store";
import { readDashboardTheme } from "./theme-store";

/**
 * Everything one dashboard needs to render live on Published, for the
 * member viewing it: the dashboard with what Published can't run, the live
 * contract's filters and tile-editor fields for that member, and the
 * project's theme. The dashboard page and the chat's side
 * pane both load it here, so they can't drift apart. Null when the
 * member can't open it (someone else's private dashboard, or none).
 */
export async function loadDashboardView(input: {
  readonly projectId: string;
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly userId: string;
  readonly role: string;
  readonly dashboardId: string;
}) {
  const scope = { projectId: input.projectId };
  const [stored, whole, theme, joinedMeasures] = await Promise.all([
    readDashboard({ ...scope, userId: input.userId }, input.dashboardId),
    readActiveDeploymentContract(input.target),
    readDashboardTheme(scope),
    // Offered only while the running executor runs them.
    executorSupports("relationship-measures"),
  ]);
  if (!stored) return null;
  const allCustomers = can(input.role, "data:all-customers");
  const active = await memberContract(input, whole);
  const viewed = dashboardAsViewed(stored, { whole, open: active, allCustomers });
  const dashboard: DashboardJson = {
    ...stored,
    sharedAt: stored.sharedAt?.toISOString() ?? null,
    createdAt: stored.createdAt.toISOString(),
    updatedAt: stored.updatedAt.toISOString(),
    ...viewed,
  };
  const queryable = active ? memberQueryableDatasets(active.deployment, allCustomers) : [];
  return {
    dashboard,
    catalog: active ? dashboardFilterCatalog(active.deployment, new Set(queryable)) : [],
    // What the tile editor may pick: member-queryable fields only.
    fields: active
      ? dashboardFieldCatalog(active.deployment, new Set(queryable), allCustomers, {
          joinedMeasures,
        })
      : [],
    /** Member-queryable dataset names, offered after `@` in a dashboard's chat. */
    datasets: queryable,
    theme,
    /** Make and change one's own dashboards; Analysts too (`chat:ask`). */
    canEdit: can(input.role, "chat:ask"),
  };
}

export type DashboardView = NonNullable<Awaited<ReturnType<typeof loadDashboardView>>>;

/**
 * What a member's tile editor can pick from outside a dashboard, e.g.
 * changing an answer in the chat: member-queryable fields and the filters
 * each dataset offers, from the live contract.
 */
export async function loadDashboardFields(input: {
  readonly projectId: string;
  readonly userId: string;
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly role: string;
}) {
  const [active, joinedMeasures] = await Promise.all([
    readMemberContract(input, input.target),
    executorSupports("relationship-measures"),
  ]);
  if (!active) return { fields: [], catalog: [] };
  const allCustomers = can(input.role, "data:all-customers");
  const queryable = memberQueryableDatasets(active.deployment, allCustomers);
  return {
    fields: dashboardFieldCatalog(active.deployment, new Set(queryable), allCustomers, {
      joinedMeasures,
    }),
    catalog: dashboardFilterCatalog(active.deployment, new Set(queryable)),
  };
}
