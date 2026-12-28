"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ProtocolDeploymentDataset } from "@hypequery/protocol";
import { CreateDraftDialog } from "@/components/app/workspace-draft-dialogs";
import { draftWorkspaceHref } from "@/components/app/workspace-selection";
import { WorkspaceHeaderContent } from "@/components/app/workspace-header";

import { Button } from "@/components/ui/button";
import { DeploymentActivationConfirm } from "@/components/deployments/activation-confirm";
import type { DatasetWorkspace } from "@/lib/datasets/overview";
import { PublishedModelDocuments } from "@/components/semantic-draft/documents/model-documents";
import { DataModelTable } from "./data-model-table";
import { DatasetSourceWorkspace } from "./dataset-source-workspace";
import { fetchTile } from "@/components/dashboards/page/cloud-source";
import { productionAnswers } from "@/components/assistant/answer-source";
import { ModelDiagram, type DiagramRowPreview } from "./model-diagram";
import { modelPageSearch, resolveModelPage, type ModelViewOption } from "./model-navigation";
import { useModelNavigation } from "./use-model-navigation";

/** Why a model built in hypequery has no code page. */
export const CODE_UNAVAILABLE =
  "This model was built in hypequery. Code view is for models deployed from code.";
/** Rows preview where dashboards run: on Production, not an older version or a draft. */
const PRODUCTION_ROWS: DiagramRowPreview = { runTile: fetchTile, answers: productionAnswers };
const ROWS_ON_PRODUCTION: DiagramRowPreview = {
  unavailable: "Rows preview on Production. This version shows its fields.",
};

export function DatasetReleaseView({
  workspace,
  canManage,
  selectedFile,
  codeManaged = false,
}: {
  workspace: DatasetWorkspace;
  canManage: boolean;
  selectedFile?: string;
  codeManaged?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const viewing = workspace.viewing;
  const canViewCode = viewing?.releaseSource === "code";
  const views: ModelViewOption[] = [
    { view: "diagram" },
    { view: "documents" },
    canViewCode ? { view: "code" } : { view: "code", unavailable: CODE_UNAVAILABLE },
  ];
  // A file link from outside the Data model's route still opens the code.
  const { requested, navigate, hrefFor } = useModelNavigation(
    selectedFile && canViewCode ? { view: "code" } : null,
  );
  const page = resolveModelPage({ requested, datasets: viewing?.datasets ?? [], views });
  const router = useRouter();
  // Production is read-only: a member who can make drafts edits through one.
  const [creatingDraft, setCreatingDraft] = useState(false);
  const canDraft = Boolean(viewing?.isLive) && canManage;
  const [shown, setShown] = useState({
    releaseIdentity: viewing?.releaseIdentity,
    activeRevision: workspace.activeRevision,
  });
  if (
    shown.releaseIdentity !== viewing?.releaseIdentity ||
    shown.activeRevision !== workspace.activeRevision
  ) {
    setShown({
      releaseIdentity: viewing?.releaseIdentity,
      activeRevision: workspace.activeRevision,
    });
    setConfirming(false);
  }

  const viewingLabel = viewing?.releaseIdentity.slice(0, 8) ?? "";
  const draft = viewing?.draft;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <WorkspaceHeaderContent
        context={
          <nav
            aria-label="Model context"
            className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs"
          >
            <span className="font-semibold">Data Model</span>
          </nav>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {draft && !viewing?.isLive ? (
              <>
                <span className="mr-1 text-base text-text-dim">
                  {draft.stale ? "Update draft before promoting" : "All changes saved"}
                </span>
                <Button size="sm" disabled title="You are viewing the saved draft">
                  Save
                </Button>
              </>
            ) : null}
            {viewing && !viewing.isLive && !draft && canManage ? (
              <Button
                size="sm"
                variant="outline"
                disabled={workspace.hasOperationInProgress}
                onClick={() => setConfirming(true)}
              >
                Make live
              </Button>
            ) : null}
          </div>
        }
      />

      {viewing && confirming ? (
        <div className="shrink-0 px-4 py-3">
          <DeploymentActivationConfirm
            release={{
              label: draft?.name ?? viewingLabel,
              releaseIdentity: viewing.releaseIdentity,
              wasActive: viewing.wasActive,
            }}
            expectedRevision={workspace.activeRevision}
            endpoint={draft ? `/api/drafts/${draft.id}/promote` : undefined}
            onCancel={() => setConfirming(false)}
            onDone={() => setConfirming(false)}
          />
        </div>
      ) : null}
      {viewing ? (
        <DataModelTable
          key={viewing.releaseIdentity}
          {...(canDraft
            ? {
                sidebarFooter: (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full"
                    onClick={() => setCreatingDraft(true)}
                  >
                    Create a draft to edit
                  </Button>
                ),
              }
            : {})}
          page={page}
          onNavigate={navigate}
          hrefFor={hrefFor}
          views={views}
          viewContent={
            page?.view === "diagram" ? (
              <ModelDiagram
                datasets={viewing.datasets}
                rows={viewing.isLive ? PRODUCTION_ROWS : ROWS_ON_PRODUCTION}
                layoutKey="published"
                onOpenDataset={(dataset) => navigate({ view: "dataset", dataset, tab: "measures" })}
              />
            ) : page?.view === "documents" ? (
              <PublishedModelDocuments
                // The glossary reads names, labels and synonyms, which both versions share.
                datasets={viewing.datasets as readonly ProtocolDeploymentDataset[]}
                document={page.doc}
                {...(canDraft ? { onEdit: () => setCreatingDraft(true) } : {})}
              />
            ) : page?.view === "code" ? (
              <DatasetSourceWorkspace viewing={viewing} requestedFile={selectedFile} />
            ) : undefined
          }
          datasets={viewing.datasets}
          versionLabel={
            draft && !viewing.isLive
              ? `Draft ${draft.name}`
              : `${viewing.isLive ? "Production" : "Version"} ${viewingLabel}`
          }
          draft={draft && !viewing.isLive ? draft : undefined}
          codeManaged={draft ? viewing.releaseSource === "code" : codeManaged}
        />
      ) : null}
      {canDraft ? (
        <CreateDraftDialog
          open={creatingDraft}
          setOpen={setCreatingDraft}
          published
          // Opens the new draft on the page you were on.
          onCreated={(created) => {
            const href = draftWorkspaceHref(created, "/datasets");
            router.push(page ? `${href}&${modelPageSearch(new URLSearchParams(), page)}` : href);
          }}
        />
      ) : null}
    </div>
  );
}
