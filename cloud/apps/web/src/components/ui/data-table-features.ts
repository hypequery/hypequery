import {
  columnFilteringFeature,
  columnVisibilityFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_includesString,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  tableFeatures,
  type CellData,
  type ColumnDef,
  type RowData,
  type TableFeatures,
} from "@tanstack/react-table";

declare module "@tanstack/react-table" {
  // Merged declarations must repeat TanStack's type parameters, used or not.
  /* eslint-disable @typescript-eslint/no-unused-vars */
  /** What a DataTable column may set in its `meta` (see data-table.tsx). */
  interface ColumnMeta<
    in out TFeatures extends TableFeatures,
    in out TData extends RowData,
    TValue extends CellData = CellData,
  > {
    /* eslint-enable @typescript-eslint/no-unused-vars */
    /** Classes on the column's header and cells, e.g. `hidden sm:table-cell` to drop it at phone width. */
    className?: string;
    /** Classes on the header only, e.g. a fixed width. */
    headerClassName?: string;
    /** Classes on one row's cell, e.g. a diff tone. */
    cellClassName?: (row: TData) => string | undefined;
    /** Cells are row headers (`<th scope="row">`), e.g. a comparison's property column. */
    rowHeader?: boolean;
  }
}

// Shared by paginated lists and searchable/sortable Data Model field tables.
export const dataTableFeatures = tableFeatures({
  columnFilteringFeature,
  columnVisibilityFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortedRowModel: createSortedRowModel(),
  filterFns: { includesString: filterFn_includesString },
  sortFns: { alphanumeric: sortFn_alphanumeric },
});

export type DataTableColumnDef<TData extends RowData> = ColumnDef<typeof dataTableFeatures, TData>;
