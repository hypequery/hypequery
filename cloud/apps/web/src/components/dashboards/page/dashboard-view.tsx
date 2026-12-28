"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import {
  DashboardView as SharedDashboardView,
  type DashboardDatasetFields,
  type DashboardDatasetFilters,
} from "@hypequery/embed/internal/dashboard";
import { Button } from "@/components/ui/button";
import type { DashboardJson } from "@/lib/dashboards/client";
import { dashboardHref, tileEditorHref } from "@/lib/dashboards/routes";
import { cloudDashboardSource } from "./cloud-source";
import { useUrlLocation } from "./use-url-location";

/**
 * A dashboard in the app: the shared renderer
 * (`@hypequery/embed/internal/dashboard`) on the app's session routes, with the
 * view in the URL, duplicates opening their own page, and the app-only
 * pieces around it ("Edit with chat", "Open chat"). Each tile runs as the
 * member on Published; only its owner edits it (decision 0022 §5).
 */
export function DashboardView({
  initial,
  catalog,
  canEdit,
  fields = [],
  headerActions,
  chatHref,
  enteringTiles,
  revision,
}: {
  initial: DashboardJson;
  /** The live contract's filters per member-queryable dataset. */
  catalog: readonly DashboardDatasetFilters[];
  /** The member's role makes dashboards; they still edit only their own. */
  canEdit: boolean;
  /** What the tile editor may pick: member-queryable datasets and their fields. */
  fields?: readonly DashboardDatasetFields[];
  /** Extra header actions, e.g. "Edit with chat". */
  headerActions?: ReactNode;
  /** Its chat, from the empty state's "Open chat"; none where the chat is already beside it. */
  chatHref?: string;
  /** Tiles just added while the chat builds, by their order of arrival: they fade in. */
  enteringTiles?: ReadonlyMap<string, number>;
  /** The newest revision the chat saved: read in place, without remounting. */
  revision?: number;
}) {
  const router = useRouter();
  const location = useUrlLocation();
  const source = useMemo(() => cloudDashboardSource(canEdit), [canEdit]);
  return (
    <SharedDashboardView
      initial={initial}
      source={source}
      published
      catalog={catalog}
      fields={fields}
      location={location}
      headerActions={headerActions}
      emptyActions={
        chatHref ? (
          <Button asChild size="sm" variant="outline">
            <Link href={chatHref}>Open chat</Link>
          </Button>
        ) : null
      }
      {...(enteringTiles ? { enteringTiles } : {})}
      {...(revision !== undefined ? { revision } : {})}
      onDuplicated={(id) => router.push(dashboardHref(id))}
      // The tile editor has a page of its own, and comes back here after.
      onOpenTileEditor={({ tileId, tab, view, kind }) =>
        router.push(
          tileEditorHref(initial.id, tileId, {
            tab,
            view,
            ...(kind ? { kind } : {}),
            back: `${window.location.pathname}${window.location.search}`,
          }),
        )
      }
    />
  );
}
