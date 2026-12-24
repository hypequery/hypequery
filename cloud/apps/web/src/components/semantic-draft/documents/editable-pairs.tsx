"use client";
import { useState, type ReactNode } from "react";
import { RiAddLine as Add, RiCloseLine as Close, RiLoader4Line as Loader } from "@remixicon/react";
import { Button, IconButton } from "@/components/ui/button";
import { EditableText } from "./editable-text";

export type Pair = { readonly name: string; readonly detail: string };

const kept = (rows: readonly Pair[]) =>
  rows
    .map((row) => ({ name: row.name.trim(), detail: row.detail.trim() }))
    .filter((row) => row.name);
const same = (a: readonly Pair[], b: readonly Pair[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Named definitions you edit in place, such as KPIs or glossary terms: a name
 * over its definition, each saved as you type. A row is saved once it has a
 * name; a definition without one waits, and says so.
 */
export function EditablePairs({
  rows,
  onCommit,
  noun,
  namePlaceholder,
  detailPlaceholder,
  readOnly = false,
  emptyText,
  below,
  visible,
  saving = false,
}: {
  rows: readonly Pair[];
  onCommit: (rows: Pair[]) => void;
  /** "KPI" or "term", for labels and the add button. */
  noun: string;
  namePlaceholder: string;
  detailPlaceholder: string;
  readOnly?: boolean;
  /** What a read-only page shows with no rows. */
  emptyText: string;
  /** Notes under a saved row, e.g. where a term lives in the model. */
  below?: (row: Pair) => ReactNode;
  /** Shows only matching rows, e.g. while searching; edits still keep the rest. */
  visible?: (row: Pair) => boolean;
  /** A save is running: add and remove wait for it, and say so where they were clicked. */
  saving?: boolean;
}) {
  const [draft, setDraft] = useState<Pair[]>([...rows]);
  const [seen, setSeen] = useState(rows);
  // The row a remove is waiting on, faded until the save it started has landed.
  const [removing, setRemoving] = useState<number | null>(null);
  const [wasSaving, setWasSaving] = useState(saving);
  // A save ended without changing the rows (it failed): the row stays, no longer faded.
  if (wasSaving !== saving) {
    setWasSaving(saving);
    if (!saving) setRemoving(null);
  }
  // A save from elsewhere shows, keeping rows still being written here.
  if (rows !== seen) {
    setSeen(rows);
    setRemoving(null);
    if (!same(kept(draft), kept(rows)))
      setDraft([...rows, ...draft.filter((row) => !row.name.trim())]);
  }
  const update = (next: Pair[]) => {
    setDraft(next);
    if (!same(kept(next), kept(rows))) onCommit(kept(next));
  };
  if (readOnly && !rows.length) return <p className="text-text-dim">{emptyText}</p>;
  return (
    <div className="space-y-2">
      {draft.map((row, index) =>
        visible && row.name.trim() && !visible(row) ? null : (
          <div
            key={index}
            aria-busy={removing === index || undefined}
            className={`group relative pr-8 transition-opacity ${removing === index ? "pointer-events-none opacity-50" : ""}`}
          >
            <EditableText
              singleLine
              readOnly={readOnly}
              label={`${noun} ${index + 1} name`}
              placeholder={namePlaceholder}
              value={row.name}
              className="font-medium"
              onCommit={(name) =>
                update(draft.map((item, i) => (i === index ? { ...item, name } : item)))
              }
            />
            <EditableText
              readOnly={readOnly}
              label={`${noun} ${index + 1} definition`}
              placeholder={detailPlaceholder}
              value={row.detail}
              className="text-muted-foreground"
              onCommit={(detail) =>
                update(draft.map((item, i) => (i === index ? { ...item, detail } : item)))
              }
            />
            {!readOnly && !row.name.trim() && row.detail.trim() ? (
              <p className="text-base text-warning">Give it a name to save it.</p>
            ) : null}
            {row.name.trim() ? below?.(row) : null}
            {readOnly ? null : (
              <IconButton
                type="button"
                variant="ghost"
                aria-label={`Remove ${noun} ${index + 1}`}
                tooltip={saving ? "Saving…" : `Remove ${noun}`}
                disabled={saving}
                className={`absolute right-0 top-0 size-7 ${removing === index ? "opacity-100" : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"}`}
                onClick={() => {
                  const rest = draft.filter((_, i) => i !== index);
                  // A blank row was never saved: it goes at once.
                  if (!row.name.trim()) return setDraft(rest);
                  // A saved row stays, faded, until the save that drops it lands.
                  setRemoving(index);
                  onCommit(kept(rest));
                }}
              >
                {removing === index ? (
                  <Loader aria-label="Removing" className="size-4 animate-spin" />
                ) : (
                  <Close aria-hidden className="size-4" />
                )}
              </IconButton>
            )}
          </div>
        ),
      )}
      {readOnly ? null : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="-mx-1.5 h-7 px-1.5 text-base text-text-dim"
          disabled={saving}
          onClick={() => setDraft([...draft, { name: "", detail: "" }])}
        >
          {saving ? (
            <Loader aria-hidden className="size-4 animate-spin" />
          ) : (
            <Add aria-hidden className="size-4" />
          )}
          {saving ? "Saving…" : `Add ${noun}`}
        </Button>
      )}
    </div>
  );
}
