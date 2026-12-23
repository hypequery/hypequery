"use client";

import { LocalDateTime } from "@/components/ui/local-date-time";
import { PageSection } from "@/components/ui/page-section";
import {
  RiDeleteBinLine as Trash2,
  RiFileCopyLine as Copy,
  RiUserUnfollowLine as UserMinus,
} from "@remixicon/react";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { roleLabel } from "@/lib/organizations/capabilities";
import { memberActions, type MemberActions } from "@/lib/organizations/member-management";

export type MemberSummary = {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: string;
};
export type InvitationSummary = {
  id: string;
  email: string;
  role: string | null;
  expiresAt: string;
};

function RoleBadge({ role }: { role: string | null }) {
  return (
    <span className="rounded-md bg-border/40 px-2 py-1 text-xs font-medium text-text-dim">
      {roleLabel(role)}
    </span>
  );
}

/** A member with what the viewer may do to them; the callbacks ride in the row so columns stay stable. */
type MemberRow = {
  member: MemberSummary;
  you: boolean;
  actions: MemberActions;
  changingRole: boolean;
  onChangeRole: (role: string) => void;
  onRemove: () => void;
};

type InvitationRow = {
  invitation: InvitationSummary;
  cancelling: boolean;
  onCancel: () => void;
};

const ACTIONS = { className: "w-12 text-right" };

const memberColumns: ColumnDef<MemberRow>[] = [
  {
    id: "member",
    header: "Member",
    cell: ({ row: { original } }) => (
      <div className="min-w-0">
        <p className="truncate font-medium">
          {original.member.name}
          {original.you ? <span className="ml-1.5 text-muted-foreground">(you)</span> : null}
        </p>
        <p className="truncate text-muted-foreground">{original.member.email}</p>
      </div>
    ),
  },
  {
    id: "role",
    header: "Role",
    cell: ({ row: { original } }) =>
      original.actions.canChangeRole ? (
        <Select
          value={original.member.role}
          onValueChange={(role) => {
            if (role !== original.member.role) original.onChangeRole(role);
          }}
          disabled={original.changingRole}
        >
          <SelectTrigger aria-label={`Role for ${original.member.email}`} className="h-8 w-[130px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {original.actions.roles.map((role) => (
              <SelectItem key={role} value={role}>
                {roleLabel(role)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <RoleBadge role={original.member.role} />
      ),
    meta: { className: "w-40" },
  },
  {
    id: "actions",
    header: () => <span className="sr-only">Actions</span>,
    cell: ({ row: { original } }) =>
      original.actions.canRemove ? (
        <MoreActionsMenu
          label={`Options for ${original.member.email}`}
          tooltip="Options"
          width="w-48"
        >
          <ActionMenuItem
            aria-label={`Remove ${original.member.email}`}
            destructive
            onSelect={original.onRemove}
          >
            <UserMinus aria-hidden />
            Remove from organisation
          </ActionMenuItem>
        </MoreActionsMenu>
      ) : null,
    meta: ACTIONS,
  },
];

/** Copies the link the invitation email carries: how an instance without mail invites (decision 0034). */
async function copyInvitationLink(invitationId: string) {
  const link = `${window.location.origin}/accept-invitation?invitationId=${encodeURIComponent(invitationId)}`;
  try {
    await navigator.clipboard.writeText(link);
    toast.success("Invitation link copied");
  } catch {
    // Clipboard access is refused over plain HTTP, which self-hosted instances may use.
    toast.error("Couldn't copy the invitation link", { description: link });
  }
}

const invitationColumns: ColumnDef<InvitationRow>[] = [
  {
    id: "email",
    header: "Email",
    cell: ({ row: { original } }) => (
      <div className="min-w-0">
        <p className="truncate">{original.invitation.email}</p>
        <p className="text-base text-muted-foreground">
          Expires <LocalDateTime value={original.invitation.expiresAt} dateOnly />
        </p>
      </div>
    ),
  },
  {
    id: "role",
    header: "Role",
    cell: ({ row }) => <RoleBadge role={row.original.invitation.role} />,
    meta: { className: "w-40" },
  },
  {
    id: "actions",
    header: () => <span className="sr-only">Actions</span>,
    cell: ({ row: { original } }) => (
      <MoreActionsMenu
        label={`Options for invitation to ${original.invitation.email}`}
        tooltip="Options"
        width="w-52"
      >
        <ActionMenuItem
          aria-label={`Copy invitation link for ${original.invitation.email}`}
          onSelect={() => void copyInvitationLink(original.invitation.id)}
        >
          <Copy aria-hidden />
          Copy invitation link
        </ActionMenuItem>
        <ActionMenuItem
          aria-label={`Cancel invitation for ${original.invitation.email}`}
          destructive
          disabled={original.cancelling}
          onSelect={original.onCancel}
        >
          <Trash2 aria-hidden />
          Cancel invitation
        </ActionMenuItem>
      </MoreActionsMenu>
    ),
    meta: ACTIONS,
  },
];

export function OrganizationPeople({
  viewer,
  members,
  invitations,
  cancelling,
  changingRole,
  onCancel,
  onChangeRole,
  onRemove,
}: {
  viewer: { userId: string; role: string };
  members: MemberSummary[];
  invitations: InvitationSummary[];
  /** Whether that invitation's cancel, or that member's role change, is running. */
  cancelling: (invitationId: string) => boolean;
  changingRole: (memberId: string) => boolean;
  onCancel: (invitationId: string) => void;
  onChangeRole: (member: MemberSummary, role: string) => void;
  onRemove: (member: MemberSummary) => void;
}) {
  return (
    <>
      <PageSection id="members-heading" title="Members">
        <DataTable
          columns={memberColumns}
          data={members.map((member) => ({
            member,
            you: member.userId === viewer.userId,
            actions: memberActions(viewer, member),
            changingRole: changingRole(member.id),
            onChangeRole: (role: string) => onChangeRole(member, role),
            onRemove: () => onRemove(member),
          }))}
          pageSize={25}
          getRowId={(row) => row.member.id}
          ariaLabel="Members"
          emptyMessage="No members."
        />
      </PageSection>
      <PageSection id="pending-heading" title="Pending invitations">
        <DataTable
          columns={invitationColumns}
          data={invitations.map((invitation) => ({
            invitation,
            cancelling: cancelling(invitation.id),
            onCancel: () => onCancel(invitation.id),
          }))}
          pageSize={25}
          getRowId={(row) => row.invitation.id}
          ariaLabel="Pending invitations"
          emptyMessage="No pending invitations."
        />
      </PageSection>
    </>
  );
}
