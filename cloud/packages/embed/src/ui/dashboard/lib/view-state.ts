import { dateRangeSchema, MAX_GROUP_CONDITIONS, sharedConditionSchema } from "./document";
import {
  isSharedGroup,
  type DateRange,
  type SharedCondition,
  type SharedFilter,
} from "./tile-query";

/**
 * A viewer's own filters on a dashboard. Changing a filter changes
 * only this view, which lives in the URL so a copied link reproduces it; the
 * document's saved filters and date range are the default view.
 *
 * In the URL: `f.<filter>=<operator>:<JSON value>` per filter and
 * `g=<JSON>` per "any of" group, a list of `[filter, operator]` or
 * `[filter, operator, value]`, all in order; `d=<preset>`, `d=<from>..<to>`
 * or `d=all`. With none of them the page shows
 * the default view; otherwise the URL holds the whole view, so `d` is always
 * written and marks it.
 */
export type DashboardViewState = {
  readonly filters: readonly SharedFilter[];
  readonly dateRange: DateRange | null;
};

const MAX_FILTERS = 10;
/** 100 values of 256 characters, JSON-quoted, fit with room to spare. */
const MAX_PARAM_LENGTH = 32_000;
const FILTER_PREFIX = "f.";
const GROUP_KEY = "g";
const DATE_KEY = "d";
const ALL_TIME = "all";
const SINGLE = new Set(["eq", "neq", "gt", "gte", "lt", "lte"]);

export function defaultView(document: {
  readonly filters: readonly SharedFilter[];
  readonly dateRange?: DateRange;
}): DashboardViewState {
  return { filters: document.filters, dateRange: document.dateRange ?? null };
}

/** A filter whose value fits its operator: none, one value, a list, or two bounds. */
function wellFormed(filter: SharedCondition) {
  if (!("value" in filter)) return true;
  const list = Array.isArray(filter.value);
  if (SINGLE.has(filter.operator)) return !list;
  if (!list) return false;
  const count = (filter.value as readonly unknown[]).length;
  return filter.operator === "between" ? count === 2 : count > 0;
}

/** A condition from its parts; "is set" and "is not set" carry no value. */
function condition(name: unknown, operator: unknown, value?: unknown): SharedCondition | null {
  const parsed = sharedConditionSchema.safeParse(
    value === undefined ? { filter: name, operator } : { filter: name, operator, value },
  );
  return parsed.success && wellFormed(parsed.data) ? parsed.data : null;
}

function readFilter(name: string, text: string): SharedCondition | null {
  if (text.length > MAX_PARAM_LENGTH) return null;
  const colon = text.indexOf(":");
  if (colon === -1) return condition(name, text);
  try {
    return condition(name, text.slice(0, colon), JSON.parse(text.slice(colon + 1)));
  } catch {
    return null;
  }
}

/** An "any of" group from `g`; null unless every condition in it reads. */
function readGroup(text: string): SharedFilter | null {
  if (text.length > MAX_PARAM_LENGTH) return null;
  let parts: unknown;
  try {
    parts = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > MAX_GROUP_CONDITIONS)
    return null;
  const any = parts.map((part) =>
    Array.isArray(part) && (part.length === 2 || part.length === 3)
      ? condition(part[0], part[1], part[2])
      : null,
  );
  return any.every((item) => item !== null) ? { any: any as SharedCondition[] } : null;
}

const writeGroup = (any: readonly SharedCondition[]) =>
  JSON.stringify(
    any.map((item) =>
      "value" in item ? [item.filter, item.operator, item.value] : [item.filter, item.operator],
    ),
  );

function readDate(text: string | null): DateRange | null {
  if (!text || text === ALL_TIME) return null;
  const [from, to, ...rest] = text.split("..");
  const parsed = dateRangeSchema.safeParse(
    to !== undefined && rest.length === 0 ? { from, to } : { preset: text },
  );
  return parsed.success ? parsed.data : null;
}

function writeDate(range: DateRange | null) {
  if (!range) return ALL_TIME;
  return "preset" in range ? range.preset : `${range.from}..${range.to}`;
}

const isViewKey = (key: string) =>
  key === DATE_KEY || key === GROUP_KEY || key.startsWith(FILTER_PREFIX);

/** The view a URL describes, or the default when it describes none. Garbage is dropped. */
export function readView(
  params: URLSearchParams,
  defaults: DashboardViewState,
): DashboardViewState {
  if (![...params.keys()].some(isViewKey)) return defaults;
  const filters: SharedFilter[] = [];
  const seen = new Set<string>();
  for (const [key, text] of params) {
    if (filters.length >= MAX_FILTERS) break;
    if (key === GROUP_KEY) {
      const group = readGroup(text);
      if (group) filters.push(group);
      continue;
    }
    if (!key.startsWith(FILTER_PREFIX)) continue;
    const name = key.slice(FILTER_PREFIX.length);
    if (seen.has(name)) continue;
    const filter = readFilter(name, text);
    if (!filter) continue;
    seen.add(name);
    filters.push(filter);
  }
  return { filters, dateRange: readDate(params.get(DATE_KEY)) };
}

/**
 * The URL query for a view, keeping every other parameter. A view equal to
 * the default leaves no trace, so a plain link stays plain.
 */
export function writeView(
  params: URLSearchParams,
  view: DashboardViewState,
  defaults: DashboardViewState,
): string {
  const next = new URLSearchParams();
  for (const [key, value] of params) if (!isViewKey(key)) next.append(key, value);
  if (!sameView(view, defaults)) {
    for (const filter of view.filters.slice(0, MAX_FILTERS))
      if (isSharedGroup(filter)) next.append(GROUP_KEY, writeGroup(filter.any));
      else
        next.append(
          `${FILTER_PREFIX}${filter.filter}`,
          "value" in filter
            ? `${filter.operator}:${JSON.stringify(filter.value)}`
            : filter.operator,
        );
    next.set(DATE_KEY, writeDate(view.dateRange));
  }
  return next.toString();
}

const canonical = (view: DashboardViewState) =>
  JSON.stringify([
    view.filters.map((filter) =>
      isSharedGroup(filter)
        ? ["any", writeGroup(filter.any)]
        : [filter.filter, filter.operator, "value" in filter ? filter.value : null],
    ),
    view.dateRange && writeDate(view.dateRange),
  ]);

/** Whether two views filter the same way. */
export function sameView(a: DashboardViewState, b: DashboardViewState) {
  return canonical(a) === canonical(b);
}

/** Whether a view filters anything at all. */
export function filtersAnything(view: DashboardViewState) {
  return view.filters.length > 0 || view.dateRange !== null;
}
