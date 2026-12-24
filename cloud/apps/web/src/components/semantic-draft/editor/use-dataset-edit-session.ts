"use client";
import { useEffect, useEffectEvent } from "react";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import {
  datasetEditsOf,
  sameEdits,
  withEditor,
  type DatasetEdits,
} from "@/lib/semantic-draft/edits/dataset-edits";
import type { FilterRowEditor } from "./filter-editing-table";
import type { DimensionRowEditor } from "./dimension-editing-table";
import type { MeasureRowEditor } from "./measure-editing-table";
import { useRetainedDraftEdits } from "./use-retained-draft-edits";

/** The selected dataset's buffered edits, their baseline, and any open row editor. */
export type DatasetEditSession = DatasetEdits & {
  datasetName: string;
  baseline: DatasetEdits & { revision: number };
  editor: MeasureRowEditor | null;
  dimensionEditor: DimensionRowEditor | null;
  filterEditor: FilterRowEditor | null;
};

/** A fresh session for one dataset at a draft revision, with nothing open. */
export function sessionFor(state: DraftState, name: string, revision = state.revision) {
  const edits = datasetEditsOf(state.draft.datasets.find((item) => item.name === name));
  return {
    datasetName: name,
    baseline: { revision, ...edits },
    ...edits,
    editor: null,
    dimensionEditor: null,
    filterEditor: null,
  } satisfies DatasetEditSession;
}

/** What a session's save would write, plus the rows being edited: the identity of "the same edits". */
const contentsOf = (session: DatasetEditSession) => [
  session.datasetName,
  session.edits,
  session.access,
  session.dimensions ?? [],
  session.filters ?? [],
  session.editor,
  session.dimensionEditor ?? null,
  session.filterEditor ?? null,
];

/**
 * The session once `saved` (a snapshot taken when the save started) is stored as `state`.
 * If nothing changed since, it is clean. If the member kept typing while the save ran,
 * their newer edits stay exactly as typed and only the baseline moves to the saved revision,
 * so autosave sends the rest next. Nothing typed is ever replaced by the saved copy.
 */
export function rebaseSession(
  current: DatasetEditSession,
  saved: DatasetEditSession,
  state: DraftState,
): DatasetEditSession {
  const fresh = sessionFor(state, current.datasetName);
  if (sameEdits(contentsOf(current), contentsOf(saved))) return fresh;
  return { ...current, baseline: fresh.baseline };
}

const openRowChanged = (session: DatasetEditSession) =>
  (session.editor && !sameEdits(session.editor.value, session.edits[session.editor.index])) ||
  (session.dimensionEditor &&
    !sameEdits(
      session.dimensionEditor.value,
      session.dimensions?.[session.dimensionEditor.index],
    )) ||
  (session.filterEditor &&
    !sameEdits(session.filterEditor.value, session.filters?.[session.filterEditor.index]));

/**
 * The draft editor's buffered edits, retained across reloads until saved, and
 * what they would make the dataset: each list with its open row applied.
 */
export function useDatasetEditSession(
  state: DraftState,
  /** The dataset to open on, e.g. the one the URL names; otherwise the first. */
  initialDataset?: string,
) {
  const [session, setSession] = useRetainedDraftEdits<DatasetEditSession>(
    state.deploymentDraftId,
    () =>
      sessionFor(
        state,
        state.draft.datasets.some((item) => item.name === initialDataset)
          ? initialDataset!
          : (state.draft.datasets[0]?.name ?? ""),
      ),
    (value) =>
      Boolean(openRowChanged(value)) ||
      !sameEdits(
        [value.edits, value.access, value.dimensions ?? [], value.filters ?? []],
        [
          value.baseline.edits,
          value.baseline.access,
          value.baseline.dimensions ?? [],
          value.baseline.filters ?? [],
        ],
      ),
  );
  const { datasetName, baseline, edits, editor, access } = session;
  const dataset = state.draft.datasets.find((item) => item.name === datasetName);
  // Older retained sessions do not yet carry dimension or filter buffers.
  const fallback = datasetEditsOf(dataset);
  const dimensions = session.dimensions ?? fallback.dimensions;
  const filters = session.filters ?? fallback.filters;
  const baselineDimensions = baseline.dimensions ?? fallback.dimensions;
  const baselineFilters = baseline.filters ?? fallback.filters;
  const dimensionEditor = session.dimensionEditor ?? null;
  const filterEditor = session.filterEditor ?? null;
  const candidate = withEditor(edits, editor);
  const dimensionCandidate = withEditor(dimensions, dimensionEditor);
  const filterCandidate = withEditor(filters, filterEditor);
  const dirty =
    !sameEdits(access, baseline.access) ||
    !sameEdits(dimensionCandidate, baselineDimensions) ||
    !sameEdits(filterCandidate, baselineFilters) ||
    !sameEdits(candidate, baseline.edits);
  const rowEditing = Boolean(editor || dimensionEditor || filterEditor);
  // The assistant (or another tab) changed the draft. With nothing of the member's own
  // waiting, the table just follows it; only unsaved edits make it a conflict to resolve.
  const behind = state.revision !== baseline.revision;
  const follows = behind && !dirty && !rowEditing;
  const followDraft = useEffectEvent(() =>
    setSession(sessionFor(state, dataset ? datasetName : (state.draft.datasets[0]?.name ?? ""))),
  );
  useEffect(() => {
    if (follows) followDraft();
  }, [follows, state.revision]);
  return {
    session,
    setSession,
    dataset,
    datasetName,
    baseline,
    edits,
    editor,
    access,
    dimensions,
    dimensionEditor,
    baselineDimensions,
    filters,
    filterEditor,
    baselineFilters,
    candidate,
    dimensionCandidate,
    filterCandidate,
    dirty,
    rowEditing,
    /** Unsaved edits here against a draft that changed since: reloading discards them. */
    stale: behind && !follows,
    /** The request body that validates and saves exactly these edits. */
    key: JSON.stringify({
      dataset: datasetName,
      expectedRevision: baseline.revision,
      measures: candidate,
      dimensions: dimensionCandidate,
      filters: filterCandidate,
      ...(access ? { access } : {}),
    }),
  };
}
