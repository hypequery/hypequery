"use client";

import { useRouter } from "next/navigation";
import { useState, type ComponentType, type ReactNode } from "react";
import {
  RiCloseLine as Remove,
  RiDeleteBinLine as Delete,
  RiLockUnlockLine as Open,
  RiPencilLine as Rename,
} from "@remixicon/react";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { IconButton } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Input } from "@/components/ui/input";
import { PageHeader, PageSection } from "@/components/ui/page-section";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { MAX_GROUP_NAME, MAX_TAG_NAME } from "@/lib/dashboards/tags";
import type { ManagedTag, MemberGroup } from "@/lib/dashboards/group-store";

/** Saves a change, then reads the page again; a failure shows above the tables. */
export type SaveAccess = (url: string, init: RequestInit) => Promise<boolean>;

/** What gives access, from `ee/dashboard-access`; absent without the entitlement. */
export type DashboardAccessControls = {
  readonly NewGroup: ComponentType<{ save: SaveAccess; busy: boolean }>;
  readonly AddMember: ComponentType<{ group: MemberGroup; save: SaveAccess; busy: boolean }>;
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
export const groupUrl = (groupId: string) => `/api/member-groups/${encodeURIComponent(groupId)}`;

type Asking =
  | { readonly kind: "open-tag" | "delete-tag"; readonly tag: ManagedTag }
  | { readonly kind: "delete-group"; readonly group: MemberGroup }
  | {
      readonly kind: "rename";
      readonly noun: "tag" | "group";
      readonly url: string;
      readonly name: string;
    };

type TagRow = { tag: ManagedTag; who: ReactNode; actions: ReactNode };
type GroupRow = { group: MemberGroup; members: ReactNode; actions: ReactNode };
const ACTIONS = { className: "w-12 text-right" };
const actionsHeader = () => <span className="sr-only">Actions</span>;

const tagColumns: ColumnDef<TagRow>[] = [
  {
    id: "tag",
    header: "Tag",
    cell: ({ row }) => row.original.tag.name,
    meta: { className: "w-48" },
  },
  { id: "who", header: "Who sees shared dashboards", cell: ({ row }) => row.original.who },
  { id: "actions", header: actionsHeader, cell: ({ row }) => row.original.actions, meta: ACTIONS },
];
const groupColumns: ColumnDef<GroupRow>[] = [
  {
    id: "group",
    header: "Group",
    cell: ({ row }) => row.original.group.name,
    meta: { className: "w-48" },
  },
  { id: "members", header: "Members", cell: ({ row }) => row.original.members },
  { id: "actions", header: actionsHeader, cell: ({ row }) => row.original.actions, meta: ACTIONS },
];

/** A name with a button that takes it away. */
function Removable({
  name,
  label,
  disabled,
  onRemove,
}: {
  name: string;
  label: string;
  disabled: boolean;
  onRemove: () => void;
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-0.5 rounded-md bg-border/40 pl-2 text-foreground">
      <span className="truncate">{name}</span>
      <IconButton
        type="button"
        variant="ghost"
        tooltip={label}
        aria-label={label}
        disabled={disabled}
        className="size-6 [&_svg]:size-3.5"
        onClick={onRemove}
      >
        <Remove aria-hidden />
      </IconButton>
    </span>
  );
}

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
  const router = useRouter();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [name, setName] = useState("");
  const action = useAsyncAction({ fallback: "Could not save. Try again." });
  const busy = action.running;
  const save: SaveAccess = async (url, init) =>
    (await action.run(async () => {
      await requestJson(url, init);
      setAsking(null);
      router.refresh();
      return true;
    })) ?? false;
  const remove = (url: string) => void save(url, { method: "DELETE" });
  const ask = (next: Asking) => {
    action.reset();
    setName(next.kind === "rename" ? next.name : "");
    setAsking(next);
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
          onSelect={() => ask({ kind: "rename", noun: "tag", url: tagUrl(tag.id), name: tag.name })}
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
            onSelect={() =>
              ask({ kind: "rename", noun: "group", url: groupUrl(group.id), name: group.name })
            }
          >
            <Rename aria-hidden />
            Rename
          </ActionMenuItem>
        ) : null}
        <ActionMenuItem destructive onSelect={() => ask({ kind: "delete-group", group })}>
          <Delete aria-hidden />
          Delete
        </ActionMenuItem>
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
          A limit decides who sees a dashboard, not who can query the data. Anyone who can use chat
          can still ask about the same datasets.
        </p>
      </Callout>
      {action.error && !asking ? <ErrorNotice message={action.error} /> : null}
      <PageSection
        id="dashboard-tags-heading"
        title="Tags"
        description="Once a tag is limited to a group, only its groups see shared dashboards with that tag. With several limited tags on a dashboard, a person needs access to each one. Whoever made the dashboard, and organisation Owners and Admins, always see it."
      >
        <DataTable
          ariaLabel="Tags"
          columns={tagColumns}
          data={tagRows}
          emptyMessage="No tags yet. Add one from a dashboard's menu."
        />
      </PageSection>
      <PageSection
        id="dashboard-groups-heading"
        title="Groups"
        description={
          controls
            ? "Members who see the same limited dashboards. A person who leaves the organisation leaves its groups."
            : "Making groups and limiting tags to them needs an enterprise licence. Existing limits stay in force, and you can still take access away or open a tag to everyone."
        }
      >
        {controls ? <controls.NewGroup save={save} busy={busy} /> : null}
        {controls || groups.length ? (
          <DataTable
            ariaLabel="Groups"
            columns={groupColumns}
            data={groupRows}
            emptyMessage="No groups yet."
          />
        ) : null}
      </PageSection>
      {asking ? (
        <ConfirmDialog
          open
          {...question(asking)}
          pendingLabel="Saving…"
          pending={busy}
          confirmDisabled={asking.kind === "rename" && !name.trim()}
          error={action.error}
          onCancel={() => {
            action.reset();
            setAsking(null);
          }}
          onConfirm={() => {
            if (asking.kind === "rename") void save(asking.url, withJson("PUT", { name }));
            else if (asking.kind === "open-tag") remove(`${tagUrl(asking.tag.id)}/restriction`);
            else if (asking.kind === "delete-group") remove(groupUrl(asking.group.id));
            else remove(tagUrl(asking.tag.id));
          }}
        >
          {asking.kind === "rename" ? (
            <Input
              aria-label="Name"
              value={name}
              maxLength={asking.noun === "tag" ? MAX_TAG_NAME : MAX_GROUP_NAME}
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
    case "delete-group":
      return {
        title: `Delete “${asking.group.name}”?`,
        description:
          "Its members lose the dashboards it opened to them. Tags limited to it stay limited: with no other group, only Owners, Admins and whoever made each dashboard see them.",
        confirmLabel: "Delete",
        destructive: true,
      };
  }
}
