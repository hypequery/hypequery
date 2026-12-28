"use client";
import { useState } from "react";
import { ActionMenuItem, ActionMenuSeparator, MoreActionsMenu } from "@/components/ui/action-menu";
import type { FieldSuggestion } from "@/lib/semantic-draft/contract/field-suggestions";
import { DraftFieldSuggestionsDialog } from "./draft-field-suggestions";
import { RemoveDatasetDialog } from "./remove-dataset-dialog";

export type DatasetRemoval = {
  readonly name: string;
  readonly disabled: boolean;
  readonly error?: string | null;
  /** Resolves true once the dataset is removed from the draft. */
  readonly onRemove: () => Promise<boolean>;
};

/**
 * The dataset's ⋯ menu, right of the tab's Add button: suggested measures or
 * dimensions (in a modal) and Remove dataset. Nothing when it has no items.
 */
export function DatasetMoreMenu({
  kind,
  suggestions = [],
  suggestionsDisabled = false,
  onAccept,
  removal,
}: {
  /** Which suggestions this tab offers; none on Filters. */
  kind?: "measure" | "dimension";
  suggestions?: readonly FieldSuggestion[];
  suggestionsDisabled?: boolean;
  onAccept?: (suggestion: FieldSuggestion) => void;
  removal?: DatasetRemoval;
}) {
  const [dialog, setDialog] = useState<"suggestions" | "remove" | null>(null);
  const offered = kind ? suggestions.filter((suggestion) => suggestion.kind === kind) : [];
  if (!offered.length && !removal) return null;
  return (
    <>
      <MoreActionsMenu label="Dataset actions" tooltip="More" width="w-56">
        {kind && offered.length ? (
          <ActionMenuItem onSelect={() => setDialog("suggestions")}>
            Suggested {kind}s ({offered.length})
          </ActionMenuItem>
        ) : null}
        {kind && offered.length && removal ? <ActionMenuSeparator /> : null}
        {removal ? (
          <ActionMenuItem
            destructive
            disabled={removal.disabled}
            onSelect={() => setDialog("remove")}
          >
            Remove dataset
          </ActionMenuItem>
        ) : null}
      </MoreActionsMenu>
      {kind && onAccept ? (
        <DraftFieldSuggestionsDialog
          open={dialog === "suggestions"}
          onOpenChange={(open) => setDialog(open ? "suggestions" : null)}
          suggestions={suggestions}
          kind={kind}
          disabled={suggestionsDisabled}
          onAccept={onAccept}
        />
      ) : null}
      {removal ? (
        <RemoveDatasetDialog
          open={dialog === "remove"}
          onOpenChange={(open) => setDialog(open ? "remove" : null)}
          name={removal.name}
          error={removal.error}
          onRemove={removal.onRemove}
        />
      ) : null}
    </>
  );
}
