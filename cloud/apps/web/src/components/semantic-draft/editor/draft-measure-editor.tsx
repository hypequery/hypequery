"use client";
import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from "react";
import { DataModelTable } from "@/components/datasets/data-model-table";
import { ModelDiagram, type DiagramRowPreview } from "@/components/datasets/model-diagram";
import {
  resolveModelPage,
  type ModelPage,
  type ModelViewOption,
} from "@/components/datasets/model-navigation";
import { useModelNavigation } from "@/components/datasets/use-model-navigation";
import { diffContracts } from "@/lib/semantic-draft/review/diff";
import { dimensionIssueField } from "@/lib/semantic-draft/edits/dimension-field-errors";
import { filterIssueField } from "@/lib/semantic-draft/edits/filter-field-errors";
import { measureIssueField } from "@/lib/semantic-draft/edits/measure-field-errors";
import { rowChangesOf } from "@/lib/semantic-draft/review/row-changes";
import { AddDatasetDialog } from "./add-dataset-dialog";
import { saveMeasureChanges } from "@/lib/semantic-draft/client/measure-editor";
import { addDataset, removeDataset } from "@/lib/semantic-draft/edits/dataset-lifecycle";
import type { AnyContract } from "@/lib/contracts";
import { DraftEditorAlerts } from "./draft-editor-alerts";
import { sameDraftPage, useUnsavedChangesGuard } from "../use-unsaved-changes-guard";
import { DraftEditorHeader } from "./draft-editor-header";
import { failingGates } from "../checks/failing-checks";
import { hasChangesToReview, NO_CHANGES_TO_REVIEW } from "../review/review-publish-button";
import { DraftModelDocuments } from "../documents/model-documents";
import { datasetFieldContents } from "./dataset-field-contents";
import { ShowChangesToggle } from "./row-changes";
import type { StagingStatus } from "../checks/use-auto-staging";
import { sessionFor, useDatasetEditSession } from "./use-dataset-edit-session";
import { tupleElementColumns } from "@hypequery/onboard-engine/tuple-elements";
import { useDatasetSave } from "./use-dataset-save";
import { useDatasetValidation } from "./use-dataset-validation";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import type { DocumentRequest } from "@/lib/semantic-draft/client/chat-events";

/** A draft has no code page: it is edited here, not deployed from a repository. */
const DRAFT_VIEWS: readonly ModelViewOption[] = [{ view: "diagram" }, { view: "documents" }];
/** Production's tiles don't run a draft's datasets, so the Diagram shows their fields only. */
const DRAFT_ROWS: DiagramRowPreview = {
  unavailable: "Rows preview on Production. In a draft, the Diagram shows each dataset's fields.",
};
const WAIT_TO_SWITCH =
  "Wait for the draft to save, or discard the changes before selecting another dataset.";

