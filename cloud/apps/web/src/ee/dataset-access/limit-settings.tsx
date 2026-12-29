"use client";

import { useState } from "react";
import {
  DatasetLimitSettings,
  limitUrl,
  type DatasetLimitControls,
  type DatasetLimitSettingsProps,
} from "@/components/settings/dataset-limit-settings";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AddSelect } from "@/ee/dashboard-access/add-select";
import { withJson } from "@/lib/client/fetch";

const AddGroup: DatasetLimitControls["AddGroup"] = ({
  projectId,
  dataset,
  limit,
  groups,
  save,
  busy,
}) => {
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const granted = new Set(limit?.groups.map((group) => group.id));
  return (
    <>
      <AddSelect
        label={limit ? `Open ${dataset} to another group` : `Limit ${dataset} to a group`}
        text={limit ? "Add group" : "Limit to a group"}
        busy={busy}
        options={groups.filter((group) => !granted.has(group.id))}
        onPick={(id) => setPicked(groups.find((group) => group.id === id) ?? null)}
      />
      {picked ? (
        <ConfirmDialog
          open
          {...(limit
            ? {
                title: `Open “${dataset}” to ${picked.name}?`,
                description:
                  "Its members will be able to query this dataset, now and as people join the group.",
                confirmLabel: "Add group",
              }
            : {
                title: `Limit “${dataset}” to ${picked.name}?`,
                description:
                  "Everyone else, except organisation Owners and Admins, loses it at once: in chat, on dashboards and in connected agents. Their old chats that used it won't open, and they can't open this project's drafts or old versions, publish to it or roll it back.",
                confirmLabel: "Limit dataset",
              })}
          pendingLabel="Saving…"
          pending={busy}
          // A failure shows above the tables, once this closes.
          onConfirm={() =>
            void (
              limit
                ? save(`${limitUrl(limit.id)}/groups/${encodeURIComponent(picked.id)}`, {
                    method: "PUT",
                  })
                : save(
                    "/api/dataset-limits",
                    withJson("POST", { projectId, dataset, groupId: picked.id }),
                  )
            ).finally(() => setPicked(null))
          }
          onCancel={() => setPicked(null)}
        />
      ) : null}
    </>
  );
};

const controls: DatasetLimitControls = { AddGroup };

/** Settings › Dataset access with what gives access, for an organisation with the entitlement. */
export function ManagedDatasetLimits(props: DatasetLimitSettingsProps) {
  return <DatasetLimitSettings {...props} controls={controls} />;
}
