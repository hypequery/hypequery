"use client";
import { useState } from "react";
import { formatLabel, formatPeriod, formatValue, isDateColumn, type TimeGrain } from "../../format";
import type { ChartSpec, Row } from "../../protocol";
import { budgetOf, defaultPageSize, OTHER } from "../../charts";
import { formatOf, labelOf, numeric } from "./data";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../table";
import { cn } from "../utils";
import { cellBorders, COMPACT_CELL, Pager } from "./table-parts";
import type { ChartViewProps, ServerPaging } from "./view";

/**
 * A pivot: the first axis down the side, the second across the top,
 * and each measure in the cells; with totals, a total row and column.
 */
export function PivotTable({
  rows,
  spec,
  caption,
  grain,
  paging,
}: {
  readonly rows: readonly Row[];
  readonly spec: ChartSpec;
  readonly caption: string;
  readonly grain?: TimeGrain | undefined;
  /** The rows are the cells of one page of rows, with totals from the host's queries. */
  readonly paging?: ServerPaging | undefined;
}) {
  const options = spec.table ?? {};
  const [ownPage, setPage] = useState(0);
  const down = spec.x ?? Object.keys(rows[0] ?? {})[0] ?? "";
  const across = spec.series;
  const measures = spec.y ?? [];
  const time = isDateColumn(rows, down);
  const label = (field: string, value: unknown) =>
    time && field === down ? formatPeriod(value, grain) : formatLabel(value);
  const key = (value: unknown) => String(value ?? "");

  const rowKeys: string[] = [];
  const rowValue = new Map<string, unknown>();
  const columnKeys: string[] = [];
  const columnValue = new Map<string, unknown>();
  const cells = new Map<string, number>();
  for (const row of rows) {
    const r = key(row[down]);
    if (!rowValue.has(r)) {
      rowValue.set(r, row[down]);
      rowKeys.push(r);
    }
    const c = across ? key(row[across]) : "";
    if (!columnValue.has(c)) {
      columnValue.set(c, across ? row[across] : "");
      columnKeys.push(c);
    }
    for (const measure of measures) {
      const value = numeric(row[measure]);
      if (value === null) continue;
      const at = `${r}\u0000${c}\u0000${measure}`;
      cells.set(at, (cells.get(at) ?? 0) + value);
    }
  }
  // Columns in order, with the host's "Other" column last.
  if (across && !time)
    columnKeys.sort((a, b) =>
      a === OTHER ? 1 : b === OTHER ? -1 : a.localeCompare(b, undefined, { numeric: true }),
    );
  if (time) rowKeys.sort();
  const maxColumns = budgetOf("pivot").columns ?? 40;
  // A host's "Other" column holds the rest, so the cut only shows when the rows came whole.
  const hiddenColumns = paging ? 0 : Math.max(0, columnKeys.length - maxColumns);
  const shownColumns = columnKeys.slice(0, paging ? maxColumns + 1 : maxColumns);
  const adds = (measure: string) => !spec.additive || spec.additive.includes(measure);
  const totals = options.totals && options.totals !== "none";
  const size = paging?.size ?? options.pageSize ?? defaultPageSize("pivot");
  const current = paging
    ? Math.floor(paging.offset / size)
    : Math.min(ownPage, Math.max(1, Math.ceil(rowKeys.length / size)) - 1);
  const pages = paging
    ? current + (paging.hasMore ? 2 : 1)
    : Math.max(1, Math.ceil(rowKeys.length / size));
  const pageRows = paging ? rowKeys : rowKeys.slice(current * size, (current + 1) * size);
  const many = measures.length > 1;
  /** A total the host's queries worked out over every row: exact for any measure. */
  const hostTotal = (r: string | null, c: string | null, measure: string) => {
    const sums = paging?.pivotTotals;
    if (!sums) return undefined;
    const found =
      r === null && c === null
        ? sums.grand
        : r === null
          ? sums.columns.find((row) => key(row[across ?? ""]) === c)
          : sums.rows.find((row) => key(row[down]) === r);
    const value = numeric(found?.[measure]);
    return value === null ? "–" : formatValue(value, formatOf(spec, measure));
  };
  const cell = (r: string | null, c: string | null, measure: string) => {
    if (r === null || c === null) {
      // Without a split, the one column's total is the grand total.
      const total = hostTotal(r, across ? c : null, measure);
      if (total !== undefined) return total;
    }
    let sum = 0;
    let any = false;
    for (const rk of r === null ? rowKeys : [r])
      for (const ck of c === null ? shownColumns : [c]) {
        const value = cells.get(`${rk}\u0000${ck}\u0000${measure}`);
        if (value !== undefined) {
          sum += value;
          any = true;
        }
      }
    if (!any) return "–";
    if ((r === null || c === null) && !adds(measure)) return "";
    return formatValue(sum, formatOf(spec, measure));
  };

  const dense = options.density === "compact" && COMPACT_CELL;
  const totalRow = (
    <TableRow data-slot="table-totals" className="bg-muted/40 font-medium hover:bg-muted/40">
      <TableCell className={cn("sticky left-0 bg-muted", dense)}>Total</TableCell>
      {shownColumns.flatMap((c) =>
        measures.map((measure) => (
          <TableCell key={`${c}-${measure}`} className={cn("text-right tabular-nums", dense)}>
            {cell(null, c, measure)}
          </TableCell>
        )),
      )}
      {across
        ? measures.map((measure) => (
            <TableCell key={`all-${measure}`} className={cn("text-right tabular-nums", dense)}>
              {cell(null, null, measure)}
            </TableCell>
          ))
        : null}
    </TableRow>
  );

  const borders = cellBorders(options.border ?? "grid");

  return (
    <div>
      <Table containerClassName={cn("max-h-96", borders.container)} className={borders.table}>
        <caption className="sr-only">{caption}</caption>
        <TableHeader className="sticky top-0 z-[2] bg-card">
          {across ? (
            <TableRow>
              <TableHead className="sticky left-0 bg-card" rowSpan={many ? 2 : 1}>
                {labelOf(spec, down)} / {labelOf(spec, across)}
              </TableHead>
              {shownColumns.map((c) => (
                <TableHead key={c} colSpan={measures.length} className="text-right">
                  {label(across, columnValue.get(c))}
                </TableHead>
              ))}
              {totals ? (
                <TableHead colSpan={measures.length} className="text-right">
                  Total
                </TableHead>
              ) : null}
            </TableRow>
          ) : null}
          {many || !across ? (
            <TableRow>
              {across ? null : (
                <TableHead className="sticky left-0 bg-card">{labelOf(spec, down)}</TableHead>
              )}
              {[...shownColumns, ...(across && totals ? ["\u0001total"] : [])].flatMap((c) =>
                measures.map((measure) => (
                  <TableHead key={`${c}-${measure}`} className="text-right">
                    {labelOf(spec, measure)}
                  </TableHead>
                )),
              )}
            </TableRow>
          ) : null}
        </TableHeader>
        <TableBody>
          {totals && options.totals === "top" ? totalRow : null}
          {pageRows.map((r) => (
            <TableRow key={r}>
              <TableCell className={cn("sticky left-0 bg-card font-medium", dense)}>
                {label(down, rowValue.get(r))}
              </TableCell>
              {shownColumns.flatMap((c) =>
                measures.map((measure) => (
                  <TableCell
                    key={`${c}-${measure}`}
                    className={cn("text-right tabular-nums", dense)}
                  >
                    {cell(r, c, measure)}
                  </TableCell>
                )),
              )}
              {across && totals
                ? measures.map((measure) => (
                    <TableCell
                      key={`total-${measure}`}
                      className={cn("bg-muted/40 text-right font-medium tabular-nums", dense)}
                    >
                      {cell(r, null, measure)}
                    </TableCell>
                  ))
                : null}
            </TableRow>
          ))}
          {totals && options.totals !== "top" ? totalRow : null}
        </TableBody>
      </Table>
      {hiddenColumns ? (
        <p className="mt-1.5 text-xs text-muted-foreground">
          {hiddenColumns} more columns aren&apos;t shown; the table view has them all.
        </p>
      ) : null}
      <Pager
        page={current}
        pages={pages}
        size={size}
        total={paging ? null : rowKeys.length}
        shown={pageRows.length}
        onPage={paging ? (page) => paging.onPage(page * size) : setPage}
      />
    </div>
  );
}

/** The pivot view: the axis field down the side, the split across the top. */
export function PivotView({ spec, rows, title, grain, paging }: ChartViewProps) {
  return <PivotTable rows={rows} spec={spec} caption={title} grain={grain} paging={paging} />;
}
