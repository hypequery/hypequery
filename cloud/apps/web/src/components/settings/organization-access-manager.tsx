"use client";

import { InlineNotice, PageSection } from "@/components/ui/page-section";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { RiErrorWarningLine as CircleAlert, RiSendPlaneLine as Send } from "@remixicon/react";

import { authClient } from "@/lib/client/auth-client";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { INVITABLE_ROLES, roleDescription, roleLabel } from "@/lib/organizations/capabilities";
import { canInviteEmail, type OrganizationAccessPolicy } from "@/lib/organizations/access-policy";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  OrganizationPeople,
  type InvitationSummary,
  type MemberSummary,
} from "./organization-access-sections";
import { ErrorNotice } from "@/components/ui/error-notice";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

export function OrganizationAccessManager({
  organizationId,
  viewer,
  initialPolicy,
  initialMembers,
  initialInvitations,
  sendsMail = true,
}: {
  organizationId: string;
  viewer: { userId: string; role: string };
  initialPolicy: OrganizationAccessPolicy;
  initialMembers: MemberSummary[];
  initialInvitations: InvitationSummary[];
  /** False on an instance without mail: the admin passes the invitation link on. */
  sendsMail?: boolean;
}) {
  const [members, setMembers] = useState(initialMembers);
  const [removing, setRemoving] = useState<MemberSummary | null>(null);
  const [roleChange, setRoleChange] = useState<{ target: MemberSummary; role: string } | null>(
    null,
  );
  const [invitations, setInvitations] = useState(initialInvitations);
  // What last went well; each action keeps its own error and running flag (one per row).
  const [notice, setNotice] = useState<string | null>(null);
  const inviting = useAsyncAction({ fallback: "Could not send the invitation." });
  const roles = useAsyncAction({ fallback: "Could not change the role." });
  const removal = useAsyncAction({ fallback: "Could not remove the member." });
  const cancels = useAsyncAction({ fallback: "Could not cancel the invitation." });
  const form = useForm<{ email: string; role: "member" | "admin" | "analyst" }>({
    defaultValues: { email: "", role: "member" },
  });
  const invite = (values: { email: string; role: "member" | "admin" | "analyst" }) => {
    setNotice(null);
    return inviting.run(async () => {
      if (!canInviteEmail(values.email, initialPolicy))
        throw new Error("This email domain is not in the approved list.");
      const { data, error } = await authClient.organization.inviteMember({
        organizationId,
        email: values.email,
        // The client's types know only Better Auth's default roles; the server also has Analyst.
        role: values.role as "member" | "admin",
      });
      if (error || !data) throw new Error(error?.message ?? "Could not send the invitation.");
      setInvitations((current) => [
        ...current.filter((invitation) => invitation.id !== data.id),
        {
          id: data.id,
          email: data.email,
          role: typeof data.role === "string" ? data.role : values.role,
          expiresAt: new Date(data.expiresAt).toISOString(),
        },
      ]);
      form.reset();
      setNotice(
        sendsMail
          ? `Invitation sent to ${values.email}.`
          : `Invitation created for ${values.email}. Copy its link from Pending invitations.`,
      );
    });
  };

  // Better Auth checks the roles again, keeps the last owner, and audits both.
  const changeRole = (target: MemberSummary, role: string) => {
    setNotice(null);
    return roles.run(
      async () => {
        const { error } = await authClient.organization.updateMemberRole({
          organizationId,
          memberId: target.id,
          // As above: the server accepts Analyst, the client's types don't name it.
          role: role as "member" | "admin" | "owner",
        });
        if (error) throw new Error(error.message ?? "Could not change the role.");
        setMembers((current) =>
          current.map((entry) => (entry.id === target.id ? { ...entry, role } : entry)),
        );
        setNotice(`${target.email} is now ${roleLabel(role)}.`);
        return true;
      },
      { key: target.id },
    );
  };

  const remove = (target: MemberSummary) =>
    removal.run(async () => {
      const { error } = await authClient.organization.removeMember({
        organizationId,
        memberIdOrEmail: target.id,
      });
      if (error) throw new Error(error.message ?? "Could not remove the member.");
      setMembers((current) => current.filter((entry) => entry.id !== target.id));
      setRemoving(null);
      setNotice(`${target.email} was removed.`);
    });

  const cancel = (invitationId: string) => {
    setNotice(null);
    return cancels.run(
      async () => {
        const { error } = await authClient.organization.cancelInvitation({ invitationId });
        if (error) throw new Error(error.message ?? "Could not cancel the invitation.");
        setInvitations((current) => current.filter((invitation) => invitation.id !== invitationId));
      },
      { key: invitationId },
    );
  };
  const failure = inviting.error ?? cancels.error;

  return (
    <div className="space-y-6">
      <PageSection
        id="invite-heading"
        title="Invite a member"
        description={
          initialPolicy.inviteMode === "approved-domains" && initialPolicy.approvedDomains.length
            ? `Invite a teammate and choose their role. Invitations are limited to ${initialPolicy.approvedDomains.join(", ")}.`
            : "Invite a teammate and choose their role."
        }
      >
        <form
          onSubmit={form.handleSubmit(invite)}
          className="grid items-center gap-3 sm:grid-cols-[1fr_150px_auto]"
        >
          <Input
            type="email"
            placeholder="person@example.com"
            aria-label="Email address"
            {...form.register("email", { required: true })}
          />
          <Controller
            control={form.control}
            name="role"
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger aria-label="Role" className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INVITABLE_ROLES.map((role) => (
                    <SelectItem key={role} value={role}>
                      {roleLabel(role)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
          <Button
            type="submit"
            loading={form.formState.isSubmitting}
            loadingText="Sending…"
            size="sm"
          >
            <Send className="size-4" />
            Invite
          </Button>
        </form>
      </PageSection>

      {failure ? (
        <ErrorNotice message={failure} />
      ) : notice ? (
        <InlineNotice className="flex items-center gap-2">
          <CircleAlert className="size-3.5" />
          {notice}
        </InlineNotice>
      ) : null}

      <OrganizationPeople
        viewer={viewer}
        members={members}
        invitations={invitations}
        cancelling={cancels.isRunning}
        changingRole={roles.isRunning}
        onCancel={(id) => void cancel(id)}
        onChangeRole={(target, role) => {
          roles.reset();
          setRoleChange({ target, role });
        }}
        onRemove={(target) => {
          removal.reset();
          setRemoving(target);
        }}
      />

      <Dialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open && !removal.running) setRemoving(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Remove {removing?.name || removing?.email}?</DialogTitle>
            <DialogDescription>
              {removing?.email} loses access to this organisation straight away. API and deploy keys
              they created keep working until you revoke them in Keys.
            </DialogDescription>
          </DialogHeader>
          {removal.error ? <ErrorNotice message={removal.error} /> : null}
          <div className="grid grid-cols-2 gap-2">
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={removal.running}
              onClick={() => setRemoving(null)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              type="button"
              variant="destructive"
              loading={removal.running}
              loadingText="Removing…"
              onClick={() => removing && void remove(removing)}
            >
              Remove
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={roleChange !== null}
        title={
          roleChange
            ? `Make ${roleChange.target.name || roleChange.target.email} ${roleLabel(roleChange.role)}?`
            : "Change role?"
        }
        description={roleChange ? roleDescription(roleChange.role) : "This changes their access."}
        confirmLabel="Change role"
        pendingLabel="Changing…"
        pending={roleChange ? roles.isRunning(roleChange.target.id) : false}
        error={roles.error}
        onConfirm={() => {
          if (!roleChange) return;
          void changeRole(roleChange.target, roleChange.role).then((changed) => {
            if (changed) setRoleChange(null);
          });
        }}
        onCancel={() => {
          if (!roleChange || !roles.isRunning(roleChange.target.id)) {
            setRoleChange(null);
            roles.reset();
          }
        }}
      />
    </div>
  );
}
