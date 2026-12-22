import {
  isApproximateStateFunction,
  type ProtocolDeploymentContractAnyVersion,
  type ProtocolExpression,
} from "@hypequery/protocol";
import { formatExpression, formatValue } from "@/lib/datasets/format";
import { isBaseMeasure, isDerivedMeasure } from "@/lib/contracts";

/**
 * One confidence level per measure (C2), from signals the app already has: its
 * checks, risks in how it is modelled, and whether its name says what it
 * computes. Pure and client-safe; the draft and Published sources build the
 * check signals (`measure-confidence-sources.ts`).
 */

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];
type Measure = Dataset["measures"][number];

export type ConfidenceLevel = "high" | "review-suggested" | "needs-review";

export const CONFIDENCE_LABEL: Record<ConfidenceLevel, string> = {
  high: "High",
  "review-suggested": "Review suggested",
  "needs-review": "Needs review",
};
const RANK: Record<ConfidenceLevel, number> = {
  "needs-review": 0,
  "review-suggested": 1,
  high: 2,
};

/**
 * What a measure's checks say, one signal per cause; a full pass adds none.
 * `failed`: a check disagrees. `blocked`: held for a reason no confirmation
 * clears (an unresolved finding or a failing gate). `unchecked`: no automatic
 * check, or accepted without one. `partial`: passed on a sample or one tenant.
 */
export type CheckSignal = {
  readonly kind: "failed" | "blocked" | "unchecked" | "partial";
  readonly reason: string;
};

export type MeasureConfidence = {
  readonly dataset: string;
  readonly measure: string;
  readonly level: ConfidenceLevel;
  /** Plain sentences, the most serious first. */
  readonly reasons: readonly string[];
  /** A member said it looks right, and the measure hasn't changed since. */
  readonly reviewed?: boolean;
  /** Draft only: false when it is held for a reason a member's "Looks right" can't clear. */
  readonly confirmable?: boolean;
};

// Dates no business event happens on, and numbers that stand for "none": a
// filter on them stands in for a plainer condition (re-test: churned_at >= '1971-01-01').
const SENTINEL_DATE = /^(?:1[0-8]\d\d|19[0-7]\d|0{4}|2[1-9]\d\d|9999)-\d\d-\d\d/;
const SENTINEL_NUMBER = /^(?:-1|9{4,})$/;
const RANGE = new Set(["gt", "gte", "lt", "lte", "eq", "neq"]);

function rawValue(value: unknown): string {
  return formatValue(value).replace(/^'|'$/g, "");
}

function workaround(filter: ProtocolExpression): ProtocolExpression | undefined {
  switch (filter.kind) {
    case "comparison": {
      if (!("right" in filter) || !RANGE.has(filter.operator)) return undefined;
      if (filter.right.kind !== "literal") return undefined;
      const value = rawValue(filter.right.value);
      return SENTINEL_DATE.test(value) || SENTINEL_NUMBER.test(value) ? filter : undefined;
    }
    case "logical":
      return filter.operator === "not"
        ? workaround(filter.operand)
        : filter.operands.map(workaround).find(Boolean);
    default:
      return undefined;
  }
}

/** Not a base aggregate: derived, or a contract 3 window or shift over one. */
const isDerived = (measure: Measure): measure is Exclude<Measure, { aggregation: unknown }> =>
  !isBaseMeasure(measure);

