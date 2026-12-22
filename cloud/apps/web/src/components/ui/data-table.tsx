"use client";

import {
  flexRender,
  useTable,
  type RowData,
  type ReactTable as TanStackTable,
} from "@tanstack/react-table";
import { dataTableFeatures, type DataTableColumnDef as ColumnDef } from "./data-table-features";
import { Fragment, type ReactNode, type ComponentProps } from "react";

import {
  RiArrowDownLine as ArrowDown,
  RiArrowUpLine as ArrowUp,
  RiExpandUpDownLine as ChevronsUpDown,
} from "@remixicon/react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  TABLE_FRAME,
  Table,
  TableBody,
  TableCell,
  TableEmptyRow,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
  TableSkeletonRows,
  pageRangeLabel,
} from "@/components/ui/table";

/**
 * The app's list table (keys, logs, deployments, members, usage, model
 * fields…), drawn with the same primitives, frame, skeleton rows and pager
 * as the result tables in answers and dashboards (packages/embed charts).
 * See docs/tables.md for which table to use where.
 * Column `meta` options (className, headerClassName, cellClassName, rowHeader)
 * are typed in data-table-features.ts.
 */

/** Server-side paging: the rows given are one page the server fetched. */
export type DataTablePagination = {
  /** Where this page sits, e.g. "50 requests on this page" or "51–100". */
  label?: ReactNode;
  hasPrevious: boolean;
  hasNext: boolean;
  onPageChange: (direction: "previous" | "next") => void;
};

/** A TanStack table: paginated client-side, or one server page when given `pagination`. */
export function DataTable<TData extends RowData>({
  columns,
  data,
  emptyMessage,
  pageSize = 10,
  pagination,
  loading = false,
  loadingRows,
  ariaLabel,
  className,
  getRowId,
  rowProps,
}: {
  columns: ColumnDef<TData>[];
  data: readonly TData[];
  emptyMessage: ReactNode;
  /** Rows per client-side page, or "all" for a short list shown whole; ignored when the server pages. */
  pageSize?: number | "all";
  pagination?: DataTablePagination;
  /** Skeleton rows in place of the body, under the real header. */
  loading?: boolean;
  loadingRows?: number;
  ariaLabel?: string;
  className?: string;
  getRowId?: (row: TData) => string;
  rowProps?: (row: TData) => ComponentProps<"tr">;
}) {
  const whole = Boolean(pagination) || pageSize === "all";
  const table = useTable({
    features: dataTableFeatures,
    columns,
    data: data as TData[],
    enableSorting: false,
    manualPagination: whole,
    ...(getRowId ? { getRowId } : {}),
    initialState: { pagination: { pageIndex: 0, pageSize: pageSize === "all" ? 0 : pageSize } },
  });
  return (
    <DataTableView
      table={table}
      emptyMessage={emptyMessage}
      paginated={!whole}
      pagination={pagination}
      loading={loading}
      loadingRows={loadingRows}
      ariaLabel={ariaLabel}
      className={className}
      rowProps={rowProps}
    />
  );
}

/** Render a caller-owned TanStack instance so editable columns can share its state and meta. */
export function DataTableView<TData extends RowData>({
  table,
  emptyMessage,
  paginated = false,
  pagination,
  loading = false,
  loadingRows = 5,
  pageScrollable = false,
  ariaLabel = "Data table",
  className,
  renderRowOverride,
  rowProps,
}: {
  renderRowOverride?: (data: TData) => ReactNode;
  rowProps?: (data: TData) => ComponentProps<"tr">;
  table: TanStackTable<typeof dataTableFeatures, TData>;
  /** Pages the rows client-side, `table`'s page size at a time. */
  paginated?: boolean;
  /** The server pages: the rows are one page, and these move between pages. */
  pagination?: DataTablePagination | undefined;
  emptyMessage: ReactNode;
  loading?: boolean;
  loadingRows?: number;
  /** Header sticks to the top of the parent page's scroll area. */
  pageScrollable?: boolean;
  ariaLabel?: string | undefined;
  className?: string | undefined;
}) {
  const pageCount = paginated ? table.getPageCount() : 1;
  const columnCount = table.getVisibleLeafColumns().length;
  const rows = table.getRowModel().rows;

  return (
    <div className={className}>
      <Table
        containerClassName={cn(TABLE_FRAME, pageScrollable && "overflow-visible")}
        aria-label={ariaLabel}
        aria-busy={loading || undefined}
      >
        <TableHeader className={pageScrollable ? "sticky top-0 z-10 bg-background" : undefined}>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id} className="hover:bg-transparent">
              {headerGroup.headers.map((header) => {
                const meta = header.column.columnDef.meta;
                return (
                  <TableHead
                    key={header.id}
                    className={cn(meta?.className, meta?.headerClassName)}
                    aria-sort={
                      header.column.getIsSorted() === "asc"
                        ? "ascending"
                        : header.column.getIsSorted() === "desc"
                          ? "descending"
                          : undefined
                    }
                  >
                    {header.isPlaceholder ? null : header.column.getCanSort() ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        className="-mx-2 h-7 justify-start gap-2 whitespace-nowrap px-2 py-1 text-left font-semibold text-text-dim"
                        onClick={header.column.getToggleSortingHandler()}
                        aria-label={`Sort by ${String(header.column.columnDef.header)}`}
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        {header.column.getIsSorted() === "asc" ? (
                          <ArrowUp className="size-3" />
                        ) : header.column.getIsSorted() === "desc" ? (
                          <ArrowDown className="size-3" />
                        ) : (
                          <ChevronsUpDown className="size-3 opacity-40" />
                        )}
                      </Button>
                    ) : (
                      flexRender(header.column.columnDef.header, header.getContext())
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableSkeletonRows columns={columnCount} rows={loadingRows} />
          ) : rows.length ? (
            rows.map((row) => (
              <Fragment key={row.id}>
                {renderRowOverride?.(row.original) ?? (
                  <TableRow data-row-id={row.id} {...rowProps?.(row.original)}>
                    {row.getVisibleCells().map((cell) => {
                      const meta = cell.column.columnDef.meta;
                      const content = flexRender(cell.column.columnDef.cell, cell.getContext());
                      const cellClass = cn(meta?.className, meta?.cellClassName?.(row.original));
                      return meta?.rowHeader ? (
                        <TableHead
                          key={cell.id}
                          scope="row"
                          className={cn(
                            "h-auto whitespace-normal py-1 font-normal text-muted-foreground",
                            cellClass,
                          )}
                        >
                          {content}
                        </TableHead>
                      ) : (
                        <TableCell key={cell.id} className={cellClass}>
                          {content}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                )}
              </Fragment>
            ))
          ) : (
            <TableEmptyRow colSpan={columnCount}>{emptyMessage}</TableEmptyRow>
          )}
        </TableBody>
      </Table>

      {pagination && (pagination.hasPrevious || pagination.hasNext) ? (
        <TablePager
          label={pagination.label}
          canPrevious={pagination.hasPrevious && !loading}
          canNext={pagination.hasNext && !loading}
          onPrevious={() => pagination.onPageChange("previous")}
          onNext={() => pagination.onPageChange("next")}
        />
      ) : pageCount > 1 ? (
        <TablePager
          label={pageRangeLabel(
            table.state.pagination.pageIndex,
            table.state.pagination.pageSize,
            rows.length,
            table.getPrePaginatedRowModel().rows.length,
          )}
          canPrevious={table.getCanPreviousPage()}
          canNext={table.getCanNextPage()}
          onPrevious={() => table.previousPage()}
          onNext={() => table.nextPage()}
        />
      ) : null}
    </div>
  );
}
