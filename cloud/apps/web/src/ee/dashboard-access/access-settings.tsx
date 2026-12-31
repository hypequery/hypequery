"use client";

import { useState } from "react";
import { groupUrl } from "@/components/settings/access-changes";
import {
  DashboardTagSettings,
  type DashboardAccessControls,
  type DashboardTagSettingsProps,
} from "@/components/settings/dashboard-tag-settings";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AddSelect } from "./add-select";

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

const controls: DashboardAccessControls = { AddGroup };

/** Settings › Dashboard tags with what gives access, for an organisation with the entitlement. */
export function DashboardAccessSettings(props: DashboardTagSettingsProps) {
  return <DashboardTagSettings {...props} controls={controls} />;
}
