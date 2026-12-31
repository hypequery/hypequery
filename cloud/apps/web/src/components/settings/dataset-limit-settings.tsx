"use client";

import Link from "next/link";
import type { ComponentType, ReactNode } from "react";
import { RiLockUnlockLine as Open } from "@remixicon/react";
import {
  ACTIONS_COLUMN,
  actionsHeader,
  Removable,
  useAccessChanges,
  type SaveAccess,
} from "@/components/settings/access-changes";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Callout } from "@/components/ui/callout";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { ErrorNotice } from "@/components/ui/error-notice";
import { PageHeader, PageSection } from "@/components/ui/page-section";
import type {
  DatasetAccessOverview,
  DatasetAccessRow,
  MissingLimit,
} from "@/lib/dataset-access/limit-overview";

type Group = { readonly id: string; readonly name: string };
type Limit = NonNullable<DatasetAccessRow["limit"]>;

export const limitUrl = (limitId: string) => `/api/dataset-limits/${encodeURIComponent(limitId)}`;

/** What gives access, from `ee/dataset-access`; absent without the entitlement. */
export type DatasetLimitControls = {
  readonly AddGroup: ComponentType<{
    projectId: string;
    dataset: string;
    limit?: Limit;
    groups: readonly Group[];
    save: SaveAccess;
    busy: boolean;
  }>;
};

export type DatasetLimitSettingsProps = DatasetAccessOverview & {
  readonly projectId: string;
  readonly groups: readonly Group[];
};

type Asking =
  | { readonly kind: "open"; readonly limit: Limit }
  | { readonly kind: "revoke"; readonly limit: Limit; readonly group: Group };

type Row = { dataset: ReactNode; who: ReactNode; actions: ReactNode };
const columns: ColumnDef<Row>[] = [
  {
    id: "dataset",
    header: "Dataset",
    cell: ({ row }) => row.original.dataset,
    meta: { className: "w-48" },
  },
  { id: "who", header: "Who can use it", cell: ({ row }) => row.original.who },
  {
    id: "actions",
    header: actionsHeader,
    cell: ({ row }) => row.original.actions,
    meta: ACTIONS_COLUMN,
  },
];

const names = (list: readonly string[]) => list.map((name) => `“${name}”`).join(", ");

/**
 * Settings › Dataset access, for Owners and Admins. Everything here takes
 * access away or ends a limit on purpose, so it works with no licence;
 * `controls` adds what limits a dataset or opens it to a group.
 */
