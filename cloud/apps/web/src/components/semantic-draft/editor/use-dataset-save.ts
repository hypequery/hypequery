"use client";
import { useEffect, useSyncExternalStore } from "react";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { announceDraftsChanged } from "@/lib/client/drafts-refresh";
import {
  claimDraftSave,
  readDraftSave,
  retryDraftSave,
  startDraftSave,
  subscribeDraftSaves,
} from "@/lib/semantic-draft/client/draft-save-task";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import { saveMeasureChanges } from "@/lib/semantic-draft/client/measure-editor";
import { rebaseSession, type DatasetEditSession } from "./use-dataset-edit-session";
import { useDraftAutosave } from "./use-draft-autosave";

/**
 * Saves the session's validated contract in the background (surviving
 * navigation), then rebases the session on the saved revision. A conflict
 * reloads the draft; local edits stay buffered.
 */
export function useDatasetSave({
  model,
  session,
  setSession,
  contract,
  ready,
  changeKey,
  onSaved,
}: {
  model: DraftWorkingCopy;
  session: DatasetEditSession;
  setSession: (
    update: DatasetEditSession | ((current: DatasetEditSession) => DatasetEditSession),
  ) => void;
  /** The validated contract, when the edits are valid. */
  contract?: ProtocolDeploymentContractAnyVersion;
  /** Whether the edits can be saved now, apart from a previous failure. */
  ready: boolean;
  changeKey: string;
  onSaved: () => void;
}) {
  const state = model.state!;
  const draftId = state.deploymentDraftId;
  const task = useSyncExternalStore(
    subscribeDraftSaves,
    () => readDraftSave(draftId),
    () => undefined,
  );
  const saving = Boolean(task?.pending);
  // The snapshot this save wrote; the session may have moved on (the member kept typing).
  const saved = task?.expected as DatasetEditSession | undefined;
  const ours = saved?.datasetName === session.datasetName;
  const error = ours ? task?.error?.message : undefined;
  const { reload, setBusy, setState } = model;

  useEffect(() => {
    setBusy(saving);
    return () => setBusy(false);
  }, [saving, setBusy]);
  useEffect(() => {
    if (!task || !ours || !claimDraftSave(task)) return;
    if (task.result) {
      const result = task.result;
      setState(result);
      // Keep whatever was typed while the save ran; only the baseline moves.
      setSession((current) => rebaseSession(current, saved!, result));
      onSaved();
      announceDraftsChanged();
    } else if (task.error?.status === 409) void reload();
  }, [task, ours, saved, setState, setSession, onSaved, reload]);

  const save = async () => {
    if (!ready || saving || !contract) return;
    await startDraftSave(draftId, session, () =>
      saveMeasureChanges(state, contract, session.baseline.revision),
    );
  };
  useDraftAutosave({ ready: ready && !saving && Boolean(contract) && !error, changeKey, save });
  return {
    saving,
    error,
    retry: () => {
      if (task) retryDraftSave(draftId, task);
    },
  };
}
