# Charts

How answers and dashboard tiles are drawn, and how filters reach them.
[Decision 0015](./decisions.md#0015-embedded-chat-and-dashboards) §5 and §7 hold
the product rules; this is the code's map.

## Layout

```
packages/embed/src/charts/          the chart core: no React, shared by server and browser
  types.ts      ChartSpec and CHART_TYPES: what a saved chart is
  kinds.ts      CHART_KINDS: what each type is and can do
  shape.ts      a query's shape, the types that fit it, encodingFor / chartAsType

packages/embed/src/ui/charts/       drawing
  registry.tsx  CHART_VIEWS: each type's icon and view; CHART_TYPE_META for pickers
  answer-chart.tsx   AnswerChart: looks the spec's type up and draws it
  view.ts       ChartViewProps, the contract every view takes
  cartesian-layout.ts + cartesian.tsx   line, area, bar, stacked bar, combo
  parts.tsx     pie, donut, funnel        heatmap.tsx    heatmap
  tables.tsx    table and pivot           kpi.tsx        numbers
  data.ts       rows to points and series  frame.tsx     legend, axis titles, colours
  skeleton.tsx  placeholder by family      series.ts     series names, for colours
  export.ts + export-menu.tsx   CSV, XLSX and PNG downloads
```

The app imports the core as `@hypequery/embed/internal/charts` (server code: chart
rules, the document schema, assistant operations) and the views from
`@hypequery/embed/internal/ui`.

## One description per chart type

`CHART_KINDS[type]` is the only place that says, for a type:

- `fits(shape)`: which query shapes it can draw (fields along an axis, measures);
- `encoding`: which fields it lays out and what the editor calls them
  ("Along" and "Split by", "Rows" and "Columns", "Slices");
- `options`: which editor options apply (legend, axes, grid, lines, labels,
  categories, colours, stacking, orientation, bar-or-line mix, right axis, table);
- `selectable` / `zoomable`: whether clicking filters the dashboard, and
  dragging across time zooms its date range;
- `tile`: its default width and whether it can be tall;
- `family`: how its placeholder looks.

Everything else reads these rather than naming types: the chart rules
(`chartTypesFor`, `encodingFor`), the tile editor's Data and Display tabs, the
tile frame's sizing, the grid's interactions, the answer card's view picker,
skeletons. If you find `chart.type === "…"` outside a view, it probably belongs
in a kind.

### Adding a chart type

1. Add it to `CHART_TYPES` in `charts/types.ts`.
2. Describe it in `CHART_KINDS` (`charts/kinds.ts`).
3. Write its view (a `ChartView`) under `ui/charts/` and register it, with an
   icon, in `CHART_VIEWS` (`ui/charts/registry.tsx`).
4. If it needs new spec fields, add them to `ChartSpec` and to the zod schema
   in `apps/web/src/lib/analyses/document.ts`; the build fails until both agree.
5. Tell the assistant: `chartShape` in `apps/web/src/lib/analyses/tools.ts`
   takes `CHART_TYPES` already; describe any new fields there.

Tests: `charts/shape.test.ts` checks every type has a kind, and
`ui/charts/charts.test.tsx` that every type has a view.

## The spec and its defaults

A chart spec is the type, its encoding (`x`, `series`, `y`), and its look:
`labels` (renamed fields), `formats`, `stack`, `orientation`, `lines`,
`rightAxis`, `display` and `table`. Labels are names, never numbers: every
number comes from rows.

`chooseChart` (`apps/web/src/lib/analyses/chart-rules.ts`) settles a spec for
a query: a requested type is kept when it fits the shape, otherwise the default
rule picks one; the encoding is re-derived for the query; the look is carried
over. `mergeChart` merges a change over a chart (display, table, labels and
formats merge; the rest replace), so the editor and the assistant can change
one option without losing the others.

A dashboard's `display` holds defaults every tile takes unless it sets its own
(`withDisplayDefaults` in `lib/dashboards/chart-labels.ts`).

Chat answers and dashboard tiles share the spec, the renderer and the
model-facing shape (`CHART_INPUT_SHAPE` in `lib/analyses/run-query.ts`, which
the analysis tools reuse), so an option one has the other has too.

## Values, layout and comparisons

- `y` names any value column of the result (`valueColumns`): measures,
  calculation columns such as `revenue_change_pct`, derived columns. Unset, a
  chart draws the measures and calculation columns except ranks and a
  compare's absolute change, which read in the table. `chooseChart` labels and
  formats calculation columns from their measures (`calculationLabels`,
  `transformFormats`): "Revenue (previous month)", a % change signed
  ("+12.5%", `ValueFormat.signed`). The columns come from the query
  (`calculationColumns`, which mirrors `meta.calculations` in the result), so a chart
  knows them before rows arrive.
- `previous` maps the drawn columns that hold a measure's earlier period
  (compare `<m>_previous`, a shift back) to that measure. The chart rules set
  it from the query; a hint's is ignored. The renderer draws them dashed in
  the measure's colour (its split's, when split), and a KPI shows its change
  against each: ▲/▼, the % and "vs previous month".
