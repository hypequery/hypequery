import type { CSSProperties } from "react";
import { CHART_KINDS } from "../../charts/kinds";
import type { ChartType } from "../../charts/types";
import { Skeleton } from "../skeleton";
import { TableSkeleton } from "../table";
import { CHART_HEIGHT } from "./answer-chart";

/** A faint chart while its query runs, shaped like what is coming (its kind's family). */
export function ChartSkeleton({
  type,
  height = CHART_HEIGHT,
  table,
}: {
  readonly type: ChartType;
  readonly height?: number;
  /** A table's page of rows and its columns, when known: the skeleton takes its size. */
  readonly table?: { readonly rows: number; readonly columns: number };
}) {
  const family = CHART_KINDS[type]?.family ?? "cartesian";
  if (family === "number")
    return (
      <div role="status" aria-label="Running the query" className="space-y-2 py-2">
        <Skeleton className="h-8 w-28" />
        <Skeleton className="h-3 w-20" />
      </div>
    );
  if (family === "table")
    return table ? (
      <TableSkeleton label="Running the query" rows={table.rows} columns={table.columns} pager />
    ) : (
      <TableSkeleton label="Running the query" columns={4} />
    );
  const heights = [38, 62, 48, 80, 56, 70, 44];
  const style: CSSProperties = { height };
  return (
    <div
      role="status"
      aria-label="Running the query"
      className="flex items-end gap-3 border-b border-border pb-px pl-10"
      style={style}
    >
      {family === "cartesian" ? (
        heights.map((bar, index) => (
          <Skeleton
            key={index}
            className="flex-1 rounded-b-none opacity-70"
            style={{ height: `${bar}%` }}
          />
        ))
      ) : (
        <Skeleton className="h-full w-full opacity-70" />
      )}
    </div>
  );
}
