import { validateProtocolSemanticQuery } from "@hypequery/protocol";
import { FILTER_OPERATORS } from "@/lib/filter-operators";

/**
 * Two corrections to a `query_dataset` call before it reaches the executor,
 * each of which used to surface as an error the agent could not act on.
 */

/** The column a grain's time bucket comes back as (Core's planner names it). */
export const GRAIN_OUTPUT = "period";

const names = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const quoted = (values: readonly string[]) => values.map((value) => `\`${value}\``).join(", ");

export type OrderByCheck =
  | { readonly ok: true; readonly orderBy: unknown }
  | { readonly ok: false; readonly message: string };

/**
 * `orderBy` as the executor can run it.
 *
 * Core's planner sorts by the named column as is, so a field the query doesn't
 * select (or group by) reached ClickHouse and failed there as an executor
 * error. With a grain the time dimension isn't selected: its bucket is, as
 * `period`. An agent asking for the time dimension in order means that bucket,
 * so it is sorted by it; any other field the query doesn't select is refused
 * by name, with the fields it could sort by.
 *
 * Without `measures` Core selects every base measure, which this check can't
 * name, so only the time-dimension repair applies then.
 */
export function checkOrderBy(
  input: Record<string, unknown>,
  timeKey: string | undefined,
): OrderByCheck {
  const orderBy = input.orderBy;
  if (!Array.isArray(orderBy)) return { ok: true, orderBy };
  const grain = typeof input.grain === "string";
  const dimensions = names(input.dimensions);
  const measuresGiven = input.measures !== undefined;
  const selected = [...dimensions, ...names(input.measures), ...(grain ? [GRAIN_OUTPUT] : [])];
  const unselected: string[] = [];
  const repaired = orderBy.map((order, index) => {
    if (typeof order !== "object" || order === null || Array.isArray(order)) return order;
    const field = (order as { field?: unknown }).field;
    // A malformed item is left for the envelope to refuse.
    if (typeof field !== "string") return order;
    if (grain && field === timeKey && !dimensions.includes(field)) {
      return { ...order, field: GRAIN_OUTPUT };
    }
    if (measuresGiven && !selected.includes(field)) {
      unselected.push(`orderBy[${index}].field \`${field}\``);
    }
    return order;
  });
  if (unselected.length === 0) return { ok: true, orderBy: repaired };
  const choices =
    selected.length === 0
      ? "Add the field to dimensions or measures first."
      : `Sort by one of: ${quoted(selected)}.`;
  const bucket = grain ? ` With a grain, sort by \`${GRAIN_OUTPUT}\` for the time bucket.` : "";
  return {
    ok: false,
    message: `${unselected.join(", ")} ${
      unselected.length === 1 ? "isn't" : "aren't"
    } in this query's dimensions or measures, so the result can't be sorted by ${
      unselected.length === 1 ? "it" : "them"
    }. ${choices}${bucket}`,
  };
}

/** A protocol path in the caller's terms: `query_dataset`'s flat filters and `grain`. */
function callerPath(path: string): string {
  return path
    .replace(/^\$\.?/, "")
    .replace(/^by\b/, "grain")
    .replace(/\.left\.name\b/g, ".field")
    .replace(/\.right\.value\b/g, ".value")
    .replace(/\.right\b/g, ".value");
}

/**
 * What is wrong with a semantic operation the envelope refused, or null when
 * the operation itself is valid (the refusal was elsewhere in the envelope).
 *
 * The execution contract deliberately drops the protocol's error, which may
 * quote values, so nothing precise reaches its logs. The protocol error's code
 * and path never carry a value, so they are safe to hand back to the caller
 * who sent the query: the path names the argument to fix.
 */
export function describeInvalidOperation(operation: unknown): string | null {
  try {
    validateProtocolSemanticQuery(operation as never, { extension: 2 });
    return null;
  } catch (error) {
    const { code, path } = (error ?? {}) as { code?: unknown; path?: unknown };
    if (typeof code !== "string" || typeof path !== "string") return null;
    const where = callerPath(path);
    if (code === "HQ_EXPRESSION_INVALID_OPERATOR") {
      return (
        `\`${where}\` isn't a filter operator. Use one of: ${quoted(FILTER_OPERATORS)}; ` +
        "get_dataset_schema's filters list the operators each field accepts."
      );
    }
    return (
      `\`${where || "the query"}\` is invalid (${code}). Check it against get_dataset_schema ` +
      "and the query_dataset description, then query again."
    );
  }
}
