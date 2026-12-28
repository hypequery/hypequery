"use client";
import { RiGitCommitLine as DiffIcon } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import type { RowChange, RowChanges } from "@/lib/semantic-draft/review/row-changes";

/**
 * A row's colour against Production: green added, orange edited. The edge
 * marker is a background stripe, not a border, so turning it on moves nothing.
 * The full property diff stays in Review & publish.
 */
export function rowChangeClass(change: RowChange | undefined) {
  if (change === "added")
    return "bg-success-soft [&>td:first-child]:bg-[linear-gradient(to_right,var(--color-success)_2px,transparent_2px)]";
  if (change === "modified")
    return "bg-draft-soft [&>td:first-child]:bg-[linear-gradient(to_right,var(--color-draft)_2px,transparent_2px)]";
  return undefined;
}

/** The "Show changes" toggle, beside a table's Add button. */
export function ShowChangesToggle({
  on,
  onChange,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-pressed={on}
      // Selected: the accent's tint, so on and off read apart at a glance.
      className={
        on ? "bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent" : "text-text-dim"
      }
      onClick={() => onChange(!on)}
      title="Highlight what this draft changes against Production"
    >
      <DiffIcon className="size-3.5" />
      Show changes
    </Button>
  );
}

/** Items the draft removes, struck through in red under the table. */
export function RemovedRows({ changes, kind }: { changes?: RowChanges; kind: string }) {
  if (!changes?.removed.length) return null;
  return (
    <ul
      aria-label={`Removed ${kind}s`}
      className="overflow-hidden rounded-lg border border-destructive/30 text-base"
    >
      {changes.removed.map((name) => (
        <li
          key={name}
          className="border-b border-destructive/15 bg-destructive/5 px-3 py-2 font-mono text-destructive line-through last:border-b-0"
        >
          {name}
        </li>
      ))}
    </ul>
  );
}
