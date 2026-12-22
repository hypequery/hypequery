import {
  datasetAlternateTimeFields,
  datasetSegments,
  datasetTimeKeys,
  queryFieldsFor,
  type AnyDataset,
  type QueryField,
} from "@/lib/contracts";

/**
 * How the REST docs (gateway registry, hosted endpoints) and the API explorer
 * describe each query field of a hosted dataset endpoint.
 *
 * Which fields are documented is not decided here: it is the `openApi` column
 * of `lib/contracts/served-capabilities`, which matches REST. This only words
 * them, keyed by `QueryField` so a field Core adds needs a description, and
 * says which dataset each applies to: segments only where the dataset declares
 * some, the time fields only where it has a time key, `timeKey` only beside an
 * alternate. Every served field runs on either contract version.
 *
 * Contract 3 is a property of the dataset, not of a query field: segment
 * definitions, window and shift measures, approximate measures and alternate
 * time keys. `contract3` marks the fields whose use depends on one of those.
 */
type QueryFieldDoc = {
  readonly summary: string;
  readonly appliesTo?: "segments" | "time" | "alternate-time-keys";
  /** Only meaningful on a dataset with a contract 3 feature. */
  readonly contract3?: true;
};

/** How the docs name what makes a dataset contract 3. */
export const CONTRACT3_FEATURE = "contract 3 dataset feature";

/**
 * Body keys REST accepts that are not query fields, and ignores: the tenant
 * and credential come from the authenticated request. Any other key is
 * refused by name (`lib/gateway/request-fields`).
 */
export const IGNORED_BODY_KEYS = ["tenantId", "token"] as const;

export const QUERY_FIELD_DOCS = {
  kind: { summary: "Always a dataset query; set by the endpoint." },
  dataset: { summary: "The dataset the endpoint serves." },
  dimensions: { summary: "Dimensions to group the result by." },
  measures: { summary: "Measures to calculate." },
  filters: {
    summary:
      "Row filters, AND-combined: {field, operator, value} comparisons, or protocol " +
      "expressions, which also combine conditions with and, or and not. A time key also " +
      "takes inDateRange with a relative range such as 'last 30 days'.",
  },
  segments: {
    summary: "Named segments this dataset declares, AND-combined with the filters.",
    appliesTo: "segments",
    contract3: true,
  },
  having: { summary: "Conditions on selected measures, applied after grouping." },
  calculations: {
    summary:
      "Query-scoped calculations over the selected measures: filter, shift, window, formula, " +
      "compare, rank, share, total and nested.",
  },
  limitBy: { summary: "Keep the first n rows of each group, in orderBy order." },
  other: {
    summary: "Keep a dimension's top n values by a measure and group the rest as one row.",
  },
  orderBy: { summary: "Fields used to order the result." },
  limit: { summary: "Maximum rows to return." },
  offset: { summary: "Rows to skip before returning results." },
  by: { summary: "Time grain to bucket the time key by.", appliesTo: "time" },
  timeKey: {
    summary: "The time axis for by, fill and time measures; the default time key when omitted.",
    appliesTo: "alternate-time-keys",
    contract3: true,
  },
  timezone: {
    summary: "IANA timezone for time buckets and time-filter bounds; UTC when omitted.",
  },
  fill: {
    summary: "Return every period of the bounded time range, filling empty ones. Needs by.",
    appliesTo: "time",
  },
  includeMeta: { summary: "Include timing, pagination, and cache metadata." },
} as const satisfies Record<QueryField, QueryFieldDoc>;

/** The fields the REST docs describe: what REST serves from a caller's body. */
export const DOCUMENTED_QUERY_FIELDS: readonly QueryField[] = queryFieldsFor("openApi", "serve");

/** Whether the docs offer `field` on this dataset: REST serves it and the dataset has its subject. */
export function queryFieldApplies(dataset: AnyDataset, field: QueryField): boolean {
  if (!DOCUMENTED_QUERY_FIELDS.includes(field)) return false;
  const doc: QueryFieldDoc = QUERY_FIELD_DOCS[field];
  switch (doc.appliesTo) {
    case "segments":
      return datasetSegments(dataset).length > 0;
    case "time":
      return datasetTimeKeys(dataset).length > 0;
    case "alternate-time-keys":
      return datasetAlternateTimeFields(dataset).length > 0;
    default:
      return true;
  }
}

export type DatasetQueryFieldDoc = {
  readonly name: QueryField;
  readonly summary: string;
  /** Present because the dataset uses a contract 3 feature (segments, alternate time keys). */
  readonly contract3: boolean;
};

/** The body fields a dataset's endpoint accepts, in table order. */
export function datasetQueryFields(dataset: AnyDataset): DatasetQueryFieldDoc[] {
  return DOCUMENTED_QUERY_FIELDS.filter((field) => queryFieldApplies(dataset, field)).map(
    (field) => {
      const doc: QueryFieldDoc = QUERY_FIELD_DOCS[field];
      return { name: field, summary: doc.summary, contract3: doc.contract3 === true };
    },
  );
}
