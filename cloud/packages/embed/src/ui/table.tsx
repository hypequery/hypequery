"use client";
import * as React from "react";
import { RiArrowLeftSLine as Previous, RiArrowRightSLine as Next } from "@remixicon/react";

import { IconButton } from "./button";
import { Skeleton } from "./skeleton";
import { cn } from "./utils";

/** shadcn/ui Table (new-york), sized to the app's type scale. */
function Table({
  className,
  containerClassName,
  containerProps,
  ...props
}: React.ComponentProps<"table"> & {
  containerClassName?: string;
  containerProps?: React.HTMLAttributes<HTMLDivElement>;
}) {
  return (
    <div
      {...containerProps}
      data-slot="table-container"
      className={cn("relative w-full overflow-x-auto", containerClassName)}
    >
      <table
        data-slot="table"
        className={cn("w-full caption-bottom border-collapse text-left text-base", className)}
        {...props}
      />
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return <thead data-slot="table-header" className={cn("[&_tr]:border-b", className)} {...props} />;
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn(
        "text-foreground [&_tr:last-child]:border-0 [&_.text-muted-foreground]:text-foreground [&_.text-text-muted]:text-foreground [&_.text-text-dim]:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn("border-t bg-muted/50 font-medium [&>tr]:last:border-b-0", className)}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b border-border transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted",
        className,
      )}
      {...props}
    />
  );
}

// forwardRef, not a ref prop: React 18 (a supported peer) drops `ref` on a
// function component, and frozen columns measure these cells through it.
const TableHead = React.forwardRef<HTMLTableCellElement, React.ComponentProps<"th">>(
  ({ className, ...props }, ref) => (
    <th
      ref={ref}
      data-slot="table-head"
      className={cn(
        "h-8 whitespace-nowrap px-3 text-left align-middle text-base font-semibold text-text-dim [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  ),
);
TableHead.displayName = "TableHead";

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "px-3 py-1 align-middle text-base text-foreground [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  );
}

function TableCaption({ className, ...props }: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-base text-muted-foreground", className)}
      {...props}
    />
  );
}

/*
 * The states both of the app's tables share (the app's list table and the
 * server-paged result table): skeleton rows while loading, one full-width
 * row when there is nothing to show, and the pager under the table.
 */

/** The line above and below a table, its only frame: tables never sit in a card. */
const TABLE_FRAME = "border-y border-border";

const SKELETON_WIDTHS = ["w-24", "w-32", "w-16", "w-20", "w-28"];

/** Placeholder rows the height of real ones, for a table that is loading. */
function TableSkeletonRows({ columns, rows = 5 }: { columns: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, row) => (
        <TableRow key={row} data-slot="table-skeleton-row" className="hover:bg-transparent">
          {Array.from({ length: columns }, (_, column) => (
            <TableCell key={column}>
              {/* One line of the cell's text high, so a loading row is as tall as a loaded one. */}
              <div className="flex h-[1lh] items-center">
                <Skeleton
                  className={cn("h-3", SKELETON_WIDTHS[(row + column) % SKELETON_WIDTHS.length])}
                />
              </div>
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
}

/**
 * A whole table that is loading, header and rows as skeletons: for route
 * loading states and results that haven't arrived. `headers` shows the real
 * column names instead of header skeletons.
 */
function TableSkeleton({
  columns,
  headers,
  rows = 5,
  label,
  className,
  containerClassName,
  pager = false,
}: {
  columns?: number;
  headers?: readonly React.ReactNode[];
  rows?: number;
  /** Room for the pager the loaded table will have, so nothing moves when it arrives. */
  pager?: boolean;
  /** Read out while loading; without one the skeleton is decorative, inside a status that is. */
  label?: string;
  className?: string;
  containerClassName?: string;
}) {
  const count = headers?.length ?? columns ?? 4;
  return (
    <div
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={className}
    >
      {label ? <span className="sr-only">{label}</span> : null}
      <Table aria-hidden containerClassName={cn(TABLE_FRAME, containerClassName)}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {Array.from({ length: count }, (_, column) => (
              <TableHead key={column}>
                {headers ? headers[column] : <Skeleton className="h-3 w-16" />}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableSkeletonRows columns={count} rows={rows} />
        </TableBody>
      </Table>
      {pager ? (
        <div className="mt-2 flex h-6 items-center justify-end">
          <Skeleton className="h-3 w-24" />
        </div>
      ) : null}
    </div>
  );
}

/** The one row a table shows when it has none: a message across every column. */
function TableEmptyRow({ colSpan, children }: { colSpan: number; children: React.ReactNode }) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={colSpan} className="py-8 text-center text-base text-muted-foreground">
        {children}
      </TableCell>
    </TableRow>
  );
}

/**
 * The pager under a table: where you are ("11–20 of 54", or "50 on this
 * page" when the server pages by cursor), then previous and next.
 */
function TablePager({
  label,
  canPrevious,
  canNext,
  onPrevious,
  onNext,
  ariaLabel = "Table pages",
  className,
}: {
  label?: React.ReactNode;
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <nav
      aria-label={ariaLabel}
      className={cn(
        "mt-2 flex items-center justify-end gap-1 text-xs text-muted-foreground",
        className,
      )}
    >
      {label ? <span className="mr-1 tabular-nums">{label}</span> : null}
      <IconButton
        type="button"
        variant="ghost"
        tooltip="Previous page"
        className="size-6 [&_svg]:size-3.5"
        disabled={!canPrevious}
        onClick={onPrevious}
      >
        <Previous />
      </IconButton>
      <IconButton
        type="button"
        variant="ghost"
        tooltip="Next page"
        className="size-6 [&_svg]:size-3.5"
        disabled={!canNext}
        onClick={onNext}
      >
        <Next />
      </IconButton>
    </nav>
  );
}

/** "11–20 of 54": the rows one page shows; without a total, just the range. */
function pageRangeLabel(page: number, size: number, shown: number, total: number | null) {
  const last = total === null ? page * size + shown : Math.min(total, (page + 1) * size);
  const range = `${(page * size + 1).toLocaleString()}–${last.toLocaleString()}`;
  return total === null ? range : `${range} of ${total.toLocaleString()}`;
}

export {
  TABLE_FRAME,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableEmptyRow,
  TableFooter,
  TableHead,
  TableHeader,
  TablePager,
  TableRow,
  TableSkeleton,
  TableSkeletonRows,
  pageRangeLabel,
};
