"use client";

import { useState, type ComponentType, type ReactNode } from "react";
import { RiDeleteBinLine as Delete, RiPencilLine as Rename } from "@remixicon/react";
import {
  ACTIONS_COLUMN,
  actionsHeader,
  groupUrl,
  Removable,
  useAccessChanges,
  type SaveAccess,
} from "@/components/settings/access-changes";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-section";
import { withJson } from "@/lib/client/fetch";
import { MAX_GROUP_NAME } from "@/lib/dashboards/tags";
import type { MemberGroup } from "@/lib/dashboards/group-store";

/** Making and filling groups, from `ee/dashboard-access`; absent without the entitlement. */
export type GroupControls = {
  readonly NewGroup: ComponentType<{ save: SaveAccess; busy: boolean }>;
  readonly AddMember: ComponentType<{ group: MemberGroup; save: SaveAccess; busy: boolean }>;
};

type Asking =
  | { readonly kind: "delete"; readonly group: MemberGroup }
  | { readonly kind: "rename"; readonly url: string; readonly name: string };

type GroupRow = { group: MemberGroup; members: ReactNode; actions: ReactNode };

const groupColumns: ColumnDef<GroupRow>[] = [
  {
    id: "group",
    header: "Group",
    cell: ({ row }) => row.original.group.name,
    meta: { className: "w-48" },
  },
  { id: "members", header: "Members", cell: ({ row }) => row.original.members },
  {
    id: "actions",
    header: actionsHeader,
    cell: ({ row }) => row.original.actions,
    meta: ACTIONS_COLUMN,
  },
];

/**
 * Settings › Groups, for Owners and Admins: the groups that dashboard tags and
 * datasets are limited to. Taking someone out and deleting a group need no licence.
 */
export function GroupSettings({
  groups,
  controls,
}: {
  readonly groups: readonly MemberGroup[];
  readonly controls?: GroupControls;
}) {
  const [name, setName] = useState("");
  const { asking, ask: open, stopAsking, save, remove, busy, error } = useAccessChanges<Asking>();
  const ask = (next: Asking) => {
    setName(next.kind === "rename" ? next.name : "");
    open(next);
  };

  const groupRows = groups.map((group): GroupRow => ({
    group,
    members: (
      <div className="flex flex-wrap items-center gap-1.5">
        {group.members.map((member) => (
          <Removable
            key={member.memberId}
            name={member.name || member.email}
            label={`Remove ${member.email} from ${group.name}`}
            disabled={busy}
            onRemove={() =>
              remove(`${groupUrl(group.id)}/members/${encodeURIComponent(member.memberId)}`)
            }
          />
        ))}
        {group.members.length ? null : <span className="text-muted-foreground">No members</span>}
        {controls ? <controls.AddMember group={group} save={save} busy={busy} /> : null}
      </div>
    ),
    actions: (
      <MoreActionsMenu label={`Options for ${group.name}`} tooltip="Options">
        {controls ? (
          <ActionMenuItem
            onSelect={() => ask({ kind: "rename", url: groupUrl(group.id), name: group.name })}
          >
            <Rename aria-hidden />
            Rename
          </ActionMenuItem>
        ) : null}
        <ActionMenuItem destructive onSelect={() => ask({ kind: "delete", group })}>
          <Delete aria-hidden />
          Delete
        </ActionMenuItem>
      </MoreActionsMenu>
    ),
  }));

  return (
    <>
      <PageHeader
        title="Groups"
        description={
          controls
            ? "Groups of members, to limit dashboard tags and datasets to. A person who leaves the organisation leaves its groups."
            : "Making groups and adding members needs an enterprise licence. Existing limits stay in force, and you can still take people out of a group or delete it."
        }
      />
      {error && !asking ? <ErrorNotice message={error} /> : null}
      {controls ? <controls.NewGroup save={save} busy={busy} /> : null}
      <DataTable
        ariaLabel="Groups"
        columns={groupColumns}
        data={groupRows}
        emptyMessage="No groups yet."
      />
      {asking ? (
        <ConfirmDialog
          open
          {...(asking.kind === "rename"
            ? {
                title: `Rename “${asking.name}”`,
                description: "Who sees what doesn't change.",
                confirmLabel: "Rename",
              }
            : {
                title: `Delete “${asking.group.name}”?`,
                description:
                  "Its members lose the dashboards and datasets it opened to them. What was limited to it stays limited: with no other group, only Owners and Admins can use a dataset, and only they and whoever made a dashboard see it.",
                confirmLabel: "Delete",
                destructive: true,
              })}
          pendingLabel="Saving…"
          pending={busy}
          confirmDisabled={asking.kind === "rename" && !name.trim()}
          error={error}
          onCancel={stopAsking}
          onConfirm={() => {
            if (asking.kind === "rename") void save(asking.url, withJson("PUT", { name }));
            else remove(groupUrl(asking.group.id));
          }}
        >
          {asking.kind === "rename" ? (
            <Input
              aria-label="Name"
              value={name}
              maxLength={MAX_GROUP_NAME}
              onChange={(event) => setName(event.target.value)}
            />
          ) : null}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
