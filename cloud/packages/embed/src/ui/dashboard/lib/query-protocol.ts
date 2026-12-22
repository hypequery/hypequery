import {
  ProtocolExpressionError,
  validateProtocolSemanticQuery,
  type ProtocolExpressionErrorCode,
  type ProtocolExpressionExtension,
} from "@hypequery/protocol";

/**
 * Core's own grammar for the parts of a tile query the app doesn't model in
 * zod (RFC 0026 calculations, `limitBy`, `other`, segments; RFC 0029 logical
 * filters, relative date ranges, `timeKey` and `fill`). The zod schema keeps
 * the envelope; these fields are checked by `validateProtocolSemanticQuery`
 * under the release's expression extension, and its errors are turned into
 * sentences a model or a person can act on.
 */

/** Query fields only expression extension 2 (deployment contract 3) carries. */
export const EXTENSION_2_QUERY_FIELDS = ["calculations", "limitBy", "other", "segments"] as const;
export type Extension2QueryField = (typeof EXTENSION_2_QUERY_FIELDS)[number];

/**
 * What a release's queries may use: the expression extension Core checks
 * them under, and whether the extension 2 fields (calculations, limitBy,
 * other, segments) run on it. The app decides it per release in one place
 * (`queryFeaturesFor` in `lib/analyses/query-features.ts`).
 */
export type QueryFeatures = {
  readonly extension: ProtocolExpressionExtension;
  readonly calculations: boolean;
};

/** What a query is checked against when the release isn't known: the widest grammar. */
export const DEFAULT_QUERY_FEATURES: QueryFeatures = { extension: 2, calculations: true };

/** What a contract 2 release offers instead of each extension 2 field. */
const CONTRACT_2_INSTEAD: Readonly<Record<Extension2QueryField, string>> = {
  calculations: "use transforms (derive, compare or topN) for arithmetic on the result",
  limitBy: "use a topN transform with partitionBy",
  other: "use orderBy and limit for the top N alone",
  segments: "use the filters a segment stands for",
};

export type QueryProtocolIssue = {
  readonly path: (string | number)[];
  readonly message: string;
};

