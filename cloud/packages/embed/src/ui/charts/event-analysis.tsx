"use client";
import type { TimeGrain } from "../../format";
import type { Row } from "../../protocol";
import type { EventOperation } from "../dashboard/lib/event-tile";
import { EventFunnelView } from "./event-funnel";
import { RetentionView } from "./retention-heatmap";

/**
 * Draws a funnel or retention result (AN-V3) for its operation: the one view
 * chat answer cards and dashboard tiles share.
 */
export function EventAnalysisView({
  operation,
  rows,
  title,
  height,
}: {
  readonly operation: EventOperation;
  readonly rows: readonly Row[];
  readonly title: string;
  readonly height?: number;
}) {
  if (operation.kind === "funnel")
    return (
      <EventFunnelView
        rows={rows}
        title={title}
        breakdown={operation.breakdown}
        grain={operation.by as TimeGrain | undefined}
        {...(height ? { height } : {})}
      />
    );
  return (
    <RetentionView
      rows={rows}
      title={title}
      breakdown={operation.breakdown}
      grain={operation.grain as TimeGrain}
    />
  );
}

/** Words for a condition list: `eventName = signup`, as the steps read in "How it's calculated". */
function conditionText(where: readonly Record<string, unknown>[]): string {
  return where
    .map((condition) => {
      const left = (condition.left as { name?: unknown } | undefined)?.name;
      const right = (condition.right as { value?: unknown } | undefined)?.value;
      const operator = String(condition.operator ?? condition.kind ?? "");
      if (typeof left !== "string") return operator || "a condition";
      const symbol = operator === "eq" ? "=" : operator === "neq" ? "≠" : operator;
      return right === undefined
        ? `${left} ${symbol}`
        : `${left} ${symbol} ${typeof right === "object" ? JSON.stringify(right) : String(right)}`;
    })
    .join(" and ");
}

/** "How it's calculated" for a funnel or retention, in words. */
export function describeEventOperation(operation: EventOperation): string[] {
  const filters = operation.filters.length
    ? [`Events where ${conditionText(operation.filters)}.`]
    : [];
  const breakdown = operation.breakdown?.length
    ? [`Split by ${operation.breakdown.join(", ")} (largest ${operation.breakdownLimit ?? 25}).`]
    : [];
  const entity = operation.entity ? [`Counts distinct ${operation.entity}.`] : [];
  if (operation.kind === "funnel")
    return [
      `Funnel: ${operation.steps.map((step) => step.name).join(" → ")}, within ${operation.window} of the first step, ${
        operation.order === "any" ? "in any order" : "in order"
      }.`,
      ...operation.steps.map(
        (step, index) => `Step ${index + 1}, ${step.name}: ${conditionText(step.where)}.`,
      ),
      ...(operation.by ? [`Trend by ${operation.by} of each entity's first step.`] : []),
      ...entity,
      ...filters,
      ...breakdown,
    ];
  return [
    `Retention by ${operation.grain} cohort over ${operation.periods} ${operation.grain}${operation.periods === 1 ? "" : "s"}.`,
    `Starts a cohort: ${conditionText(operation.start.where)}.`,
    `Counts as coming back: ${conditionText(operation.return.where)}.`,
    ...entity,
    ...filters,
    ...breakdown,
  ];
}
