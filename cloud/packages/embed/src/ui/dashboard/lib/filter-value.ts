import {
  isNullCheck,
  type DashboardFilterOption,
  type SharedCondition,
  type SharedFilterOperator,
  type ValuedFilter,
} from "./tile-query";

/** How a filter's condition reads on its chip ("Region is not APAC"). */
export const OPERATOR_LABELS: Record<SharedFilterOperator, string> = {
  eq: "is",
  neq: "is not",
  in: "is any of",
  notIn: "is none of",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  between: "is between",
  isNotNull: "is set",
  isNull: "is not set",
};

export type Scalar = string | number | boolean | null;

/**
 * What a member typed, as the value a shared filter carries: numbers for
 * number fields, true/false for booleans, a list for `in`/`notIn`, and two
 * bounds for `between`.
 */
export function parseFilterValue(
  option: Pick<DashboardFilterOption, "label" | "type">,
  operator: SharedFilterOperator,
  text: string,
): { ok: true; value: ValuedFilter["value"] } | { ok: false; message: string } {
  // Only lists split on commas, so "Acme, Inc." stays one value.
  const listed = operator === "in" || operator === "notIn" || operator === "between";
  const parts = (listed ? text.split(",") : [text]).map((part) => part.trim()).filter(Boolean);
  const one = (part: string): Scalar | undefined => {
    if (option.type === "number") {
      const number = Number(part);
      return Number.isFinite(number) ? number : undefined;
    }
    if (option.type === "boolean")
      return part === "true" ? true : part === "false" ? false : undefined;
    return part.slice(0, 256);
  };
  const values = parts.map(one);
  if (values.some((value) => value === undefined))
    return {
      ok: false,
      message:
        option.type === "number"
          ? `${option.label} takes numbers.`
          : `${option.label} takes true or false.`,
    };
  const list = values as Scalar[];
  if (list.length === 0) return { ok: false, message: "Enter a value." };
  if (operator === "between")
    return list.length === 2
      ? { ok: true, value: list }
      : { ok: false, message: "Enter two values, separated by a comma." };
  if (listed)
    return list.length > 100
      ? { ok: false, message: "Use at most 100 values." }
      : { ok: true, value: list };
  return { ok: true, value: list[0]! };
}

/**
 * A filter chip as the bar edits it: the values picked so far, which may be
 * none yet (an incomplete chip, which filters nothing).
 */
export type FilterChip = {
  readonly filter: string;
  readonly operator: SharedFilterOperator;
  readonly values: readonly Scalar[];
};

/** The conditions a value list picks for: values within a chip are OR. */
const PICKED: ReadonlySet<SharedFilterOperator> = new Set(["eq", "neq", "in", "notIn"]);
export const picksValues = (operator: SharedFilterOperator) => PICKED.has(operator);

export function chipOf(filter: SharedCondition): FilterChip {
  if (!("value" in filter)) return { filter: filter.filter, operator: filter.operator, values: [] };
  const values = Array.isArray(filter.value)
    ? (filter.value as readonly Scalar[])
    : [filter.value as Scalar];
  return { filter: filter.filter, operator: filter.operator, values };
}

/** A chip filters once it has values, or straight away for "is set" and "is not set". */
export const chipComplete = (chip: FilterChip) =>
  isNullCheck(chip.operator) || chip.values.length > 0;

/** The shared filter a chip applies, or null while it's incomplete. */
export function filterOfChip(chip: FilterChip): SharedCondition | null {
  const { filter, operator, values } = chip;
  if (operator === "isNull" || operator === "isNotNull") return { filter, operator };
  if (values.length === 0) return null;
  if (operator === "in" || operator === "notIn")
    return { filter, operator, value: values.slice(0, 100) };
  if (operator === "between")
    return values.length === 2 ? { filter, operator, value: [...values] } : null;
  return { filter, operator, value: values[0]! };
}

/**
 * The condition that fits a chip's values: "is" becomes "is any of" (and
 * "is not" "is none of") once a second value is picked, when the filter takes lists.
 */
export function fitOperator(
  operator: SharedFilterOperator,
  count: number,
  allowed: readonly SharedFilterOperator[],
): SharedFilterOperator {
  if (count > 1 && operator === "eq" && allowed.includes("in")) return "in";
  if (count > 1 && operator === "neq" && allowed.includes("notIn")) return "notIn";
  return operator;
}

/** Whether a chip takes more than one value: only its list conditions do. */
export function takesMany(
  operator: SharedFilterOperator,
  allowed: readonly SharedFilterOperator[],
) {
  if (operator === "in" || operator === "notIn") return true;
  if (operator === "eq") return allowed.includes("in");
  if (operator === "neq") return allowed.includes("notIn");
  return false;
}

/** A chip with one value added or taken away. */
export function toggleValue(
  chip: FilterChip,
  value: Scalar,
  allowed: readonly SharedFilterOperator[],
): FilterChip {
  const has = chip.values.some((item) => item === value);
  const many = takesMany(chip.operator, allowed);
  const values = has
    ? chip.values.filter((item) => item !== value)
    : many
      ? [...chip.values, value].slice(0, 100)
      : [value];
  return { ...chip, values, operator: fitOperator(chip.operator, values.length, allowed) };
}

/** A chip under another condition, keeping the values that condition can take. */
export function withOperator(chip: FilterChip, operator: SharedFilterOperator): FilterChip {
  if (picksValues(operator) && picksValues(chip.operator)) {
    const many = operator === "in" || operator === "notIn";
    return { ...chip, operator, values: many ? chip.values : chip.values.slice(0, 1) };
  }
  return { ...chip, operator, values: operator === chip.operator ? chip.values : [] };
}

/** A chip's value as it reads: three or more collapse to a count. */
export function chipValueText(chip: FilterChip) {
  const text = (item: Scalar) => (item === null ? "empty" : String(item));
  if (isNullCheck(chip.operator)) return "";
  if (chip.values.length === 0) return "Pick a value";
  if (chip.operator === "between") return chip.values.map(text).join(" – ");
  if (chip.values.length >= 3) return `${chip.values.length} values`;
  return chip.values.map(text).join(", ");
}
