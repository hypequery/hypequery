"use client";

import { useState } from "react";
import { RiStackLine as Boxes, RiCloseLine as X } from "@remixicon/react";

import { LiveDataNotice } from "@/components/app/live-data-notice";
import { EmptyReleaseState } from "@/components/deployments/empty-release-state";
import { RepeatDeploymentToast } from "@/components/deployments/repeat-deployment-toast";
import { useDeploymentStatusRefresh } from "@/components/deployments/use-deployment-status-refresh";
import { IconButton } from "@/components/ui/button";
import type { DatasetWorkspace as DatasetWorkspaceData } from "@/lib/datasets/overview";
import { DatasetReleaseView } from "./dataset-release-view";

export function DatasetWorkspace({
  workspace,
  canManage,
  canConfigure,
  codeManaged,
  connectionConfigured,
  selectedFile,
  draftName,
}: {
  workspace: DatasetWorkspaceData;
  canManage: boolean;
  canConfigure: boolean;
  /** Code deploys own the project, so the AI editor is read-only. */
  codeManaged: boolean;
  connectionConfigured: boolean;
  selectedFile?: string;
  draftName?: string;
}) {
  const [noticeDismissed, setNoticeDismissed] = useState(false);

  const [noticeFor, setNoticeFor] = useState(workspace.requestedReleaseNotFound);
  if (noticeFor !== workspace.requestedReleaseNotFound) {
    setNoticeFor(workspace.requestedReleaseNotFound);
    setNoticeDismissed(false);
  }

  useDeploymentStatusRefresh({
    revision: workspace.activeRevision,
    inProgress: workspace.hasOperationInProgress,
  });

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      {draftName ? (
        <div className="border-b border-border bg-bg-alt px-4 py-3 text-base">
          <p className="font-medium">Code draft: {draftName}</p>
          <p className="mt-1 text-muted-foreground">
            Read-only. Deploy changes from your repository to update this draft.
          </p>
        </div>
      ) : null}
      <RepeatDeploymentToast
        activeReleaseIdentity={workspace.activeReleaseIdentity}
        activeRevision={workspace.activeRevision}
        operationUpdatedAt={workspace.activeOperationUpdatedAt}
        operationIsLive={workspace.activeOperationIsLive}
      />
      {!connectionConfigured ? <LiveDataNotice canConfigure={canConfigure} /> : null}
      {workspace.requestedReleaseNotFound && !noticeDismissed ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-4 border-y border-border px-3 py-2 text-base text-muted-foreground"
        >
          <span>That deployment was not found in this project.</span>
          <IconButton
            type="button"
            variant="ghost"
            tooltip="Dismiss deployment notice"
            aria-label="Dismiss deployment notice"
            onClick={() => setNoticeDismissed(true)}
            className="size-7 text-text-dim"
          >
            <X />
          </IconButton>
        </div>
      ) : null}
      {!workspace.releases.length ? (
        <EmptyReleaseState icon={Boxes} target={workspace.target} canDeploy={canManage} />
      ) : (
        <DatasetReleaseView
          workspace={workspace}
          canManage={canManage}
          selectedFile={selectedFile}
          codeManaged={codeManaged}
        />
      )}
    </div>
  );
}
