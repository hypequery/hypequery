"use client";
import { createContext, useContext, useState } from "react";
import { RiCheckLine } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { cn } from "@/lib/utils";
import type { DraftMergeChoice, DraftMergeConflict } from "@/lib/semantic-draft/review/merge";
import {
  conflictChange,
  conflictComparisonRows,
  conflictLocation,
  conflictRowChange,
} from "@/lib/semantic-draft/review/conflict-comparison";

const tones = {
  added: "bg-success/10 text-emerald-800 dark:text-emerald-300",
  modified: "bg-amber-500/10 text-amber-800 dark:text-amber-300",
  removed: "bg-destructive/10 text-destructive",
  unchanged: "text-muted-foreground",
};
const names = { added: "Added", modified: "Edited", removed: "Removed", unchanged: "Unchanged" };

type ConflictRow = ReturnType<typeof conflictComparisonRows>[number];

/** The choice heading one side of a conflict: which side, how it changed, and its radio. */
function ChoiceLabel({
  side,
  change,
  name,
  chosen,
  disabled,
  onChoose,
}: {
  side: DraftMergeChoice;
  change: keyof typeof tones;
  name: string;
  chosen: boolean;
  disabled: boolean;
  onChoose: () => void;
}) {
  const action =
    side === "draft"
      ? change === "removed"
        ? "Remove from draft"
        : "Keep draft"
      : change === "removed"
        ? "Accept removal from Production"
        : "Use Production";
  return (
    <label
      data-selected={chosen || undefined}
      className={cn(
        "flex min-h-16 cursor-pointer flex-col gap-2 rounded-md border border-border p-2.5 text-foreground transition-colors",
        chosen
          ? "border-primary bg-primary/5 ring-1 ring-primary"
          : "hover:border-foreground/30 hover:bg-accent/5",
        disabled && "cursor-default opacity-60 hover:border-border hover:bg-transparent",
      )}
    >
      <span className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{side === "draft" ? "Your draft" : "Production"}</span>
        <span className={`rounded px-1.5 py-0.5 text-xs ${tones[change]}`}>{names[change]}</span>
      </span>
      <span className="flex items-center gap-2 text-base">
        <Input
          type="radio"
          aria-label={action}
          name={name}
          className="size-4 shrink-0 cursor-pointer p-0 accent-primary disabled:cursor-default"
          checked={chosen}
          disabled={disabled}
          onChange={onChoose}
        />
        <span
          className={cn(
            "min-w-0 break-words",
            chosen ? "font-semibold text-foreground" : "font-medium",
          )}
        >
          {action === "Accept removal from Production" ? "Accept removal" : action}
        </span>
      </span>
    </label>
  );
}

export function DraftUpdateConflict({
  conflict,
  choice,
  disabled,
  onChoice,
}: {
  conflict: DraftMergeConflict;
  choice?: DraftMergeChoice;
  disabled: boolean;
  onChoice: (choice: DraftMergeChoice) => void;
}) {
  const location = conflictLocation(conflict);
  const rows = conflictComparisonRows(conflict);
  return (
    <article
      aria-label={`Conflict in ${location.title}${location.property ? `: ${location.property}` : ""}`}
      className="min-w-0 space-y-3"
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="break-all text-lg font-semibold">{location.title}</h2>
        <span className="text-base text-muted-foreground">
          {location.kind}
          {location.property ? ` · ${location.property}` : ""}
        </span>
        {choice ? (
          <span className="ml-auto inline-flex items-center gap-1 text-base text-emerald-700 dark:text-emerald-300">
            <RiCheckLine aria-hidden className="size-3.5" />
            Resolved
          </span>
        ) : null}
      </header>
      <ConflictChoice.Provider value={{ conflict, choice, disabled, onChoice }}>
        <DataTable
          columns={conflictColumns}
          data={rows}
          pageSize="all"
          ariaLabel={`Compare choices for ${location.title}`}
          emptyMessage="No properties."
          className="[&_table]:table-fixed"
        />
      </ConflictChoice.Provider>
    </article>
  );
}

