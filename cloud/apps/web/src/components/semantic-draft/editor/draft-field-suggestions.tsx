"use client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { FieldSuggestion } from "@/lib/semantic-draft/contract/field-suggestions";

/** Suggested measures or dimensions, opened from the dataset's ⋯ menu. */
export function DraftFieldSuggestionsDialog({
  open,
  onOpenChange,
  suggestions,
  kind,
  disabled,
  onAccept,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  suggestions: readonly FieldSuggestion[];
  kind: "measure" | "dimension";
  disabled: boolean;
  onAccept: (suggestion: FieldSuggestion) => void;
}) {
  const items = suggestions.filter((suggestion) => suggestion.kind === kind);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="pr-6 text-lg">Suggested {kind}s</DialogTitle>
          <DialogDescription>
            Based on column types. Review the definition before adding; accepted suggestions save
            after validation.
          </DialogDescription>
        </DialogHeader>
        {items.length ? (
          <ul className="max-h-[60vh] divide-y divide-border overflow-y-auto text-base">
            {items.map((suggestion) => (
              <li
                key={suggestion.id}
                className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="break-words font-medium">{suggestion.edit.label}</p>
                  <p className="break-words font-mono text-xs">
                    {suggestion.edit.name} ·{" "}
                    {suggestion.kind === "measure"
                      ? `${suggestion.edit.type}(${suggestion.column})`
                      : `${suggestion.edit.type} ← ${suggestion.column}`}
                  </p>
                  <p className="text-text-dim">{suggestion.reason}</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-fit shrink-0"
                  disabled={disabled}
                  aria-label={`Add suggested ${kind} ${suggestion.edit.name}`}
                  onClick={() => onAccept(suggestion)}
                >
                  Add {kind}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-base text-text-dim">No more suggestions.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
