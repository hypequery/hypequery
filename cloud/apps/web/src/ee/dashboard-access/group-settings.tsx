"use client";

import { createContext, useContext, useState } from "react";
import { groupUrl } from "@/components/settings/access-changes";
import { GroupSettings, type GroupControls } from "@/components/settings/group-settings";
import type { MemberSummary } from "@/components/settings/organization-access-sections";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { withJson } from "@/lib/client/fetch";
import type { MemberGroup } from "@/lib/dashboards/group-store";
import { MAX_GROUP_NAME } from "@/lib/dashboards/tags";
import { AddSelect } from "./add-select";

const Members = createContext<readonly MemberSummary[]>([]);

const NewGroup: GroupControls["NewGroup"] = ({ save, busy }) => {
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

const AddMember: GroupControls["AddMember"] = ({ group, save, busy }) => {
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

const controls: GroupControls = { NewGroup, AddMember };

/** Settings › Groups with making and filling them, for an organisation with the entitlement. */
export function ManagedGroupSettings({
  members,
  groups,
}: {
  readonly members: readonly MemberSummary[];
  readonly groups: readonly MemberGroup[];
}) {
  return (
    <Members.Provider value={members}>
      <GroupSettings groups={groups} controls={controls} />
    </Members.Provider>
  );
}
