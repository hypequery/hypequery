---
'@hypequery/protocol': minor
'@hypequery/datasets': minor
'@hypequery/mcp': patch
---

Review fixes for nested and total measures (RFC 0034):

- **`removeFilters` on total measures.** `measure.total('units', { exclude: ['region'], removeFilters: true })` ignores the caller's filters on the dimensions the total drops: every dimension but `keep`, or `exclude`. A modelled share of all regions then stays a share of all regions when a dashboard filters to one. Filters on kept dimensions and on the time key still apply, as do tenant scope, row policies, enforced constraints and segments. A query that reads such a total under enforced constraints runs uncached, because a filter and an identical constraint no longer select the same rows.
- **A total must group by what it keeps.** A query that selects a `keep` total without grouping by every kept dimension is refused, instead of silently returning a coarser number. `keep: []` stays the grand total.
- **A `timeGrain` coarser than the query's buckets is refused**, for example `timeGrain: 'day'` with `by: 'hour'`.
- **The `other` row.** A nested measure's grain on a dimension bucketed by `other` now groups by the bucketed value, as a query-level `nested` calculation does. Moving a question from one to the other no longer changes the Other row.
- MCP `get_dataset_schema` lists `removeFilters`.

Consumer-breaking: `ProtocolDatasetTotalMeasure` gains an optional `removeFilters: true`. A consumer that evaluates total measures must apply it; one that ignores it returns a filtered total where the model asks for an unfiltered one. Migration: honour `removeFilters` as RFC 0034 describes, or refuse contracts that set it.