/** The conflict a comparison table shows, for its stable columns to read. */
const ConflictChoice = createContext<{
  conflict: DraftMergeConflict;
  choice?: DraftMergeChoice | undefined;
  disabled: boolean;
  onChoice: (choice: DraftMergeChoice) => void;
} | null>(null);

function SideHeader({ side }: { side: DraftMergeChoice }) {
  const { conflict, choice, disabled, onChoice } = useContext(ConflictChoice)!;
  return (
    <ChoiceLabel
      side={side}
      change={conflictChange(conflict.base, conflict[side])}
      name={conflict.id}
      chosen={choice === side}
      disabled={disabled}
      onChoose={() => onChoice(side)}
    />
  );
}

function SideValue({ row, side }: { row: ConflictRow; side: DraftMergeChoice }) {
  const { conflict } = useContext(ConflictChoice)!;
  return row[side]?.text ?? (conflict[side].present && row.base ? "Removed" : "—");
}

// Module-level, so a choice re-renders the radios rather than remounting them.
const conflictColumns: ColumnDef<ConflictRow>[] = [
  {
    id: "property",
    header: "Property",
    cell: ({ row }) => row.original.label,
    meta: {
      rowHeader: true,
      className: "break-words align-top",
      headerClassName: "w-[26%] align-bottom",
    },
  },
  ...(["draft", "published"] as const).map((side): ColumnDef<ConflictRow> => ({
    id: side,
    header: () => <SideHeader side={side} />,
    cell: ({ row }) => <SideValue row={row.original} side={side} />,
    meta: {
      className: "whitespace-pre-wrap break-words align-top",
      headerClassName: "h-auto w-[37%] whitespace-normal p-1.5 align-top font-normal",
      cellClassName: (row) => {
        const change = conflictRowChange(row, side);
        return change !== "unchanged" ? tones[change] : undefined;
      },
    },
  })),
];

export function DraftConflictComparison({
  conflicts,
  choices,
  disabled,
  onChoice,
}: {
  conflicts: readonly DraftMergeConflict[];
  choices: Readonly<Record<string, DraftMergeChoice>>;
  disabled: boolean;
  onChoice: (id: string, choice: DraftMergeChoice) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = conflicts.find((conflict) => conflict.id === selectedId) ?? conflicts[0];
  const remaining = conflicts.filter((conflict) => !choices[conflict.id]).length;
  if (!selected) return null;
  return (
    <div className="space-y-3">
      <p
        role="status"
        className={`text-base ${remaining ? "text-muted-foreground" : "text-emerald-700 dark:text-emerald-300"}`}
      >
        {remaining
          ? `${remaining} conflict${remaining === 1 ? "" : "s"} to resolve`
          : "All conflicts resolved"}
      </p>
      <div
        className={
          conflicts.length > 1 ? "grid min-w-0 gap-4 lg:grid-cols-[220px_minmax(0,1fr)]" : "min-w-0"
        }
      >
        {conflicts.length > 1 ? (
          <nav aria-label="Conflicts" className="space-y-1">
            {conflicts.map((conflict) => {
              const location = conflictLocation(conflict);
              return (
                <Button
                  key={conflict.id}
                  variant="ghost"
                  size="sm"
                  aria-pressed={selected.id === conflict.id}
                  onClick={() => setSelectedId(conflict.id)}
                  className={`h-auto w-full justify-start gap-2 whitespace-normal px-2 py-2 text-left ${selected.id === conflict.id ? "bg-accent-soft" : ""}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block break-all text-base">{location.title}</span>
                    <span className="block text-xs font-normal text-muted-foreground">
                      {location.property || location.kind}
                    </span>
                  </span>
                  {choices[conflict.id] ? (
                    <RiCheckLine aria-label="Resolved" className="size-3.5 text-emerald-700" />
                  ) : (
                    <span className="size-1.5 shrink-0 rounded-full bg-amber-500" />
                  )}
                </Button>
              );
            })}
          </nav>
        ) : null}
        <DraftUpdateConflict
          conflict={selected}
          choice={choices[selected.id]}
          disabled={disabled}
          onChoice={(choice) => onChoice(selected.id, choice)}
        />
      </div>
    </div>
  );
}
