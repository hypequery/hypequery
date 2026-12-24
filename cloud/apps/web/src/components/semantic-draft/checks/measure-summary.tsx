import type { Draft } from "@/lib/semantic-draft/draft-state";
import { measureRows, type MeasureRow } from "@/components/datasets/model-table";

/** A measure's row as the Data Model shows it. */
export function measureRowOf(draft: Draft, dataset: string, measure: string) {
  const found = draft.datasets.find((item) => item.name === dataset);
  return found ? measureRows(found).find((row) => row.name === measure) : undefined;
}

const OF = /^(Sum|Count|Count distinct|Average|Min|Max)$/;

/**
 * What a measure computes, in one line: "Sum of `mrr` where status in (…)".
 * Setup's cards and review steps all describe a measure this way.
 */
export function MeasureComputes({
  row,
}: {
  row: Pick<MeasureRow, "type" | "definition" | "filters" | "note">;
}) {
  return (
    <p className="text-base text-muted-foreground">
      {row.type}
      {OF.test(row.type) ? " of " : ": "}
      <code className="font-mono text-foreground">{row.definition}</code>
      {row.filters.length ? (
        <>
          {" where "}
          <code className="font-mono">{row.filters.join(" and ")}</code>
        </>
      ) : null}
      {row.note ? <span className="block">{row.note}</span> : null}
    </p>
  );
}