- `layout`: `overlay` draws every value on one chart, moving one on a
  different scale (a count beside a %) to the right axis; `small-multiples`
  draws a chart per measure, each with its earlier periods. Unset, earlier
  periods overlay, and measures on clashing scales draw apart.
- `compare` (`previous-period`, `previous-year`) draws each compared measure
  beside its earlier value. It needs a compare or shift calculation for it in
  the query: the chart rules drop it otherwise, and the assistant is refused
  with the calculation to add (`chartHintProblems` in `lib/analyses/chart-hint.ts`).
- A KPI over time (it fits one only when the query compares) shows the latest
  period.

## Reference lines and table colours

- `referenceLines`: `{ value, label? }` or `{ field, aggregate: avg | min | max
  | median, label? }`, dashed across line and bar charts on the axis of the
  column they read. The value axis reaches them.
- `table.conditional`, per numeric column: `scale` (shaded low to high, the
  rows in hand), `delta` (green up, red down; `invert` when down is good) or
  `threshold` rules giving a tone. Cells with no value stay plain.

## The dashboard's comparison

Compare on the filter bar (off, previous period, previous year) lives in the
view (`c=` in the URL; `document.compare` is the saved default). Each tile
over time runs with a compare calculation (`comparedQuery` in
`dashboard/lib/tile-query.ts`): its own compare switched to the dashboard's
period, or `dashboard_compare` added for its measures, with the dashboard's
filters as usual. The server returns the compared chart in
`TileResult.chart`. A tile that can't be compared runs as saved; one the planner
refuses runs as saved with a note. Off, the saved query runs untouched.

## How filters reach a chart

Three levels, chosen by what the filter is for (`TileFilterPlan` in
`apps/web/src/lib/dashboards/tile-query.ts`):

| Level | Where | For | Who changes it |
| --- | --- | --- | --- |
| Data model | a measure's or dataset's filters | how the business always counts it ("revenue excludes refunds") | a draft (editors), a metric request (Analysts) |
| Chart | `tile.query.filters` | part of what one chart means, the kind you'd put in its title ("Enterprise revenue by month") | the chart's owner, in the tile editor's Filters tab; the assistant with `set_tile_filters` |
| Dashboard | `document.filters`, `dateRange` | what viewers slice every chart by ("EMEA", "last quarter") | any viewer, for their own view; the owner saves the default |

At query time a tile runs its own query with every dashboard filter its
dataset can take, all holding together, except:

- filters its dataset can't take (reported as `skipped`, shown on the tile);
- filters the tile opts out of (`ignoreFilters`, `ignoreDateRange`);
- a dashboard filter on a field the chart already filters (`overridden`): the
  chart says what it is about, so an "EMEA revenue" tile stays EMEA when the
  dashboard picks AMER instead of showing nothing. The tile says so.

A filter a dataset can take is any declared filter or filterable dimension
(`effectiveFilters`, RFC 0024), and one hop through a relationship.
