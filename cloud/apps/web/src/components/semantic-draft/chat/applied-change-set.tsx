"use client";
import Link from "next/link";
import { useState } from "react";
import {
  RiCheckLine as Check,
  RiCloseLine as Close,
  RiErrorWarningLine as Warning,
} from "@remixicon/react";
import { Button, IconButton } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { changeSetOf, revertChange, type ChangeRow } from "@/lib/semantic-draft/review/change-set";
import { errorMessage } from "@/lib/client/error-message";
import { RequestError } from "@/lib/client/fetch";
import { cn } from "@/lib/utils";
import { saveMeasureChanges } from "@/lib/semantic-draft/client/measure-editor";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import {
  ChangeSetFrame,
  compileErrorMessages,
  EditButton,
  mergeSaved,
  RowLine,
  type Contract,
} from "./change-set-parts";
import { MeasureRowEditor } from "./change-set-measure-editor";

/**
 * Changes that are in the draft, measured from where the turn started. Rows
 * follow the current draft: an undone change disappears, and an item edited
 * since (here or in the Data Model) shows its current definition.
 */
export function AppliedChangeSet({
  before,
  after,
  undoTo,
  rejected = [],
  failed,
  auto,
  model,
}: {
  before: Contract;
  after: Contract;
  /** What undo restores; `before` when the set went straight into the draft. */
  undoTo?: Contract;
  rejected?: readonly string[];
  failed?: boolean;
  auto?: boolean;
  model: DraftWorkingCopy;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Rows renamed from the card keep their place under the new name. */
  const [renamed, setRenamed] = useState<readonly string[]>([]);
  const [showErrors, setShowErrors] = useState(false);
  const state = model.state;
  if (!state) return null;
  const left = new Set(rejected);
  const keys = new Set([
    ...changeSetOf(before, after)
      .rows.map((row) => row.key)
      .filter((key) => !left.has(key)),
    ...renamed,
  ]);
  if (keys.size === 0) return null;
  const rows = changeSetOf(before, state.draft).rows.filter((row) => keys.has(row.key));
  const errorMessages = compileErrorMessages(model);
  const errors = errorMessages.length;
  const disabled = model.readOnly || model.busy || working !== null;

  const save = async (next: Contract, key: string) => {
    setWorking(key);
    setError(null);
    try {
      mergeSaved(model, await saveMeasureChanges(state, next, state.revision));
    } finally {
      setWorking(null);
    }
  };
  const undo = async (row: ChangeRow) => {
    const next = revertChange(state.draft, undoTo ?? before, row);
    if (typeof next === "string") return setError(next);
    try {
      await save(next, row.key);
    } catch (failure) {
      setError(errorMessage(failure, "Could not undo that change."));
      if (failure instanceof RequestError && failure.status === 409) void model.reload();
    }
  };

  return (
    <ChangeSetFrame
      rows={rows}
      status={
        <span
          className={cn(
            "inline-flex items-center gap-1",
            errors ? "text-destructive" : "text-success",
          )}
        >
          {errors ? (
            <Warning aria-hidden className="size-3.5" />
          ) : (
            <Check aria-hidden className="size-3.5" />
          )}
          {errors ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              aria-expanded={showErrors}
              className="h-auto p-0 text-base text-destructive"
              onClick={() => setShowErrors((open) => !open)}
            >
              {errors} error{errors === 1 ? "" : "s"}
            </Button>
          ) : (
            "Compiles · 0 errors"
          )}
        </span>
      }
      footer={
        <>
          <Button asChild variant="ghost" size="sm">
            <Link href={`/datasets?draft=${encodeURIComponent(state.deploymentDraftId)}`}>
              Open in Data Model
            </Link>
          </Button>
          <span className="ml-auto text-base text-muted-foreground">
            {auto ? "Auto-applied" : "Applied"}
            {left.size ? ` · ${left.size} left out` : ""} · saved to the draft
          </span>
        </>
      }
    >
      {showErrors && errors ? (
        <ul
          aria-label="Errors"
          className="max-h-48 space-y-1 overflow-y-auto border-b border-border px-3.5 py-2 text-base text-destructive"
        >
          {errorMessages.map((message, index) => (
            <li key={index}>{message}</li>
          ))}
        </ul>
      ) : null}
      {failed ? (
        <p className="border-b border-border px-3.5 py-2 text-base text-muted-foreground">
          The reply stopped early, but these changes were already made.
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p className="px-3.5 py-3 text-base text-muted-foreground">
          Every change in this set was undone.
        </p>
      ) : (
        <ul className="max-h-80 overflow-y-auto">
          {rows.map((row) => (
            <li key={row.key} className="border-b border-border/60 last:border-b-0">
              {editing === row.key ? (
                <MeasureRowEditor
                  row={row}
                  model={model}
                  base={state.draft}
                  proposal={false}
                  onCommit={(contract) => save(contract, row.key)}
                  onDone={(savedName) => {
                    setEditing(null);
                    if (savedName && savedName !== row.name)
                      setRenamed((current) => [
                        ...current,
                        `${row.dataset}\nmeasure\n${savedName}`,
                      ]);
                  }}
                  blocked={model.busy || (working !== null && working !== row.key)}
                />
              ) : (
                <RowLine
                  row={row}
                  actions={
                    <>
                      <EditButton
                        row={row}
                        disabled={disabled}
                        onClick={() => setEditing(row.key)}
                      />
                      <IconButton
                        type="button"
                        variant="ghost"
                        className="size-[30px] text-muted-foreground"
                        tooltip={`Undo this change to ${row.title}`}
                        loading={working === row.key}
                        disabled={disabled}
                        onClick={() => void undo(row)}
                      >
                        <Close className="size-[13px]" />
                      </IconButton>
                    </>
                  }
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {error ? <ErrorNotice message={error} className="px-3.5 pb-2" /> : null}
    </ChangeSetFrame>
  );
}