/** Local text is never silently replaced by another editor's newer revision. */
export function DraftMeasureEditor({
  model,
  onDirtyChange,
  active = true,
  reviewHref,
  staging,
  viewActions,
  compact = false,
  documentRequest = null,
}: {
  /** Beside the chat (split view): the Diagram first. */
  compact?: boolean;
  active?: boolean;
  viewActions?: ReactNode;
  reviewHref?: string;
  model: DraftWorkingCopy;
  onDirtyChange: (dirty: boolean) => void;
  /** Where staging is, shown once the table's changes are saved. */
  staging?: StagingStatus;
  /** Show a document, e.g. from a link in the chat; each new request shows it again. */
  documentRequest?: DocumentRequest | null;
}) {
  const state = model.state!;
  const { requested, navigate, hrefFor } = useModelNavigation();
  const edit = useDatasetEditSession(
    state,
    requested?.view === "dataset" ? requested.dataset : undefined,
  );
  const { session, setSession, dataset, datasetName, dirty, stale, rowEditing } = edit;
  const { edits, editor, dimensions, dimensionEditor, filters, filterEditor } = edit;
  const [error, setError] = useState<string | null>(null);
  const validation = useDatasetValidation({
    draftId: state.deploymentDraftId,
    key: edit.key,
    enabled: !stale && Boolean(datasetName),
    reload: model.reload,
  });
  const current = validation.current;
  const checking = !current && Boolean(dataset) && !stale;
  const valid = Boolean(current?.ok);
  // Saving is background work: it never locks the fields (that dropped keystrokes mid-typing).
  // Saves still wait for other work on the draft (a chat turn, the checks) to finish.
  const blockedByModel = model.readOnly || model.busy || model.checking || stale;
  const saved = useMemo(() => () => onDirtyChange(false), [onDirtyChange]);
  const save = useDatasetSave({
    model,
    session,
    setSession,
    contract: current?.ok ? current.contract : undefined,
    ready: dirty && !rowEditing && !blockedByModel,
    changeKey: edit.key,
    onSaved: saved,
  });
  // Edits waiting, debouncing or saving: leaving the editor now would lose them.
  useUnsavedChangesGuard(dirty || save.saving, { stays: sameDraftPage });
  const otherWork = model.busy && !save.saving;
  const disabled = model.readOnly || stale || otherWork;

  // Beside the chat, the Diagram shows the model filling in as the assistant builds it.
  const resolved = resolveModelPage({
    requested,
    datasets: state.draft.datasets,
    views: DRAFT_VIEWS,
    fallback: compact
      ? { view: "diagram" }
      : { view: "dataset", dataset: datasetName, tab: "measures" },
  });
  // A dataset's page always shows the dataset being edited; a URL naming another one
  // (a deep link, or Back in the browser) switches the editor to it below.
  const page: ModelPage | null =
    resolved?.view === "dataset" && dataset ? { ...resolved, dataset: datasetName } : resolved;
  const requestedDataset = resolved?.view === "dataset" ? resolved.dataset : null;
  const [showChanges, setShowChanges] = useState(false);
  // Against Production; before the first publish everything in the draft is new.
  const changesDiff = useMemo(
    () =>
      showChanges
        ? diffContracts(state.liveContract ?? { ...state.draft, datasets: [] }, state.draft)
        : null,
    [showChanges, state.liveContract, state.draft],
  );
  const changed = useMemo(
    () => hasChangesToReview({ draft: state.draft, liveContract: state.liveContract }),
    [state.draft, state.liveContract],
  );
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const datasetIndex = state.draft.datasets.findIndex((item) => item.name === datasetName);
  const summaryIssues =
    current?.issues?.filter(
      (issue) =>
        (!editor || !measureIssueField(issue, datasetIndex, editor.index)) &&
        (!dimensionEditor || !dimensionIssueField(issue, datasetIndex, dimensionEditor.index)) &&
        (!filterEditor || !filterIssueField(issue, datasetIndex, filterEditor.index)),
    ) ?? [];
  const reset = (name = datasetName) => {
    setSession(sessionFor(state, name));
    setError(null);
    onDirtyChange(false);
  };
  /** Another dataset's page asks to leave this one's edits: only once they're saved. */
  const canLeave = (name: string) => {
    if (name === datasetName) return true;
    if (model.busy || save.saving) return false;
    if (dirty) {
      setError(WAIT_TO_SWITCH);
      return false;
    }
    return true;
  };
  // The editor follows the page's dataset once it opens (below), as it does for a deep link.
  const go = (target: ModelPage) => {
    if (target.view === "dataset" && !canLeave(target.dataset)) return;
    navigate(target);
  };
  // Adding or removing a dataset saves at once (there is nothing half-typed to wait for),
  // but only from a settled editor, so no edit is ever overwritten.
  const [datasetError, setDatasetError] = useState<string | null>(null);
  const settled = !disabled && !dirty && !rowEditing && !save.saving && !model.checking;
  const changeDatasets = async (
    build: (contract: AnyContract) => AnyContract | string,
    land: (contract: AnyContract) => ModelPage,
  ) => {
    if (!settled) {
      setDatasetError("Wait for the draft to finish saving, then try again.");
      return false;
    }
    const next = build(state.draft);
    if (typeof next === "string") {
      setDatasetError(next);
      return false;
    }
    try {
      const result = await saveMeasureChanges(state, next, state.revision);
      const target = land(result.draft);
      model.setState(result);
      setSession(
        sessionFor(
          result,
          target.view === "dataset" ? target.dataset : (result.draft.datasets[0]?.name ?? ""),
        ),
      );
      setDatasetError(null);
      onDirtyChange(false);
      window.dispatchEvent(new Event("hypequery:drafts-refresh"));
      navigate(target);
      return true;
    } catch (cause) {
      if ((cause as { status?: number }).status === 409) void model.reload();
      setDatasetError(cause instanceof Error ? cause.message : "Could not save the draft.");
      return false;
    }
  };
  const followPage = useEffectEvent((name: string) => {
    // Saving or reloading: follow once it's done.
    if (model.busy || save.saving) return;
    if (canLeave(name)) reset(name);
    // Unsaved edits: stay on their dataset, and say why.
    else if (resolved?.view === "dataset")
      navigate({ ...resolved, dataset: datasetName }, { replace: true });
  });
  const waiting = model.busy || save.saving;
  useEffect(() => {
    if (requestedDataset && requestedDataset !== datasetName && !waiting)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the URL, kept outside React
      followPage(requestedDataset);
  }, [requestedDataset, datasetName, waiting]);
  // A link in the chat shows its document; each new request shows it again.
  const shownRequest = useRef<DocumentRequest | null>(null);
  const showDocument = useEffectEvent((request: DocumentRequest) =>
    navigate({ view: "documents", doc: request.document }),
  );
  useEffect(() => {
    if (!documentRequest || documentRequest === shownRequest.current) return;
    shownRequest.current = documentRequest;
    showDocument(documentRequest);
  }, [documentRequest]);

  const tableColumns =
    state.schema.tables.find((table) => table.name === dataset?.source)?.columns ?? [];
  const columns = tableColumns.filter((column) => column.supported);
  const fields = datasetFieldContents({
    state,
    edit,
    validation: current,
    columns,
    tupleElements: tupleElementColumns(tableColumns),
    datasetIndex,
    disabled,
    checking,
    setError,
    changes: changesDiff && datasetName ? rowChangesOf(changesDiff, datasetName) : null,
    toolbarStart: <ShowChangesToggle on={showChanges} onChange={setShowChanges} />,
    // Remove dataset sits in each tab's ⋯ menu, beside Add.
    ...(page?.view === "dataset" && dataset && !model.readOnly
      ? {
          removal: {
            name: dataset.name,
            disabled: !settled,
            error: datasetError,
            onRemove: () =>
              changeDatasets(
                (contract) => removeDataset(contract, dataset.name),
                (contract) =>
                  contract.datasets[0]
                    ? { view: "dataset", dataset: contract.datasets[0].name, tab: "measures" }
                    : { view: "documents", doc: "business" },
              ),
          },
        }
      : {}),
  });

  return (
    <section
      aria-label="Draft Data Model editor"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {active ? (
        <DraftEditorHeader
          save={{ saving: save.saving, stale, saveError: save.error, rowEditing, dirty }}
          staging={staging}
          failingChecks={failingGates(model)}
          contract={state.draft}
          busy={model.busy}
          canRetry={!disabled && !checking && valid && !rowEditing}
          onDiscard={() => reset()}
          onRetry={save.retry}
          reviewHref={
            state.draft.datasets.length > 0 &&
            changed &&
            !dirty &&
            !rowEditing &&
            !model.busy &&
            !model.checking
              ? reviewHref
              : undefined
          }
          reviewBlocked={
            state.draft.datasets.length > 0 && !changed && !dirty && !rowEditing
              ? NO_CHANGES_TO_REVIEW
              : undefined
          }
          viewActions={viewActions}
        />
      ) : null}
      <DraftEditorAlerts
        stale={stale}
        error={error}
        saveError={save.error}
        validationError={current?.error}
        issues={summaryIssues}
        canRetryValidation={!model.busy && !model.checking}
        onRetryValidation={validation.retry}
      />
      <DataModelTable
        // Beside the chat the pages are a button with a popover, not a sidebar taking the width.
        navigation={compact ? "menu" : "sidebar"}
        datasets={state.draft.datasets}
        draft={{ name: state.name }}
        versionLabel={`Draft ${state.name}`}
        codeManaged={false}
        page={page}
        onNavigate={go}
        hrefFor={hrefFor}
        views={DRAFT_VIEWS}
        viewContent={
          // The draft's working copy, read-only; editing on the Diagram comes later.
          page?.view === "diagram" ? (
            <ModelDiagram
              datasets={state.draft.datasets}
              rows={DRAFT_ROWS}
              layoutKey={state.deploymentDraftId}
              onOpenDataset={(name) => go({ view: "dataset", dataset: name, tab: "measures" })}
            />
          ) : page?.view === "documents" ? (
            <DraftModelDocuments model={model} document={page.doc} />
          ) : undefined
        }
        sidebarFooter={
          <AddDatasetDialog
            schema={state.schema}
            datasetNames={state.draft.datasets.map((item) => item.name)}
            disabled={model.readOnly || stale || model.busy}
            error={datasetError}
            onAdd={(table, name) =>
              changeDatasets(
                (contract) => addDataset(contract, state.schema, table, name),
                () => ({ view: "dataset", dataset: name, tab: "measures" }),
              )
            }
          />
        }
        filterCount={filters.length}
        filterContent={fields.filters}
        dimensionCount={dimensions.length}
        dimensionContent={fields.dimensions}
        measureCount={edits.length}
        measureContent={fields.measures}
      />
    </section>
  );
}
