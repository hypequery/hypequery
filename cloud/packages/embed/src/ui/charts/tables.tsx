"use client";
import { useState } from "react";
import { RiArrowDownSLine as Down, RiArrowUpSLine as Up } from "@remixicon/react";
import {
  formatLabel,
  formatPeriod,
  formatValue,
  isDateColumn,
  isNumericColumn,
  type TimeGrain,
} from "../../format";
import type { ChartSpec, Row, TableOptions } from "../../protocol";
import { defaultPageSize } from "../../charts";
import { cellPaint, columnRange, shadeBackground, TONE_FILL, TONE_TEXT } from "./conditional";
import { formatOf, labelOf, numeric, percentScale } from "./data";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../table";
import { cn } from "../utils";
import { cellBorders, COMPACT_CELL, frozenStyle, Pager, useFrozenOffsets } from "./table-parts";
import type { ChartViewProps, ServerPaging } from "./view";

/**
 * Tables for answers and tiles: sortable by any column, with totals,
 * frozen leading columns, resizable widths, borders and a page size, all from
 * the chart's `table` options. A host that can save them passes
 * `onOptionsChange`, so a dragged width sticks; a header click sorts for the viewer only.
 */

const MIN_WIDTH = 40;
const MAX_WIDTH = 800;

type Sort = NonNullable<TableOptions["sort"]>;

/** Rows in order of one column: numbers as numbers, the rest as text; gaps last. */
export function sortRows(rows: readonly Row[], sort: Sort | undefined): readonly Row[] {
  if (!sort) return rows;
  const numbers = isNumericColumn(rows, sort.field);
  const sign = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = a[sort.field];
    const right = b[sort.field];
    if (left === null || left === undefined) return 1;
    if (right === null || right === undefined) return -1;
    if (numbers) return sign * ((numeric(left) ?? 0) - (numeric(right) ?? 0));
    return sign * String(left).localeCompare(String(right), undefined, { numeric: true });
  });
}

/**
 * Column totals: sums of the numeric columns that add up. With the chart's
 * `additive` list, only those (an average's total would mislead); without
 * one, every numeric column that isn't a date.
 */
export function columnTotals(rows: readonly Row[], columns: readonly string[], spec?: ChartSpec) {
  const totals: Record<string, number | null> = {};
  for (const column of columns) {
    const adds = spec?.additive ? spec.additive.includes(column) : true;
    if (!adds || !isNumericColumn(rows, column) || isDateColumn(rows, column)) continue;
    totals[column] = rows.reduce((sum, row) => sum + (numeric(row[column]) ?? 0), 0);
  }
  return totals;
}