/** Risks in how the measure is modelled, each a plain reason. */
export function modellingRisks(measure: Measure, assumptions: readonly string[] = []): string[] {
  const risks: string[] = [];
  if (isDerived(measure))
    risks.push("Computed from other measures, so it is only as right as they are.");
  else {
    for (const filter of measure.filters) {
      const found = workaround(filter);
      if (found)
        risks.push(
          `Filters on ${formatExpression(found)}, a placeholder value standing in for a plainer condition.`,
        );
    }
    const estimates =
      (measure.aggregation === "merge" &&
        measure.stateFunction &&
        isApproximateStateFunction(measure.stateFunction)) ||
      /\b(?:uniq\w*|approx\w*)\s*\(/i.test(measure.sql?.sql ?? "");
    if (estimates) risks.push("Estimates a distinct count, so totals can be slightly off.");
  }
  for (const claim of assumptions) risks.push(`Rests on an assumption: ${claim}`);
  return risks;
}

// Words in a name that promise a condition, and the column or value words that keep it.
const PROMISES: readonly { word: RegExp; says: string; keeps: readonly string[] }[] = [
  { word: /\bchurn(?:ed|s)?\b/, says: "churned", keeps: ["churn", "cancel"] },
  {
    word: /\bactive\b/,
    says: "active",
    keeps: ["activ", "status", "state", "deleted", "last_seen", "event", "session", "login"],
  },
  { word: /\bpaid\b/, says: "paid", keeps: ["paid", "pay", "status", "state"] },
  {
    word: /\bcancel(?:l)?(?:ed|ations?)\b/,
    says: "cancelled",
    keeps: ["cancel", "status", "state"],
  },
  { word: /\btrial(?:s|ing)?\b/, says: "trial", keeps: ["trial", "status", "state", "plan"] },
  { word: /\brefund(?:ed|s)?\b/, says: "refunded", keeps: ["refund"] },
];

function words(expression: ProtocolExpression): string[] {
  switch (expression.kind) {
    case "reference":
      return [expression.name];
    case "literal":
      return [rawValue(expression.value)];
    case "binary":
      return [...words(expression.left), ...words(expression.right)];
    case "comparison":
      return "right" in expression
        ? [...words(expression.left), ...words(expression.right)]
        : words(expression.left);
    case "call":
      return expression.args.flatMap(words);
    case "logical":
      return expression.operator === "not"
        ? words(expression.operand)
        : expression.operands.flatMap(words);
    case "aggregate":
      return [expression.field, ...(expression.filters ?? []).flatMap(words)];
  }
}

/** Where the name or label promises a condition its definition doesn't apply. */
export function copyRisks(dataset: Dataset, measure: Measure): string[] {
  if (isDerived(measure)) return [];
  const name = `${measure.name} ${measure.label ?? ""}`.replaceAll("_", " ").toLowerCase();
  const defined = [
    measure.field,
    measure.argField ?? "",
    measure.sql?.sql ?? "",
    dataset.name,
    ...measure.filters.flatMap(words),
  ]
    .join(" ")
    .toLowerCase();
  return PROMISES.filter(
    (promise) => promise.word.test(name) && !promise.keeps.some((keep) => defined.includes(keep)),
  ).map(
    (promise) =>
      `Its name says "${promise.says}", but nothing in its definition picks out ${promise.says} rows.`,
  );
}

/** The level and reasons for one measure; any failure or block outranks every risk. */
export function scoreMeasure(input: {
  dataset: Dataset;
  measure: Measure;
  checks: readonly CheckSignal[];
  /** Findings that change this measure's number and are still open. */
  openFindings?: readonly string[];
  assumptions?: readonly string[];
}): Pick<MeasureConfidence, "level" | "reasons"> {
  const severe = [
    ...input.checks
      .filter((signal) => signal.kind === "failed" || signal.kind === "blocked")
      .map((signal) => signal.reason),
    ...(input.openFindings ?? []),
  ];
  const suggested = [
    ...input.checks
      .filter((signal) => signal.kind === "unchecked" || signal.kind === "partial")
      .map((signal) => signal.reason),
    ...modellingRisks(input.measure, input.assumptions),
    ...copyRisks(input.dataset, input.measure),
  ];
  const reasons = [...new Set([...severe, ...suggested])];
  return {
    level: severe.length ? "needs-review" : suggested.length ? "review-suggested" : "high",
    reasons,
  };
}

/** A derived measure is no surer than the measures it uses. */
export function withInputs(
  contract: ProtocolDeploymentContractAnyVersion,
  scores: readonly MeasureConfidence[],
): MeasureConfidence[] {
  const find = (dataset: string, measure: string) =>
    scores.find((item) => item.dataset === dataset && item.measure === measure);
  return scores.map((score) => {
    const measure = contract.datasets
      .find((item) => item.name === score.dataset)
      ?.measures.find((item) => item.name === score.measure);
    if (!measure || !isDerived(measure) || score.level === "needs-review") return score;
    const uses = isDerivedMeasure(measure) ? measure.uses : [{ measure: measure.measure }];
    const failing = uses.find((use) => find(score.dataset, use.measure)?.level === "needs-review");
    return failing
      ? {
          ...score,
          level: "needs-review",
          reasons: [`Uses ${failing.measure}, which needs review.`, ...score.reasons],
        }
      : score;
  });
}

/** Lowest confidence first, then in model order. */
export function byConfidence<T extends Pick<MeasureConfidence, "level">>(items: readonly T[]) {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => RANK[a.item.level] - RANK[b.item.level] || a.index - b.index)
    .map(({ item }) => item);
}

/** Any list of measures, lowest confidence first; a measure without a level sorts as High. */
export function sortedByConfidence<T extends { dataset: string; measure: string }>(
  items: readonly T[],
  levels: readonly MeasureConfidence[] = [],
): T[] {
  const level = (item: T) =>
    levels.find((score) => score.dataset === item.dataset && score.measure === item.measure)
      ?.level ?? "high";
  return byConfidence(items.map((item) => ({ item, level: level(item) }))).map(({ item }) => item);
}

/** The measures the review queue asks about: below High and not yet reviewed as they are. */
export function needsALook(items: readonly MeasureConfidence[]) {
  return byConfidence(items.filter((item) => item.level !== "high" && !item.reviewed));
}
