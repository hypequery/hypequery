"use client";

import Link from "next/link";
import { useState, type ComponentType, type ReactNode } from "react";
import {
  RiDeleteBinLine as Delete,
  RiLockUnlockLine as Open,
  RiPencilLine as Rename,
} from "@remixicon/react";
import {
  ACTIONS_COLUMN,
  actionsHeader,
  groupUrl,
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
import { Input } from "@/components/ui/input";
import { PageHeader, PageSection } from "@/components/ui/page-section";
import { withJson } from "@/lib/client/fetch";
import { MAX_TAG_NAME } from "@/lib/dashboards/tags";
import type { ManagedTag, MemberGroup } from "@/lib/dashboards/group-store";

/** What gives access, from `ee/dashboard-access`; absent without the entitlement. */
export type DashboardAccessControls = {
  readonly AddGroup: ComponentType<{
    tag: ManagedTag;
    groups: readonly MemberGroup[];
    save: SaveAccess;
    busy: boolean;
  }>;
};

export type DashboardTagSettingsProps = {
  readonly tags: readonly ManagedTag[];
  readonly groups: readonly MemberGroup[];
};

const tagUrl = (tagId: string) => `/api/dashboard-tags/${encodeURIComponent(tagId)}`;

type Asking =
  | { readonly kind: "open-tag" | "delete-tag"; readonly tag: ManagedTag }
  | { readonly kind: "rename"; readonly url: string; readonly name: string };

type TagRow = { tag: ManagedTag; who: ReactNode; actions: ReactNode };
const tagColumns: ColumnDef<TagRow>[] = [
  {
    id: "tag",
    header: "Tag",
    cell: ({ row }) => row.original.tag.name,
    meta: { className: "w-48" },
  },
  { id: "who", header: "Who sees shared dashboards", cell: ({ row }) => row.original.who },
  {
    id: "actions",
    header: actionsHeader,
    cell: ({ row }) => row.original.actions,
    meta: ACTIONS_COLUMN,
  },
];
/**
 * Settings › Dashboard tags, for Owners and Admins. Everything here either
 * takes access away or ends a limit on purpose, so it works with no licence;
 * `controls` adds what gives access.
 */
export function DashboardTagSettings({
  tags,
  groups,
  controls,
}: DashboardTagSettingsProps & { readonly controls?: DashboardAccessControls }) {
  const [name, setName] = useState("");
  const { asking, ask: open, stopAsking, save, remove, busy, error } = useAccessChanges<Asking>();
  const ask = (next: Asking) => {
    setName(next.kind === "rename" ? next.name : "");
    open(next);
  };

  const tagRows = tags.map((tag): TagRow => ({
    tag,
    who: (
      <div className="flex flex-wrap items-center gap-1.5">
        {tag.groups.map((group) => (
          <Removable
            key={group.id}
            name={group.name}
            label={`Take ${tag.name} away from ${group.name}`}
            disabled={busy}
            onRemove={() => remove(`${groupUrl(group.id)}/tags/${encodeURIComponent(tag.id)}`)}
          />
        ))}
        {tag.groups.length ? null : (
          <span className="text-muted-foreground">
            {tag.restricted ? "No groups: only Owners and Admins" : "Everyone in the project"}
          </span>
        )}
        {controls ? <controls.AddGroup tag={tag} groups={groups} save={save} busy={busy} /> : null}
      </div>
    ),
    actions: (
      <MoreActionsMenu label={`Options for ${tag.name}`} tooltip="Options">
        <ActionMenuItem
          onSelect={() => ask({ kind: "rename", url: tagUrl(tag.id), name: tag.name })}
        >
          <Rename aria-hidden />
          Rename
        </ActionMenuItem>
        {tag.restricted ? (
          <ActionMenuItem onSelect={() => ask({ kind: "open-tag", tag })}>
            <Open aria-hidden />
            Open to everyone
          </ActionMenuItem>
        ) : (
          <ActionMenuItem destructive onSelect={() => ask({ kind: "delete-tag", tag })}>
            <Delete aria-hidden />
            Delete
          </ActionMenuItem>
        )}
      </MoreActionsMenu>
    ),
  }));

  return (
    <>
      <PageHeader
        title="Dashboard tags"
        description="Members put tags on dashboards from the dashboards list. A tag can also limit who sees the shared dashboards that carry it."
      />
      <Callout>
        <p>
          A limit decides who sees a dashboard, not who can query the data. To limit the data, use{" "}
          <Link href="/settings/dataset-access" className="underline underline-offset-2">
            Dataset access
          </Link>
          .
        </p>
      </Callout>
      {error && !asking ? <ErrorNotice message={error} /> : null}
      <PageSection
        id="dashboard-tags-heading"
        title="Tags"
        description={`Once a tag is limited to a group, only its groups see shared dashboards with that tag. With several limited tags on a dashboard, a person needs access to each one. Whoever made the dashboard, and organisation Owners and Admins, always see it.${
          controls
            ? ""
            : " Limiting tags to groups needs an enterprise licence. Existing limits stay in force, and you can still take access away or open a tag to everyone."
        }`}
      >
        <DataTable
          ariaLabel="Tags"
          columns={tagColumns}
          data={tagRows}
          emptyMessage="No tags yet. Add one from a dashboard's menu."
        />
      </PageSection>
      {asking ? (
        <ConfirmDialog
          open
          {...question(asking)}
          pendingLabel="Saving…"
          pending={busy}
          confirmDisabled={asking.kind === "rename" && !name.trim()}
          error={error}
          onCancel={stopAsking}
          onConfirm={() => {
            if (asking.kind === "rename") void save(asking.url, withJson("PUT", { name }));
            else if (asking.kind === "open-tag") remove(`${tagUrl(asking.tag.id)}/restriction`);
            else remove(tagUrl(asking.tag.id));
          }}
        >
          {asking.kind === "rename" ? (
            <Input
              aria-label="Name"
              value={name}
              maxLength={MAX_TAG_NAME}
              onChange={(event) => setName(event.target.value)}
            />
          ) : null}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

/** What each confirmation says will happen. */
function question(asking: Asking) {
  switch (asking.kind) {
    case "rename":
      return {
        title: `Rename “${asking.name}”`,
        description: "Who sees which dashboards doesn't change.",
        confirmLabel: "Rename",
      };
    case "open-tag":
      return {
        title: `Open “${asking.tag.name}” to everyone?`,
        description:
          "Everyone in the project will see shared dashboards with this tag, unless another limited tag hides them.",
        confirmLabel: "Open to everyone",
        destructive: true,
      };
    case "delete-tag":
      return {
        title: `Delete “${asking.tag.name}”?`,
        description: "It is taken off every dashboard. The dashboards stay.",
        confirmLabel: "Delete",
        destructive: true,
      };
  }
}