/** Rows as a table, a page at a time: the accessible alternative to every chart. */
export function AnswerTable({
  rows,
  spec,
  format,
  caption,
  grain,
  className,
  onOptionsChange,
  paging,
}: {
  readonly rows: readonly Row[];
  /** Labels, formats and table options from the chart; `format` alone otherwise. */
  readonly spec?: ChartSpec;
  readonly format?: ChartSpec["format"];
  readonly caption: string;
  /** The query's time grain, for period labels. */
  readonly grain?: TimeGrain | undefined;
  readonly className?: string;
  /** Keeps a sort or a resized column, where the host can save the chart. */
  readonly onOptionsChange?: (table: TableOptions) => void;
  /** The rows are one page the host fetched, sorted and totalled in its query. */
  readonly paging?: ServerPaging | undefined;
}) {
  const options = spec?.table ?? {};
  const [ownPage, setPage] = useState(0);
  const [ownSort, setSort] = useState<Sort | undefined>(options.sort);
  const sort = paging ? paging.sort : ownSort;
  const [widths, setWidths] = useState<Record<string, number>>({ ...options.widths });
  const columns = Object.keys(rows[0] ?? {});
  const numericColumns = new Map(columns.map((column) => [column, isNumericColumn(rows, column)]));
  const dates = new Map(columns.map((column) => [column, isDateColumn(rows, column)]));
  const formatFor = (column: string) => (spec ? formatOf(spec, column) : format);
  const scale = new Map(
    columns.map((column) => [column, percentScale(rows, column, formatFor(column))]),
  );
  const size = paging?.size ?? options.pageSize ?? defaultPageSize("table");
  const sorted = paging ? rows : sortRows(rows, sort);
  const current = paging
    ? Math.floor(paging.offset / size)
    : Math.min(ownPage, Math.max(1, Math.ceil(sorted.length / size)) - 1);
  const pages = paging
    ? current + (paging.hasMore ? 2 : 1)
    : Math.max(1, Math.ceil(sorted.length / size));
  const shown = paging ? rows : sorted.slice(current * size, (current + 1) * size);
  const frozen = Math.min(options.frozen ?? 0, columns.length);
  const { heads, offsets } = useFrozenOffsets(frozen);
  const totals =
    !options.totals || options.totals === "none"
      ? null
      : paging
        ? (paging.totals ?? null)
        : columnTotals(rows, columns, spec);
  const sized = Object.keys(widths).length > 0;
  const compact = options.density === "compact";
  const borders = cellBorders(options.border);
  // Colour rules (AN-V2) apply to numeric columns; a scale spans the rows in hand.
  const rules = options.conditional ?? {};
  const ranges = new Map(
    columns
      .filter((column) => rules[column]?.kind === "scale" && numericColumns.get(column))
      .map((column) => [column, columnRange(rows, column)]),
  );
  const paintOf = (column: string, value: unknown) =>
    numericColumns.get(column) ? cellPaint(rules[column], value, ranges.get(column)) : null;

  const show = (column: string, value: unknown) => {
    if (numericColumns.get(column)) {
      const number = numeric(value);
      return formatValue(
        number === null ? null : number * (scale.get(column) ?? 1),
        formatFor(column),
      );
    }
    return dates.get(column) ? formatPeriod(value, grain) : formatLabel(value);
  };

  /**
   * A viewer's own sort, cycling on each header click: its natural direction
   * (largest first for numbers, A–Z for text), then the opposite, then off.
   * It isn't saved; Display sets a tile's default sort.
   */
  function toggleSort(column: string) {
    const natural: Sort["direction"] = numericColumns.get(column) ? "desc" : "asc";
    const next: Sort | undefined =
      sort?.field !== column
        ? { field: column, direction: natural }
        : sort.direction === natural
          ? { field: column, direction: natural === "desc" ? "asc" : "desc" }
          : undefined;
    if (paging) paging.onSort(next);
    else {
      setSort(next);
      setPage(0);
    }
  }

  function startResize(column: string, event: React.PointerEvent<HTMLSpanElement>) {
    event.preventDefault();
    event.stopPropagation();
    const head = (event.currentTarget.parentElement as HTMLElement | null)?.getBoundingClientRect();
    const start = event.clientX;
    const from = widths[column] ?? head?.width ?? 120;
    let last = from;
    const move = (moved: PointerEvent) => {
      last = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, from + moved.clientX - start)));
      setWidths((current) => ({ ...current, [column]: last }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (last !== from) onOptionsChange?.({ ...options, widths: { ...widths, [column]: last } });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const totalRow = totals ? (
    <TableRow data-slot="table-totals" className="bg-muted/40 font-medium hover:bg-muted/40">
      {columns.map((column, index) => (
        <TableCell
          key={column}
          style={frozenStyle(index, offsets)}
          className={cn(
            numericColumns.get(column) && "text-right tabular-nums",
            index < frozen && "bg-muted",
            compact && COMPACT_CELL,
          )}
        >
          {column in totals ? show(column, totals[column]) : index === 0 ? "Total" : null}
        </TableCell>
      ))}
    </TableRow>
  ) : null;

  return (
    <div>
      <Table
        containerClassName={cn("max-h-96", borders.container, className)}
        className={cn(sized && "table-fixed", borders.table)}
      >
        <caption className="sr-only">{caption}</caption>
        {sized ? (
          <colgroup>
            {columns.map((column) => (
              <col key={column} style={widths[column] ? { width: widths[column] } : undefined} />
            ))}
          </colgroup>
        ) : null}
        <TableHeader className="sticky top-0 z-[2] bg-card">
          <TableRow>
            {columns.map((column, index) => {
              const sorted = sort?.field === column ? sort.direction : null;
              return (
                <TableHead
                  key={column}
                  ref={(cell) => {
                    heads.current[index] = cell;
                  }}
                  aria-sort={
                    sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined
                  }
                  style={frozenStyle(index, offsets)}
                  className={cn(
                    "group/head relative bg-card p-0",
                    numericColumns.get(column) && "text-right",
                  )}
                >
                  <button
                    type="button"
                    className={cn(
                      "flex h-8 w-full items-center gap-0.5 px-3 font-semibold outline-none hover:text-foreground focus-visible:text-foreground",
                      numericColumns.get(column) && "justify-end",
                    )}
                    onClick={() => toggleSort(column)}
                  >
                    <span className="truncate">{spec ? labelOf(spec, column) : column}</span>
                    {sorted === "asc" ? (
                      <Up aria-hidden className="size-3.5 shrink-0" />
                    ) : sorted === "desc" ? (
                      <Down aria-hidden className="size-3.5 shrink-0" />
                    ) : null}
                  </button>
                  {/* Pointer-only: widths are a nicety, and the table reads the same without. */}
                  <span
                    aria-hidden
                    data-slot="column-resize"
                    className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize touch-none opacity-0 group-hover/head:bg-border-strong group-hover/head:opacity-100"
                    onPointerDown={(event) => startResize(column, event)}
                  />
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {options.totals === "top" ? totalRow : null}
          {shown.map((row, rowIndex) => (
            <TableRow key={current * size + rowIndex}>
              {columns.map((column, index) => {
                const paint = paintOf(column, row[column]);
                const shade = paint?.shade;
                return (
                  <TableCell
                    key={column}
                    data-tone={paint?.tone}
                    style={{
                      ...frozenStyle(index, offsets),
                      ...(shade !== undefined ? { background: shadeBackground(shade) } : {}),
                    }}
                    className={cn(
                      numericColumns.get(column) && "text-right tabular-nums",
                      index < frozen && shade === undefined && !paint?.fill && "bg-card",
                      sized && "truncate",
                      column === "period" && "whitespace-nowrap",
                      compact && COMPACT_CELL,
                      paint?.tone && TONE_TEXT[paint.tone],
                      paint?.tone && paint.fill && TONE_FILL[paint.tone],
                    )}
                  >
                    {show(column, row[column])}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
          {options.totals === "bottom" ? totalRow : null}
        </TableBody>
      </Table>
      <Pager
        page={current}
        pages={pages}
        size={size}
        total={paging ? null : sorted.length}
        shown={shown.length}
        onPage={paging ? (page) => paging.onPage(page * size) : setPage}
      />
    </div>
  );
}

/** The table view: every row and column, with the chart's table options. */
export function TableView({ spec, rows, title, grain, onTableChange, paging }: ChartViewProps) {
  return (
    <AnswerTable
      rows={rows}
      spec={spec}
      caption={title}
      grain={grain}
      paging={paging}
      {...(onTableChange ? { onOptionsChange: onTableChange } : {})}
    />
  );
}

// The pivot lives apart; importable from here as before.
export { PivotTable, PivotView } from "./pivot-table";
