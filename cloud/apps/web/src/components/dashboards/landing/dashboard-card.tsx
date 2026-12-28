import Link from "next/link";
import type { ReactNode } from "react";
import {
  DashboardCard as SharedDashboardCard,
  editedLabel,
  tileCountLabel,
} from "@hypequery/embed/internal/dashboard";
import type { DashboardPerson, DashboardSummaryJson } from "@/lib/dashboards/client";
import { DashboardTagList } from "@/components/dashboards/tags/tag-list";
import { dashboardHref } from "@/lib/dashboards/routes";

// The card and its sketch are shared with the embed's dashboards panel.
export { DashboardPreview, editedLabel } from "@hypequery/embed/internal/dashboard";

/** "Luke Reilly" → "Luke R.", as the card meta shows people. */
export function shortName(person: DashboardPerson) {
  const parts = person?.name.trim().split(/\s+/).filter(Boolean) ?? [];
  if (!parts.length) return null;
  const [first, ...rest] = parts;
  const last = rest.at(-1);
  return last ? `${first} ${last[0]!.toUpperCase()}.` : first!;
}

export function dashboardMeta(dashboard: DashboardSummaryJson, now: number | null) {
  return [
    tileCountLabel(dashboard.tileTypes),
    shortName(dashboard.updatedBy ?? dashboard.createdBy),
    editedLabel(dashboard.updatedAt, now),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "Shared" on the member's own shared dashboard, "Shared by Sam K." on someone else's. */
export function sharingLabel(dashboard: DashboardSummaryJson) {
  if (dashboard.mine) return dashboard.shared ? "Shared" : null;
  return `Shared by ${shortName(dashboard.createdBy) ?? "a former member"}`;
}

export function DashboardCard({
  dashboard,
  now,
  actions,
  error,
}: {
  dashboard: DashboardSummaryJson;
  now: number | null;
  /** The card's "…" menu, beside the link rather than inside it. */
  actions?: ReactNode;
  /** Why the last rename or delete failed. */
  error?: string | null;
}) {
  return (
    <SharedDashboardCard
      dashboard={dashboard}
      meta={dashboardMeta(dashboard, now)}
      sharing={sharingLabel(dashboard)}
      tags={dashboard.tags.length ? <DashboardTagList tags={dashboard.tags} /> : null}
      link={({ className, children }) => (
        <Link href={dashboardHref(dashboard.id)} className={className}>
          {children}
        </Link>
      )}
      actions={actions}
      error={error ?? null}
    />
  );
}
