"use client";

import { RiErrorWarningLine as Warning } from "@remixicon/react";
import { Button } from "../../button";

function Codes({ names }: { names: readonly string[] }) {
  return names.map((name, index) => (
    <span key={name}>
      {index > 0 ? ", " : null}
      <code className="font-mono text-foreground">{name}</code>
    </span>
  ));
}

/**
 * Why a tile being edited can't run: its dataset isn't queryable by members
 * any more, or Published lost fields it uses. Named, so the user replaces them.
 */
export function MissingNotice({
  dataset,
  missing,
  onDropFilters,
}: {
  /** The tile's dataset, when it is unavailable. */
  dataset: string | null;
  missing: readonly string[];
  /** Drops the tile's own filters on missing fields, which the editor can't change. */
  onDropFilters?: () => void;
}) {
  if (!dataset && missing.length === 0) return null;
  return (
    <div role="note" className="flex gap-2 rounded-lg border border-border px-3 py-2 text-base">
      <Warning aria-hidden className="mt-px size-4 shrink-0 text-destructive" />
      {dataset ? (
        <p>
          <code className="font-mono text-foreground">{dataset}</code> isn&apos;t available to
          members on Published. Pick another dataset.
        </p>
      ) : (
        <div className="space-y-1.5">
          <p>
            Published no longer has <Codes names={missing} />. Remove{" "}
            {missing.length === 1 ? "it" : "them"} and pick fields it has.
          </p>
          {onDropFilters ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2"
              onClick={onDropFilters}
            >
              Remove the tile&apos;s filters on fields Published lacks
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
