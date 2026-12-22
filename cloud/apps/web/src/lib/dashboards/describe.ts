import type { AnalysisDocument, AnalysisTile } from "@/lib/analyses/document";
import { conditionsOf } from "./tile-query";

/** One line of a change summary: added, changed or removed. */
export type ChangeLine = { readonly kind: "+" | "~" | "-"; readonly text: string };

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What a tile shows, apart from its title and size. */
function contentOf(tile: AnalysisTile) {
  const content: AnalysisTile = { ...tile, title: "" };
  delete content.layout;
  return content;
}

/**
 * A filter's name as the data model labels it (`filterLabels`), else as the
 * dashboard's charts do, e.g. `unit_id` as "Unit ID".
 */
function labelsOf(document: AnalysisDocument, filterLabels: ReadonlyMap<string, string>) {
  const labels = new Map(filterLabels);
  for (const tile of document.tiles)
    for (const [field, label] of Object.entries(tile.chart?.labels ?? {}))
      if (!labels.has(field)) labels.set(field, label);
  return (names: readonly string[]) => names.map((name) => labels.get(name) ?? name).join(", ");
}

/**
 * What changed between two versions of a dashboard, in a few short lines for
 * the chat's change card: tiles added, changed or removed, the title, the
 * shared filters and the date range. Moves alone read as "Reordered tiles",
 * and a new size alone as "Resized tile".
 */
export function describeDashboardChange(
  before: AnalysisDocument | null,
  after: AnalysisDocument,
  filterLabels: ReadonlyMap<string, string> = new Map(),
): ChangeLine[] {
  const lines: ChangeLine[] = [];
  const named = labelsOf(after, filterLabels);
  const old = new Map((before?.tiles ?? []).map((tile) => [tile.id, tile]));
  const kept = new Set<string>();
  for (const tile of after.tiles) {
    const previous = old.get(tile.id);
    if (!previous) {
      lines.push({ kind: "+", text: `Tile: ${tile.title}` });
      continue;
    }
    kept.add(tile.id);
    if (!sameJson(contentOf(previous), contentOf(tile))) {
      lines.push({ kind: "~", text: `Tile: ${tile.title}` });
      continue;
    }
    if (!sameJson(previous.layout ?? {}, tile.layout ?? {}))
      lines.push({ kind: "~", text: `Resized tile: ${tile.title}` });
    if (previous.title !== tile.title)
      lines.push({ kind: "~", text: `Renamed tile "${previous.title}" to "${tile.title}"` });
  }
  for (const tile of before?.tiles ?? [])
    if (!kept.has(tile.id)) lines.push({ kind: "-", text: `Tile: ${tile.title}` });
  if (!before) {
    if (after.dateRange)
      lines.push({
        kind: "+",
        text:
          "preset" in after.dateRange
            ? `Date range: ${after.dateRange.preset.replaceAll("-", " ")}`
            : `Date range: ${after.dateRange.from} to ${after.dateRange.to}`,
      });
    if (after.pinnedFilters?.length)
      lines.push({ kind: "+", text: `Filters on the bar: ${named(after.pinnedFilters)}` });
  }
  if (before) {
    const order = (document: AnalysisDocument) =>
      document.tiles.map((tile) => tile.id).filter((id) => old.has(id) && kept.has(id));
    if (!sameJson(order(before), order(after))) lines.push({ kind: "~", text: "Reordered tiles" });
    if (before.title !== after.title)
      lines.push({ kind: "~", text: `Renamed to "${after.title}"` });
    if (!sameJson(before.filters, after.filters))
      lines.push({
        kind: "~",
        text: after.filters.length
          ? `Filters: ${after.filters
              .map((filter) =>
                conditionsOf(filter)
                  .map((item) => named([item.filter]))
                  .join(" or "),
              )
              .join(", ")}`
          : "Removed the filters",
      });
    if (!sameJson(before.pinnedFilters ?? [], after.pinnedFilters ?? []))
      lines.push({
        kind: "~",
        text: after.pinnedFilters?.length
          ? `Filters on the bar: ${named(after.pinnedFilters)}`
          : "Removed the filters on the bar",
      });
    if (!sameJson(before.dateRange ?? null, after.dateRange ?? null))
      lines.push({
        kind: "~",
        text: !after.dateRange
          ? "Cleared the date range"
          : "preset" in after.dateRange
            ? `Date range: ${after.dateRange.preset.replaceAll("-", " ")}`
            : `Date range: ${after.dateRange.from} to ${after.dateRange.to}`,
      });
    if (!sameJson(before.display ?? null, after.display ?? null))
      lines.push({ kind: "~", text: "Chart defaults" });
  }
  return lines.slice(0, 12);
}
