# Tables

The app has two tables, drawn with the same primitives (`packages/embed/src/ui/table.tsx`,
re-exported as `apps/web/src/components/ui/table.tsx`): the same header, row height, borders,
`TABLE_FRAME` (a line above and below, never a card), `TableSkeletonRows` while loading,
`TableEmptyRow` when empty, and `TablePager` under the table.

1. **Result table**: `AnswerTable` / `PivotTable` (`packages/embed/src/ui/charts/tables.tsx`,
   `pivot-table.tsx`, `table-parts.tsx`). Query results in chat answer cards and dashboard tiles.
   Paging, sort and totals come from the server when the host passes `paging` (`TileData` in
   `ui/dashboard/tile-body.tsx`); otherwise it pages the rows it was given. Loading:
   `ChartSkeleton` for a table renders `TableSkeleton`.
2. **List table**: `DataTable` / `DataTableView` (`apps/web/src/components/ui/data-table.tsx`,
   TanStack). Every other list in the app. Pages client-side (`pageSize`, or `"all"` for short
   lists), or shows one server page with `pagination={{ label, hasPrevious, hasNext,
   onPageChange }}`; cursor-paged lists keep their trail with `lib/client/cursor-pages.ts`.
   `loading` shows skeleton rows under the real header. Column `meta` (typed in
   `data-table-features.ts`): `className` (e.g. `hidden sm:table-cell`), `headerClassName`,
   `cellClassName(row)`, `rowHeader`. Row actions go in a right-hand `MoreActionsMenu`.
   Keep column definitions stable (module level or `useMemo`) and carry per-row state and
   callbacks in the row data: a cell function that changes identity remounts its cell.

Lint (`eslint.config.mjs`, `tablePrimitives`) stops pages and components importing `Table`,
`TableHeader`, `TableHead`, `TableBody`, `TableFooter` or `TableCaption`; `TableRow`/`TableCell`
stay available for an editor row inside `DataTableView` (`renderRowOverride`), and
`TableSkeleton` for route loading states.

## What isn't a table

- The heatmap (`packages/embed/src/ui/charts/heatmap.tsx`) uses a `<table>` for
  a chart's grid of coloured cells.
- Detail sheets are label and value pairs about one thing.
- A checklist whose rows expand into code or a prompt stays a list.