export function DatasetLimitSettings({
  projectId,
  rows,
  missing,
  groups,
  controls,
}: DatasetLimitSettingsProps & { readonly controls?: DatasetLimitControls }) {
  const { asking, ask, stopAsking, save, remove, busy, error } = useAccessChanges<Asking>();
  const lost = missing.filter((limit) => limit.lost);

  const who = (dataset: string, limit: Limit | undefined, notes: readonly string[]) => (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {limit?.groups.map((group) => (
          <Removable
            key={group.id}
            name={group.name}
            label={`Take ${dataset} away from ${group.name}`}
            disabled={busy}
            onRemove={() => ask({ kind: "revoke", limit, group })}
          />
        ))}
        {limit?.groups.length ? null : (
          <span className="text-muted-foreground">
            {limit
              ? "No groups: only Owners and Admins"
              : notes.length
                ? "Limited by another dataset's limit"
                : "Everyone in the project"}
          </span>
        )}
        {controls ? (
          <controls.AddGroup
            projectId={projectId}
            dataset={dataset}
            limit={limit}
            groups={groups}
            save={save}
            busy={busy}
          />
        ) : null}
      </div>
      {notes.map((note) => (
        <p key={note} className="text-muted-foreground">
          {note}
        </p>
      ))}
    </div>
  );
  const actions = (limit: Limit | undefined) =>
    limit ? (
      <MoreActionsMenu label={`Options for ${limit.name}`} tooltip="Options">
        <ActionMenuItem onSelect={() => ask({ kind: "open", limit })}>
          <Open aria-hidden />
          Open to everyone
        </ActionMenuItem>
      </MoreActionsMenu>
    ) : null;

  const liveRows = rows.map((row): Row => ({
    dataset: row.dataset,
    who: who(row.dataset, row.limit, [
      ...(row.sharesTablesWith.length
        ? [`Reads the same tables as ${names(row.sharesTablesWith)}, so that limit applies too.`]
        : []),
      ...(row.heldFor.length
        ? [`Closed because the limit on ${names(row.heldFor)} lost its dataset.`]
        : []),
    ]),
    actions: actions(row.limit),
  }));
  const missingRows = missing.map((limit): Row => ({
    dataset: limit.name,
    who: who(limit.name, limit, [missingNote(limit)]),
    actions: actions(limit),
  }));

  return (
    <>
      <PageHeader
        title="Dataset access"
        description="Limit a dataset to groups of members. Only they, and organisation Owners and Admins, can query it or find it in chat, dashboards, the API explorer and connected agents."
      />
      {lost.length ? (
        <Callout variant="warning" role="alert">
          <p>
            The limit on {names(lost.map((limit) => limit.name))} no longer finds its dataset in the
            published version. Datasets added since the limit was made are closed to everyone it
            keeps out, in case one of them holds the same data. Limit the dataset that replaced it,
            then open the old limit.
          </p>
        </Callout>
      ) : null}
      <Callout>
        <p>
          A Developer outside the groups can&apos;t query a limited dataset, open this
          project&apos;s drafts or old versions, publish to it or roll it back. A deploy key still
          publishes whatever its pipeline sends, and API keys can still query limited datasets: only
          Owners and Admins create either. Anyone&apos;s own ClickHouse sign-in works as before.
        </p>
      </Callout>
      {error && !asking ? <ErrorNotice message={error} /> : null}
      <PageSection
        id="dataset-access-heading"
        title="Datasets"
        description={
          controls ? (
            <>
              The datasets in the published version. Make groups in{" "}
              <Link href="/settings/groups" className="underline underline-offset-2">
                Groups
              </Link>
              .
            </>
          ) : (
            "Limiting a dataset needs an enterprise licence. Existing limits stay in force, and you can still take access away or open a dataset to everyone."
          )
        }
      >
        <DataTable
          ariaLabel="Datasets"
          columns={columns}
          data={liveRows}
          emptyMessage="Nothing is published yet."
        />
      </PageSection>
      {missingRows.length ? (
        <PageSection
          id="missing-datasets-heading"
          title="Limits on datasets that aren't published"
          description="Renamed, replaced or not in this version. These limits still apply."
        >
          <DataTable
            ariaLabel="Limits on datasets that aren't published"
            columns={columns}
            data={missingRows}
            emptyMessage="None."
          />
        </PageSection>
      ) : null}
      {asking ? (
        <ConfirmDialog
          open
          {...question(asking)}
          pendingLabel="Saving…"
          pending={busy}
          error={error}
          onCancel={stopAsking}
          onConfirm={() =>
            remove(
              asking.kind === "open"
                ? limitUrl(asking.limit.id)
                : `${limitUrl(asking.limit.id)}/groups/${encodeURIComponent(asking.group.id)}`,
            )
          }
        />
      ) : null}
    </>
  );
}

/** Where a limit went once no published dataset has its name. */
function missingNote({ closes, lost, held }: MissingLimit): string {
  if (!lost) return `Now applies to ${names(closes)}, which reads the same tables.`;
  const closed = [...closes, ...held];
  return closed.length ? `Keeps ${names(closed)} closed.` : "Closes nothing in this version.";
}

/** What each confirmation says will happen. */
function question(asking: Asking) {
  const { limit } = asking;
  if (asking.kind === "open")
    return {
      title: `Open “${limit.name}” to everyone?`,
      description:
        "Everyone who can use this project will be able to query it, unless another limit closes it. The groups on this limit are forgotten.",
      confirmLabel: "Open to everyone",
      destructive: true,
    };
  return {
    title: `Take “${limit.name}” away from ${asking.group.name}?`,
    description:
      limit.groups.length > 1
        ? "Its members can't use this dataset from their next request, unless they are in another group that can."
        : "This is the last group. Only organisation Owners and Admins will be able to use this dataset.",
    confirmLabel: "Take away",
    destructive: true,
  };
}