type ProtocolFields = {
  readonly dimensions?: readonly string[] | undefined;
  readonly measures?: readonly string[] | undefined;
  readonly filters?: readonly unknown[] | undefined;
  readonly orderBy?: readonly unknown[] | undefined;
  readonly by?: string | undefined;
  readonly calculations?: readonly unknown[] | undefined;
  readonly limitBy?: unknown;
  readonly other?: unknown;
  readonly segments?: readonly string[] | undefined;
  readonly timeKey?: string | undefined;
  readonly fill?: boolean | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A filter the app has no zod shape for: a logical group, or a relative date range. */
export function isProtocolFilter(filter: unknown): boolean {
  if (!isRecord(filter)) return false;
  return filter.kind === "logical" || filter.operator === "inDateRange";
}

/** Whether the query uses anything only Core's grammar checks. */
export function usesProtocolFields(query: ProtocolFields): boolean {
  return (
    EXTENSION_2_QUERY_FIELDS.some((field) => query[field] !== undefined) ||
    query.timeKey !== undefined ||
    query.fill !== undefined ||
    (query.filters ?? []).some(isProtocolFilter)
  );
}

/**
 * The query Core validates: the new fields, with the shape they refer to
 * (dimensions, measures, grain and order) and only the filters zod doesn't
 * already check, so a stored query whose older parts predate Core's grammar
 * is never refused for them.
 */
function protocolProbe(query: ProtocolFields) {
  const filters = (query.filters ?? []).filter(isProtocolFilter);
  const fields = {
    dimensions: query.dimensions,
    measures: query.measures,
    ...(filters.length ? { filters } : {}),
    orderBy: query.orderBy,
    by: query.by,
    calculations: query.calculations,
    limitBy: query.limitBy,
    other: query.other,
    segments: query.segments,
    timeKey: query.timeKey,
    fill: query.fill,
  };
  return {
    kind: "dataset",
    dataset: "query",
    ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
  };
}

/** `$.calculations[0].compare` → `["calculations", 0, "compare"]`. */
function pathOf(path: string): (string | number)[] {
  return [...path.matchAll(/\.([A-Za-z_$][\w$]*)|\[(\d+)\]/g)].map((match) =>
    match[2] !== undefined ? Number(match[2]) : match[1]!,
  );
}

const CODE_TEXT: Readonly<Record<ProtocolExpressionErrorCode, string>> = {
  HQ_EXPRESSION_TYPE: "Missing, or the wrong type",
  HQ_EXPRESSION_UNKNOWN_FIELD: "Not a field this takes",
  HQ_EXPRESSION_UNKNOWN_KIND: "An unknown kind",
  HQ_EXPRESSION_INVALID_IDENTIFIER: "Not a valid field name",
  HQ_EXPRESSION_INVALID_VALUE: "A value this can't take",
  HQ_EXPRESSION_INVALID_OPERATOR: "An operator this can't take",
  HQ_EXPRESSION_INVALID_ARITY: "The wrong number of operands",
  HQ_EXPRESSION_INVALID_AGGREGATION: "Not a valid aggregation",
  HQ_EXPRESSION_INVALID_QUERY: "Not valid here",
  HQ_EXPRESSION_TOO_DEEP: "Nested too deeply",
  HQ_EXPRESSION_TOO_MANY_NODES: "Too large",
  HQ_EXPRESSION_TOO_MANY_ITEMS: "Too many items",
  HQ_EXPRESSION_UNSAFE_OBJECT: "Not plain JSON",
};

/** What each place usually needs, by its path; the first match wins. */
const HINTS: readonly (readonly [RegExp, string])[] = [
  [
    /^\$\.filters\[\d+\].*\.right$/,
    'inDateRange takes a range such as "last 3 months", "this year" or "year to date"',
  ],
  [
    /^\$\.filters\[\d+\](\.operands\[\d+\]|\.operand)*$/,
    'a filter is a comparison, or {"kind":"logical","operator":"and"|"or","operands":[two or more]} or {"kind":"logical","operator":"not","operand":filter}',
  ],
  [
    /^\$\.filters\[\d+\].*\.operator$/,
    "comparisons use eq, neq, gt, gte, lt, lte, in, notIn, between, like, isNull, isNotNull or inDateRange; groups use and, or, not",
  ],
  [
    /\.where\[\d+\]\.operator$/,
    "inDateRange works only in the query's filters, not inside a calculation",
  ],
  [
    /^\$\.calculations\[\d+\]\.name$/,
    "each name is unique and differs from the query's dimensions, measures and period",
  ],
  [
    /^\$\.calculations\[\d+\]$/,
    'each calculation is {"name": …} plus exactly one of filter, shift, window, formula, compare, rank, share, total, nested',
  ],
  [
    /^\$\.calculations\[\d+\]\.(shift|window|compare)$/,
    "shift, window and compare need `by`, and window takes exactly one of trailing, toDate, cumulative",
  ],
  [
    /\.compare\.measures/,
    "compare measures are measures the query selects, each once, and compare needs `by`",
  ],
  [/\.compare\.to$/, 'to is "previousPeriod" or "previousYear"'],
  [/\.(shift|window)\.measure$/, "a published measure or an earlier filter calculation"],
  [/\.(amount|unit)$/, "amount is a whole number from 1 to 1000; unit is a time grain"],
  [/\.(rank|share|total)\.measure$/, "a measure the query selects, or an earlier calculation"],
  [
    /\.nested\.measure$/,
    "a published measure not over time, or an earlier filter or formula calculation",
  ],
  [/\.nested\.grain/, "one or more distinct dimensions to regroup by, never period"],
  [/\.nested\.then$/, 'then is "sum", "avg", "min" or "max"'],
  [/\.(within|of)\[\d+\]$/, "a dimension the query selects, or period with `by`"],
  [
    /\.formula/,
    'formula is {"op": …, "args": [...]}; args name selected measures or earlier calculations, or numbers',
  ],
  [/\.filter\.where/, "plain comparisons on the dataset's own filters"],
  [/^\$\.limitBy$/, "limitBy needs an orderBy, which decides the rows each group keeps"],
  [/^\$\.limitBy\.by/, "a dimension the query selects, or period with `by`"],
  [/^\$\.limitBy\.n$/, "a whole number of rows per group, at least 1"],
  [/^\$\.other\.dimension$/, "a dimension the query selects"],
  [/^\$\.other\.measure$/, "a measure of the dataset, not a calculation"],
  [/^\$\.other\.n$/, "a whole number from 1 to 1000"],
  [/^\$\.fill$/, "fill needs `by`"],
  [/^\$\.segments\[\d+\]$/, "each segment is named once"],
];

/**
 * A Core validation error as a sentence: what is wrong and usually what it
 * needs. The issue's path says where, as zod issues do.
 */
export function describeProtocolError(error: ProtocolExpressionError): string {
  const hint = HINTS.find(([pattern]) => pattern.test(error.path))?.[1];
  return `${CODE_TEXT[error.code] ?? "Not valid"}${hint ? `: ${hint}` : ""}.`;
}

function contract2Message(field: Extension2QueryField) {
  return `${field} needs a release on deployment contract 3, and this deployment's release is on contract 2: ${CONTRACT_2_INSTEAD[field]}, or publish a release with contract 3 features.`;
}

/**
 * What is wrong with a query's protocol-checked fields for a release, as
 * zod-style issues. Where the release doesn't run the extension 2 fields,
 * they are refused by name first, saying the deployment needs contract 3;
 * the rest is checked under the release's expression extension.
 */
export function queryProtocolIssues(
  query: ProtocolFields,
  features: QueryFeatures = DEFAULT_QUERY_FEATURES,
): QueryProtocolIssue[] {
  const { extension } = features;
  if (!features.calculations) {
    const needs = EXTENSION_2_QUERY_FIELDS.filter((field) => query[field] !== undefined);
    if (needs.length)
      return needs.map((field) => ({ path: [field], message: contract2Message(field) }));
  }
  if (!usesProtocolFields(query)) return [];
  try {
    validateProtocolSemanticQuery(protocolProbe(query), { extension });
    return [];
  } catch (error) {
    if (!(error instanceof ProtocolExpressionError)) throw error;
    return [{ path: pathOf(error.path), message: describeProtocolError(error) }];
  }
}
