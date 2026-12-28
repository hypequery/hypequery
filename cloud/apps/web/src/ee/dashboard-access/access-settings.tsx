"use client";

import { createContext, useContext, useState } from "react";
import {
  DashboardTagSettings,
  groupUrl,
  type DashboardAccessControls,
  type DashboardTagSettingsProps,
} from "@/components/settings/dashboard-tag-settings";
import type { MemberSummary } from "@/components/settings/organization-access-sections";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { withJson } from "@/lib/client/fetch";
import { MAX_GROUP_NAME } from "@/lib/dashboards/tags";

const Members = createContext<readonly MemberSummary[]>([]);

/** A small dropdown that does something with what is picked, and keeps no value. */
function AddSelect({
  label,
  text,
  options,
  busy,
  onPick,
}: {
  label: string;
  text: string;
  options: readonly { readonly id: string; readonly name: string }[];
  busy: boolean;
  onPick: (id: string) => void;
}) {
  if (!options.length) return null;
  return (
    <Select value="" onValueChange={onPick} disabled={busy}>
      <SelectTrigger aria-label={label} className="h-7 w-auto gap-1 text-muted-foreground">
        {text}
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            {option.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const NewGroup: DashboardAccessControls["NewGroup"] = ({ save, busy }) => {
  const [name, setName] = useState("");
  return (
    <form
      className="mb-4 flex max-w-md items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        void save("/api/member-groups", withJson("POST", { name })).then((saved) => {
          if (saved) setName("");
        });
      }}
    >
      <Input
        aria-label="New group"
        placeholder="New group"
        value={name}
        maxLength={MAX_GROUP_NAME}
        onChange={(event) => setName(event.target.value)}
      />
      <Button type="submit" size="sm" disabled={!name.trim() || busy}>
        Create group
      </Button>
    </form>
  );
};

const AddMember: DashboardAccessControls["AddMember"] = ({ group, save, busy }) => {
  const members = useContext(Members);
  const inGroup = new Set(group.members.map((member) => member.memberId));
  return (
    <AddSelect
      label={`Add a member to ${group.name}`}
      text="Add member"
      busy={busy}
      options={members
        .filter((member) => !inGroup.has(member.id))
        .map((member) => ({ id: member.id, name: `${member.name} (${member.email})` }))}
      onPick={(id) =>
        void save(`${groupUrl(group.id)}/members/${encodeURIComponent(id)}`, { method: "PUT" })
      }
    />
  );
};

const AddGroup: DashboardAccessControls["AddGroup"] = ({ tag, groups, save, busy }) => {
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const granted = new Set(tag.groups.map((group) => group.id));
  const grant = (groupId: string) =>
    save(`${groupUrl(groupId)}/tags/${encodeURIComponent(tag.id)}`, { method: "PUT" });
  return (
    <>
      <AddSelect
        label={`Limit ${tag.name} to a group`}
        text={tag.restricted ? "Add group" : "Limit to a group"}
        busy={busy}
        options={groups.filter((group) => !granted.has(group.id))}
        onPick={(id) => {
          // The first group closes the tag's dashboards to everyone else, so ask.
          if (tag.restricted) void grant(id);
          else setPicked(groups.find((group) => group.id === id) ?? null);
        }}
      />
      {picked ? (
        <ConfirmDialog
          open
          title={`Limit “${tag.name}” to ${picked.name}?`}
          description="Everyone else stops seeing shared dashboards with this tag, except whoever made each one, and organisation Owners and Admins."
          confirmLabel="Limit tag"
          pendingLabel="Saving…"
          pending={busy}
          // A failure shows above the tables, once this closes.
          onConfirm={() => void grant(picked.id).finally(() => setPicked(null))}
          onCancel={() => setPicked(null)}
        />
      ) : null}
    </>
  );
};

const controls: DashboardAccessControls = { NewGroup, AddMember, AddGroup };

/** Settings › Dashboard tags with what gives access, for an organisation with the entitlement. */
export function DashboardAccessSettings({
  members,
  ...props
}: DashboardTagSettingsProps & { readonly members: readonly MemberSummary[] }) {
  return (
    <Members.Provider value={members}>
      <DashboardTagSettings {...props} controls={controls} />
    </Members.Provider>
  );
}
