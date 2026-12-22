import type { AgentSafeCatalog } from "@hypequery/datasets";
import type { AnswerQuery } from "@/lib/analyses/run-query";
import type { TileFilter } from "@/lib/analyses/document";

/**
 * The host page's filters for one message (decision 0015 §4): the account or
 * date range the end user is looking at. They only narrow, and only through
 * filters the end user's catalog declares; a filter on anything else is
 * refused, so a page can't reach a hidden field through them. They are not a
 * security boundary (the end user controls the page); the token's
 * constraints are.
 */
/** Narrows a query to the page's filters its dataset declares. */
export type PageNarrow = (dataset: string, query: AnswerQuery) => AnswerQuery;

export function pageFilterContext(
  filters: readonly TileFilter[],
  catalog: AgentSafeCatalog,
):
  | { readonly ok: true; readonly note: string; readonly narrow: PageNarrow }
  | { readonly ok: false; readonly unknown: readonly string[] } {
  const declared = new Map(
    catalog.datasets.map((dataset) => [
      dataset.name,
      new Map(dataset.filters.map((filter) => [filter.name, filter.operators])),
    ]),
  );
  const usable = (filter: TileFilter) =>
    [...declared.values()].some((filters) =>
      filters.get(filter.left.name)?.includes(filter.operator),
    );
  const unknown = filters.filter((filter) => !usable(filter)).map((filter) => filter.left.name);
  if (unknown.length) return { ok: false, unknown: [...new Set(unknown)] };
  return {
    ok: true,
    note: JSON.stringify(
      filters.map((filter) => ({
        filter: filter.left.name,
        operator: filter.operator,
        // Null checks (RFC 0023) have no right side.
        ...("right" in filter ? { value: filter.right.value } : {}),
      })),
    ),
    narrow: (dataset, query) => {
      const own = declared.get(dataset);
      const extra = filters.filter((filter) =>
        own?.get(filter.left.name)?.includes(filter.operator),
      );
      if (!extra.length) return query;
      const present = new Set((query.filters ?? []).map((filter) => JSON.stringify(filter)));
      const added = extra.filter((filter) => !present.has(JSON.stringify(filter)));
      return added.length
        ? ({ ...query, filters: [...(query.filters ?? []), ...added] } as AnswerQuery)
        : query;
    },
  };
}
