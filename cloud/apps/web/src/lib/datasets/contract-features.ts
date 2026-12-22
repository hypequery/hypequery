import type {
  ProtocolExpression,
  ProtocolDatasetShiftMeasure,
  ProtocolDatasetWindowMeasure,
  ProtocolTimeInterval,
} from "@hypequery/protocol";
import {
  datasetGrains,
  datasetSegments,
  datasetTimeKeys,
  isBaseMeasure,
  QUERY_TIME_GRAINS,
  isTimeMeasure,
  type AnyDataset,
  type AnyMeasure,
} from "@/lib/contracts";
import { plural } from "@/lib/text/format";

/**
 * Plain-language descriptions of the deployment contract 3 features (RFC
 * 0015, 0027, 0029) that every surface explaining a model shows the same way:
 * the Data Model, published versions, MCP schema notes and the embed field
 * catalog. Pure, and read only through `@/lib/contracts`, so a contract 2
 * dataset reads as having none of them rather than as broken.
 */

export type TimeMeasure = ProtocolDatasetWindowMeasure | ProtocolDatasetShiftMeasure;

/** What a measure is: an aggregate, a formula over others, or a time measure over one. */
export type MeasureKind = "aggregate" | "derived" | "window" | "shift";

export function measureKind(measure: AnyMeasure): MeasureKind {
  if (isTimeMeasure(measure)) return measure.kind;
  return isBaseMeasure(measure) ? "aggregate" : "derived";
}

/** True for an approximate aggregate, or a measure computed from one (contract 3). */
export function isApproximateMeasure(measure: AnyMeasure): boolean {
  return "approximate" in measure && measure.approximate === true;
}

/** `{ amount: 7, unit: "day" }` → "7 days". */
export function formatInterval(interval: ProtocolTimeInterval): string {
  return plural(interval.amount, interval.unit);
}

const TO_DATE: Record<NonNullable<ProtocolDatasetWindowMeasure["toDate"]>, string> = {
  hour: "Hour to date",
  day: "Day to date",
  week: "Week to date",
  month: "Month to date",
  quarter: "Quarter to date",
  year: "Year to date",
};

/** A time measure's kind in a few words, e.g. "Rolling 7 days" or "Shifted 1 year back". */
export function timeMeasureLabel(measure: TimeMeasure): string {
  if (measure.kind === "shift") return `Shifted ${formatInterval(measure.interval)} back`;
  if (measure.trailing) return `Rolling ${formatInterval(measure.trailing)}`;
  if (measure.toDate) return TO_DATE[measure.toDate];
  return "Cumulative";
}

/** What a time measure computes from the base measure it wraps, as a sentence fragment. */
export function timeMeasureDefinition(measure: TimeMeasure): string {
  const base = String(measure.measure);
  if (measure.kind === "shift") return `${base}, ${formatInterval(measure.interval)} earlier`;
  if (measure.trailing) return `${base} over the trailing ${formatInterval(measure.trailing)}`;
  if (measure.toDate) return `${base}, ${TO_DATE[measure.toDate].toLowerCase()}`;
  return `${base}, running total`;
}

/** Why selecting a time measure needs more than its name. */
export const TIME_MEASURE_NOTE = "Needs a time grain and a bounded time range on the time key.";
/** What an approximate measure trades. */
export const APPROXIMATE_NOTE =
  "Approximate: an estimate that can differ slightly from the exact count.";

/** The measures a measure is computed from: a derived measure's inputs, or a time measure's base. */
export function measureInputs(measure: AnyMeasure): readonly string[] {
  if (isTimeMeasure(measure)) return [String(measure.measure)];
  if ("uses" in measure) return measure.uses.map((use) => String(use.measure));
  return [];
}

/**
 * Every name an expression references, once each in document order, as Core's
 * visibility resolver reads a segment predicate (RFC 0019): a segment is
 * visible only when every one is a visible dimension.
 */
export function expressionReferenceNames(expression: ProtocolExpression): string[] {
  const names = new Set<string>();
  const visit = (node: ProtocolExpression): void => {
    switch (node.kind) {
      case "reference":
        names.add(String(node.name));
        return;
      case "binary":
        visit(node.left);
        visit(node.right);
        return;
      case "comparison":
        visit(node.left);
        if ("right" in node) visit(node.right);
        return;
      case "call":
        node.args.forEach(visit);
        return;
      case "logical":
        if (node.operator === "not") visit(node.operand);
        else node.operands.forEach(visit);
        return;
      case "aggregate":
        names.add(String(node.field));
        if (node.argField) names.add(String(node.argField));
        node.filters?.forEach(visit);
        return;
      default:
        return;
    }
  };
  visit(expression);
  return [...names];
}

/** The time axes a query may name, the default first, as "createdAt (default), shippedAt". */
export function timeKeysText(dataset: AnyDataset): string | null {
  const keys = datasetTimeKeys(dataset);
  if (!keys.length) return null;
  return keys.map((key, index) => (index === 0 ? `${key} (default)` : key)).join(", ");
}

/** The grains a query may bucket by, as "minute, hour, day, …"; null without a time field. */
export function grainsText(dataset: AnyDataset): string | null {
  const grains = datasetGrains(dataset);
  return grains.length ? grains.join(", ") : null;
}

/** An event dataset's declaration (RFC 0027) in words; null when its rows aren't events. */
export function eventsText(dataset: AnyDataset): string | null {
  if (!dataset.events) return null;
  return [
    `${dataset.events.entity} acted`,
    dataset.events.event ? `${dataset.events.event} names the event` : null,
    dataset.timeField ? `timestamp ${dataset.timeField}` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * A dataset's time axes and event declaration on one line, e.g. "Time:
 * createdAt (also shippedAt) · Event dataset: customerId / status". Grains
 * appear only when they differ from the full set. Null when it has neither.
 */
export function datasetTimeSummary(dataset: AnyDataset): string | null {
  const [timeKey, ...alternates] = datasetTimeKeys(dataset);
  const grains = datasetGrains(dataset);
  const partialGrains = grains.length > 0 && grains.length < QUERY_TIME_GRAINS.length;
  const events = dataset.events;
  return (
    [
      timeKey
        ? `Time: ${timeKey}${alternates.length ? ` (also ${alternates.join(", ")})` : ""}`
        : null,
      partialGrains ? `${grains[0]} to ${grains[grains.length - 1]}` : null,
      events ? `Event dataset: ${[events.entity, events.event].filter(Boolean).join(" / ")}` : null,
    ]
      .filter(Boolean)
      .join(" · ") || null
  );
}

/**
 * Short labels for the contract 3 features a dataset uses, e.g. for a
 * published version's dataset line: "1 segment", "2 time measures". Empty on
 * a contract 2 dataset. Time keys and events are in `datasetTimeSummary`.
 */
export function datasetFeatureLabels(dataset: AnyDataset): string[] {
  const measures = dataset.measures as readonly AnyMeasure[];
  const timeMeasures = measures.filter(isTimeMeasure).length;
  const approximate = measures.filter(isApproximateMeasure).length;
  const segments = datasetSegments(dataset).length;
  return [
    segments ? plural(segments, "segment") : null,
    timeMeasures ? plural(timeMeasures, "time measure") : null,
    approximate ? `${approximate} approximate` : null,
  ].filter((label): label is string => label !== null);
}
