"use client";
import { useState } from "react";
import { RiCheckLine as Check, RiShieldCheckLine as Shield } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { TurnChanges } from "@/lib/assistant/threads";
import { PROFILE_ROW, profileChangeLines } from "@/lib/assistant/changes";
import { changeSetOf } from "@/lib/semantic-draft/review/change-set";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import { Contract, ChangeSetFrame, RowLine, EditButton } from "./change-set-parts";
import { MeasureRowEditor } from "./change-set-measure-editor";

/**
 * A proposal waiting for approval: nothing is in the draft yet. Each row can
 * be left out, measures can be edited first, then the chosen rows are applied
 * together (or the whole set rejected).
 */
export function PendingChangeSet({
  changes,
  model,
  deciding,
  onDecide,
}: {
  changes: TurnChanges;
  model: DraftWorkingCopy;
  deciding: boolean;
  onDecide: (decision: {
    action: "apply" | "reject";
    reject?: readonly string[];
    after?: Contract;
  }) => Promise<boolean>;
}) {
  const [after, setAfter] = useState(changes.after);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const rows = changeSetOf(changes.before, after).rows;
  // A glossary change from a fix is one more row, applied with the rest.
  const profileLines = profileChangeLines(changes);
  const profileRow = profileLines.length > 0 && !skipped.has(PROFILE_ROW);
  const chosen = rows.filter((row) => !skipped.has(row.key));
  const total = rows.length + (profileLines.length ? 1 : 0);
  const chosenCount = chosen.length + (profileRow ? 1 : 0);
  const disabled = model.readOnly || model.busy || deciding;
  const edited = after !== changes.after;
  return (
    <ChangeSetFrame
      rows={rows}
      status={
        <span className="inline-flex items-center gap-1 text-draft">
          <Shield aria-hidden className="size-3.5" />
          Waiting for your approval
        </span>
      }
      footer={
        <>
          <Button
            type="button"
            size="sm"
            loading={deciding}
            loadingText="Applying…"
            disabled={disabled || chosenCount === 0}
            onClick={() =>
              void onDecide({
                action: "apply",
                reject: [
                  ...rows.filter((row) => skipped.has(row.key)).map((row) => row.key),
                  ...(profileLines.length && !profileRow ? [PROFILE_ROW] : []),
                ],
                ...(edited ? { after } : {}),
              })
            }
          >
            <Check />
            {chosenCount === total
              ? `Apply ${total === 1 ? "change" : `all ${total}`}`
              : `Apply ${chosenCount} of ${total}`}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => void onDecide({ action: "reject" })}
          >
            Reject
          </Button>
          <span className="ml-auto text-base text-muted-foreground">Not in the draft yet</span>
        </>
      }
    >
      <ul className="max-h-80 overflow-y-auto">
        {profileLines.length ? (
          <li
            data-slot="profile-change"
            className="flex items-start gap-2 border-b border-border/60 px-3 py-2 text-base last:border-b-0"
          >
            <Checkbox
              aria-label="Include the glossary change"
              checked={profileRow}
              disabled={disabled}
              onChange={(event) =>
                setSkipped((current) => {
                  const next = new Set(current);
                  if (event.target.checked) next.delete(PROFILE_ROW);
                  else next.add(PROFILE_ROW);
                  return next;
                })
              }
            />
            <span className={profileRow ? "" : "opacity-50"}>
              {profileLines.map((line) => (
                <span key={line.term} className="block">
                  <span className="text-muted-foreground">
                    Glossary · {line.added ? "new entry" : "changed meaning"}:
                  </span>{" "}
                  <b className="font-medium">{line.term}</b> — {line.meaning}
                </span>
              ))}
            </span>
          </li>
        ) : null}
        {rows.map((row) => (
          <li key={row.key} className="border-b border-border/60 last:border-b-0">
            {editing === row.key ? (
              <MeasureRowEditor
                row={row}
                model={model}
                base={after}
                proposal
                onCommit={async (contract) => setAfter(contract)}
                onDone={() => setEditing(null)}
                blocked={disabled}
              />
            ) : (
              <RowLine
                row={row}
                dimmed={skipped.has(row.key)}
                lead={
                  <Checkbox
                    aria-label={`Include ${row.kind} ${row.title}`}
                    checked={!skipped.has(row.key)}
                    disabled={disabled}
                    onChange={(event) =>
                      setSkipped((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.delete(row.key);
                        else next.add(row.key);
                        return next;
                      })
                    }
                  />
                }
                actions={
                  <EditButton
                    row={row}
                    disabled={disabled || skipped.has(row.key)}
                    onClick={() => setEditing(row.key)}
                  />
                }
              />
            )}
          </li>
        ))}
      </ul>
    </ChangeSetFrame>
  );
}
