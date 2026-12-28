"use client";
import { useState } from "react";
import type { ModelPage } from "@/components/datasets/model-navigation";
import { announceDraftsChanged } from "@/lib/client/drafts-refresh";
import { errorMessage } from "@/lib/client/error-message";
import { RequestError } from "@/lib/client/fetch";
import type { AnyContract } from "@/lib/contracts";
import { saveMeasureChanges } from "@/lib/semantic-draft/client/measure-editor";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { addDataset, removeDataset } from "@/lib/semantic-draft/edits/dataset-lifecycle";
import type { DraftWorkingCopy } from "../use-draft-working-copy";

/**
 * Adding or removing a dataset. Each saves at once (there is nothing half-typed
 * to wait for), but only from a settled editor, so no edit is ever overwritten.
 * Both resolve whether it was saved; `error` says why not.
 */
export function useDatasetLifecycle({
  model,
  settled,
  onSaved,
}: {
  model: DraftWorkingCopy;
  /** Nothing is being edited, saved or checked. */
  settled: boolean;
  /** The saved draft, and the page to open now. */
  onSaved: (state: DraftState, page: ModelPage) => void;
}) {
  const state = model.state!;
  const [error, setError] = useState<string | null>(null);

  const change = async (
    /** The changed model, or why it can't change. */
    next: AnyContract | string,
    pageFor: (contract: AnyContract) => ModelPage,
  ) => {
    if (typeof next === "string") {
      setError(next);
      return false;
    }
    try {
      const saved = await saveMeasureChanges(state, next, state.revision);
      model.setState(saved);
      setError(null);
      onSaved(saved, pageFor(saved.draft));
      announceDraftsChanged();
      return true;
    } catch (failure) {
      if (failure instanceof RequestError && failure.status === 409) void model.reload();
      setError(errorMessage(failure, "Could not save the draft."));
      return false;
    }
  };
  const whenSettled = async (task: () => Promise<boolean>) => {
    if (settled) return task();
    setError("Wait for the draft to finish saving, then try again.");
    return false;
  };

  return {
    error,
    add: (table: string, name: string) =>
      whenSettled(() =>
        change(addDataset(state.draft, state.schema, table, name), () => ({
          view: "dataset",
          dataset: name,
          tab: "measures",
        })),
      ),
    remove: (name: string) =>
      whenSettled(() =>
        change(removeDataset(state.draft, name), (contract) =>
          contract.datasets[0]
            ? { view: "dataset", dataset: contract.datasets[0].name, tab: "measures" }
            : { view: "documents", doc: "business" },
        ),
      ),
  };
}
