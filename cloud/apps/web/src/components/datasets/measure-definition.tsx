import type { MeasureRow } from "@/components/datasets/model-table";

/**
 * A measure's formula, the fixed filters it counts under and any note on how
 * it computes. Every measures table renders this, so measures that differ only
 * by a filter (Collected vs Outstanding) read differently everywhere.
 */
export function MeasureDefinition({
  row,
}: {
  row: Pick<MeasureRow, "definition" | "filters" | "note">;
}) {
  return (
    <>
      <code className="font-mono text-base">{row.definition}</code>
      {row.filters.length ? (
        <span className="block font-mono text-base text-muted-foreground">
          where {row.filters.join(" and ")}
        </span>
      ) : null}
      {row.note ? <span className="block text-base text-text-dim">{row.note}</span> : null}
    </>
  );
}
