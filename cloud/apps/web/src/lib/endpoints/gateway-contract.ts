import {
  PROTOCOL_CALCULATION_KINDS,
  validateProtocolSchema,
  type ProtocolSchema,
  type ProtocolDeploymentReleaseTarget,
  type ProtocolDatasetFieldType,
} from "@hypequery/protocol";
import {
  datasetAllowedFilters,
  datasetSegments,
  datasetTimeKeys,
  isTimeMeasure,
  servedGrains,
  type AnyContract,
  type AnyDataset,
  type AnyMeasure,
  type QueryField,
} from "@/lib/contracts";
import {
  CONTRACT3_FEATURE,
  IGNORED_BODY_KEYS,
  QUERY_FIELD_DOCS,
  queryFieldApplies,
} from "./query-fields";
import { plural } from "@/lib/text/format";
import { liveGatewayPath } from "./route-target";

/** 0.4: projects only; `project.environment` is gone and URLs name the project alone. */
export const CLOUD_GATEWAY_CONTRACT_VERSION = "0.4";
export type CloudGatewayCapability = "registry" | "execute";

export interface CloudGatewayRuntimeState {
  readonly status: "no-active-release" | "ready";
  readonly activationRevision?: string;
  readonly releaseIdentity?: string;
}

export interface CloudGatewayMeta {
  readonly contractVersion: typeof CLOUD_GATEWAY_CONTRACT_VERSION;
  readonly mode: "cloud";
  readonly capabilities: readonly CloudGatewayCapability[];
  readonly project: {
    readonly name: string;
  };
  readonly clickhouse: {
    readonly connected: boolean;
  };
  readonly execution: {
    readonly access: "organization-session-or-gateway-credential";
    readonly available: boolean;
    readonly routes: "declared-semantic";
    readonly tenantHeader: "x-hypequery-tenant-id";
  };
  readonly runtime: CloudGatewayRuntimeState;
}

type RuntimeIdentity = {
  readonly activationRevision: string;
  readonly releaseIdentity: string;
};

function runtimeState(snapshot: RuntimeIdentity | undefined): CloudGatewayRuntimeState {
  if (!snapshot) return Object.freeze({ status: "no-active-release" });
  return Object.freeze({
    status: "ready",
    activationRevision: snapshot.activationRevision,
    releaseIdentity: snapshot.releaseIdentity,
  });
}

export function createCloudGatewayMeta(input: {
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly clickHouseConnected: boolean;
  readonly executionAvailable: boolean;
  readonly snapshot?: RuntimeIdentity;
}): CloudGatewayMeta {
  const capabilities: readonly CloudGatewayCapability[] = Object.freeze([
    "registry",
    ...(input.executionAvailable ? ["execute" as const] : []),
  ]);
  return Object.freeze({
    contractVersion: CLOUD_GATEWAY_CONTRACT_VERSION,
    mode: "cloud",
    capabilities,
    project: Object.freeze({ name: input.target.project }),
    clickhouse: Object.freeze({ connected: input.clickHouseConnected }),
    execution: Object.freeze({
      access: "organization-session-or-gateway-credential",
      available: input.executionAvailable,
      routes: "declared-semantic",
      tenantHeader: "x-hypequery-tenant-id",
    }),
    runtime: runtimeState(input.snapshot),
  });
}

type DatasetContract = AnyDataset;

function enumSchema(values: readonly string[], description: string): ProtocolSchema {
  return validateProtocolSchema({
    kind: "enum",
    values: [...values],
    description,
  });
}

function arraySchema(
  items: ProtocolSchema,
  description: string,
  maxItems?: number,
): ProtocolSchema {
  return validateProtocolSchema({
    kind: "array",
    items,
    description,
    ...(maxItems === undefined ? {} : { maxItems }),
  });
}

const object = (
  properties: Record<string, ProtocolSchema>,
  required: readonly string[],
  description?: string,
): ProtocolSchema =>
  validateProtocolSchema({
    kind: "object",
    properties,
    required: [...required],
    unknownProperties: "reject",
    ...(description ? { description } : {}),
  });

const ANY_NODE = validateProtocolSchema({
  kind: "any",
  description: "A filter in either form, so groups nest.",
});
const POSITIVE = validateProtocolSchema({ kind: "integer", minimum: 1 });

/** A field filter as `{field, operator, value}`, one variant per declared filter. */
function comparisonVariant(
  name: string,
  label: string,
  description: string | undefined,
  operators: readonly string[],
) {
  return object(
    {
      field: { kind: "literal", value: name, description },
      operator: enumSchema(operators, `Operators supported by ${label}.`),
      value: { kind: "any", description: `Value to compare with ${label}.` },
    },
    ["field", "operator", "value"],
  );
}

/**
 * The filters a dataset accepts, in both forms the gateway reads: a flat
 * `{field, operator, value}` comparison per declared filter (plus
 * `inDateRange` on a time key that takes a half-open range), or a protocol
 * expression, which also nests conditions with `and`, `or` and `not`. Read
 * from the allow-list on either contract version.
 */
function datasetFilterSchema(dataset: DatasetContract): ProtocolSchema {
  const timeKeys = new Set(datasetTimeKeys(dataset).map(String));
  const variants: ProtocolSchema[] = [];
  for (const filter of datasetAllowedFilters(dataset)) {
    variants.push(
      comparisonVariant(
        filter.name,
        filter.label ?? filter.name,
        filter.label ?? filter.description,
        filter.operators,
      ),
    );
  }
  for (const filter of datasetAllowedFilters(dataset)) {
    // A relative range resolves to `gte` and `lt` bounds on a time axis (RFC 0029).
    if (!timeKeys.has(String(filter.field))) continue;
    if (!filter.operators.includes("gte") || !filter.operators.includes("lt")) continue;
    variants.push(
      object(
        {
          field: { kind: "literal", value: filter.name, description: filter.label },
          operator: { kind: "literal", value: "inDateRange" },
          value: {
            kind: "string",
            minLength: 1,
            description: "A relative range: today, last 30 days, this month or month to date.",
          },
        },
        ["field", "operator", "value"],
      ),
    );
  }
  variants.push(
    object(
      {
        kind: { kind: "literal", value: "comparison" },
        operator: enumSchema(
          [
            ...new Set([
              ...datasetAllowedFilters(dataset).flatMap((filter) => filter.operators),
              "inDateRange",
            ]),
          ],
          "A comparison operator the filter allows.",
        ),
        left: { kind: "any", description: "A reference to an allowed filter: {kind, name}." },
        right: { kind: "any", description: "A literal value: {kind, value}." },
      },
      ["kind", "operator", "left"],
      "A protocol comparison expression.",
    ),
    object(
      {
        kind: { kind: "literal", value: "logical" },
        operator: enumSchema(["and", "or", "not"], "How the conditions combine."),
        operands: validateProtocolSchema({ kind: "array", items: ANY_NODE, minItems: 2 }),
        operand: ANY_NODE,
      },
      ["kind", "operator"],
      "Conditions combined with and or or (operands), or negated with not (operand).",
    ),
  );
  return validateProtocolSchema({ kind: "union", variants });
}

/** Calculation kinds that move along the time axis, so need a time key and `by`. */
const TIME_CALCULATIONS = new Set(["shift", "window", "compare"]);

/**
 * RFC 0026 query-scoped calculations over the dataset's measures, one variant
 * per kind; the time-based kinds only where the dataset has a time key.
 */
function calculationSchema(
  measures: readonly string[],
  grains: readonly string[],
  dimensions: readonly string[],
) {
  const measure = enumSchema(measures, "A measure of this dataset.");
  // Built only for the time-based kinds, which a dataset without grains doesn't offer.
  const unit = () => enumSchema(grains, "A time unit.");
  const interval = () => object({ amount: POSITIVE, unit: unit() }, ["amount", "unit"]);
  const name = validateProtocolSchema({
    kind: "string",
    minLength: 1,
    description: "The output column's name.",
  });
  const fields = (kind: string, body: ProtocolSchema) =>
    object({ name, [kind]: body }, ["name", kind]);
  const byKind: Record<(typeof PROTOCOL_CALCULATION_KINDS)[number], () => ProtocolSchema> = {
    filter: () =>
      fields(
        "filter",
        object(
          {
            measure,
            where: validateProtocolSchema({ kind: "array", items: ANY_NODE, minItems: 1 }),
          },
          ["measure", "where"],
        ),
      ),
    shift: () =>
      fields(
        "shift",
        object({ measure, amount: POSITIVE, unit: unit() }, ["measure", "amount", "unit"]),
      ),
    window: () =>
      fields(
        "window",
        validateProtocolSchema({
          kind: "union",
          variants: [
            object({ measure, trailing: interval() }, ["measure", "trailing"]),
            object(
              {
                measure,
                toDate: enumSchema(
                  grains.filter((grain) => grain !== "minute"),
                  "The period to date.",
                ),
              },
              ["measure", "toDate"],
            ),
            object({ measure, cumulative: { kind: "literal", value: true } }, [
              "measure",
              "cumulative",
            ]),
          ],
        }),
      ),
    formula: () =>
      fields(
        "formula",
        object(
          {
            op: enumSchema(
              [
                "add",
                "subtract",
                "multiply",
                "divide",
                "nullIfZero",
                "coalesce",
                "round",
                "floor",
                "ceil",
                "percentChange",
              ],
              "The formula's operator.",
            ),
            args: validateProtocolSchema({
              kind: "array",
              items: {
                kind: "any",
                description: "A measure or calculation name, a number, or a node.",
              },
            }),
          },
          ["op", "args"],
        ),
      ),
    compare: () =>
      fields(
        "compare",
        object(
          {
            to: enumSchema(["previousPeriod", "previousYear"], "The period to compare with."),
            measures: arraySchema(measure, "Measures to compare."),
          },
          ["to", "measures"],
        ),
      ),
    rank: () =>
      fields(
        "rank",
        object(
          {
            measure,
            within: arraySchema({ kind: "string" }, "Selected dimensions to rank within."),
            direction: enumSchema(["asc", "desc"], "Rank 1 is the highest value by default."),
          },
          ["measure"],
        ),
      ),
    share: () =>
      fields(
        "share",
        object(
          {
            measure,
            of: arraySchema({ kind: "string" }, "The grain the denominator keeps."),
          },
          ["measure"],
        ),
      ),
    total: () =>
      fields(
        "total",
        object(
          {
            measure,
            of: arraySchema(
              { kind: "string" },
              "The grain the total keeps; none is the grand total.",
            ),
          },
          ["measure"],
        ),
      ),
    // Built only where the dataset has dimensions to regroup by, as Core's own schema.
    nested: () =>
      fields(
        "nested",
        object(
          {
            measure,
            grain: validateProtocolSchema({
              kind: "array",
              items: enumSchema(dimensions, "A dimension to regroup by."),
              minItems: 1,
              description: "Dimensions the measure is evaluated per, beside the selected ones.",
            }),
            then: enumSchema(["sum", "avg", "min", "max"], "How the per-group values combine."),
          },
          ["measure", "grain", "then"],
        ),
      ),
  };
  return validateProtocolSchema({
    kind: "union",
    variants: PROTOCOL_CALCULATION_KINDS.filter(
      (kind) =>
        (grains.length > 0 || !TIME_CALCULATIONS.has(kind)) &&
        (dimensions.length > 0 || kind !== "nested"),
    ).map((kind) => byKind[kind]()),
  });
}

/** A condition on a selected measure, applied after grouping: one variant per value shape. */
function datasetHavingSchema(measures: readonly string[]): ProtocolSchema {
  const condition = (operators: readonly string[], value: ProtocolSchema): ProtocolSchema =>
    validateProtocolSchema({
      kind: "object",
      properties: {
        measure: enumSchema(measures, "A selected measure."),
        operator: enumSchema(operators, "How the measure's value is compared."),
        value,
      },
      required: ["measure", "operator", "value"],
      unknownProperties: "reject",
    });
  const number = validateProtocolSchema({ kind: "number" });
  return validateProtocolSchema({
    kind: "union",
    variants: [
      condition(["eq", "neq", "gt", "gte", "lt", "lte"], {
        kind: "number",
        description: "Value to compare the measure with.",
      }),
      condition(["between"], {
        kind: "array",
        items: number,
        minItems: 2,
        maxItems: 2,
        description: "Inclusive [from, to] bounds.",
      }),
      condition(["in", "notIn"], {
        kind: "array",
        items: number,
        minItems: 1,
        description: "Values to match.",
      }),
    ],
  });
}

/** Window and shift measures, named in the measures field's description. */
function measuresDescription(dataset: DatasetContract): string {
  const timeMeasures = (dataset.measures as readonly AnyMeasure[])
    .filter(isTimeMeasure)
    .map((measure) => measure.name);
  if (!timeMeasures.length) return QUERY_FIELD_DOCS.measures.summary;
  const one = timeMeasures.length === 1;
  return (
    `${QUERY_FIELD_DOCS.measures.summary} ${timeMeasures.join(", ")} ` +
    `${one ? "is a window or shift measure" : "are window or shift measures"} ` +
    `(a ${CONTRACT3_FEATURE}): select ${one ? "it" : "them"} with by and a bounded time ` +
    "range on the time key."
  );
}

/**
 * A dataset endpoint's request body: each field REST serves (the `openApi`
 * column of the served-capabilities table) that this dataset has a subject
 * for, so a contract 2 and a contract 3 release document the same fields
 * except where the dataset itself differs.
 */
function datasetInputSchema(dataset: DatasetContract): ProtocolSchema {
  const offers = (field: QueryField) => queryFieldApplies(dataset, field);
  const dimensions = dataset.dimensions
    .filter((dimension) => dimension.groupable)
    .map((dimension) => dimension.name);
  const measures = dataset.measures.map((measure) => measure.name);
  const filters = datasetAllowedFilters(dataset);
  const grains = servedGrains("openApi", dataset);
  const properties: Record<string, ProtocolSchema> = {};

  if (offers("dimensions") && dimensions.length > 0) {
    properties.dimensions = arraySchema(
      enumSchema(dimensions, "A dimension available for grouping."),
      QUERY_FIELD_DOCS.dimensions.summary,
      dataset.limits?.maxDimensions,
    );
  }
  if (offers("measures") && measures.length > 0) {
    properties.measures = arraySchema(
      enumSchema(measures, "A measure available for aggregation."),
      measuresDescription(dataset),
      dataset.limits?.maxMeasures,
    );
  }
  if (offers("filters") && filters.length > 0) {
    properties.filters = arraySchema(
      datasetFilterSchema(dataset),
      QUERY_FIELD_DOCS.filters.summary,
      dataset.limits?.maxFilters,
    );
  }
  if (offers("segments")) {
    properties.segments = arraySchema(
      enumSchema(
        datasetSegments(dataset).map((segment) => String(segment.name)),
        "A segment this dataset declares.",
      ),
      `${QUERY_FIELD_DOCS.segments.summary} Segments are a ${CONTRACT3_FEATURE}.`,
    );
  }
  if (offers("having") && measures.length > 0) {
    properties.having = arraySchema(datasetHavingSchema(measures), QUERY_FIELD_DOCS.having.summary);
  }
  if (offers("calculations") && measures.length > 0) {
    properties.calculations = arraySchema(
      calculationSchema(measures, grains, dimensions),
      QUERY_FIELD_DOCS.calculations.summary,
    );
  }
  if (offers("limitBy") && measures.length > 0) {
    properties.limitBy = object(
      {
        n: POSITIVE,
        by: arraySchema({ kind: "string" }, "Selected dimensions, or period, to group by."),
      },
      ["n", "by"],
      QUERY_FIELD_DOCS.limitBy.summary,
    );
  }
  if (offers("other") && measures.length > 0 && dimensions.length > 0) {
    properties.other = object(
      {
        dimension: enumSchema(dimensions, "A selected dimension."),
        n: POSITIVE,
        measure: enumSchema(measures, "The measure that ranks its values."),
        label: { kind: "string", description: 'The remainder row\'s value; "Other" by default.' },
      },
      ["dimension", "n", "measure"],
      QUERY_FIELD_DOCS.other.summary,
    );
  }

  const orderableFields = [...dimensions, ...measures];
  if (offers("orderBy") && orderableFields.length > 0) {
    properties.orderBy = validateProtocolSchema({
      kind: "array",
      description: QUERY_FIELD_DOCS.orderBy.summary,
      items: {
        kind: "object",
        properties: {
          field: enumSchema(orderableFields, "A selected dimension or measure."),
          direction: enumSchema(["asc", "desc"], "Sort direction."),
        },
        required: ["field", "direction"],
        unknownProperties: "reject",
      },
    });
  }
  if (offers("limit")) {
    properties.limit = validateProtocolSchema({
      kind: "integer",
      minimum: 1,
      maximum: dataset.endpoint?.maxLimit ?? dataset.limits?.maxResultSize,
      description: QUERY_FIELD_DOCS.limit.summary,
    });
  }
  if (offers("offset")) {
    properties.offset = validateProtocolSchema({
      kind: "integer",
      minimum: 0,
      description: QUERY_FIELD_DOCS.offset.summary,
    });
  }
  if (offers("by") && grains.length > 0) {
    properties.by = enumSchema(grains, `Time grain applied to ${dataset.timeField}.`);
  }
  if (offers("timeKey")) {
    properties.timeKey = enumSchema(
      datasetTimeKeys(dataset).map(String),
      `${QUERY_FIELD_DOCS.timeKey.summary} Defaults to ${dataset.timeField}; ` +
        `alternate time keys are a ${CONTRACT3_FEATURE}.`,
    );
  }
  if (offers("fill")) {
    properties.fill = validateProtocolSchema({
      kind: "boolean",
      description: QUERY_FIELD_DOCS.fill.summary,
    });
  }
  if (offers("timezone")) {
    properties.timezone = validateProtocolSchema({
      kind: "string",
      minLength: 1,
      description: QUERY_FIELD_DOCS.timezone.summary,
    });
  }
  if (offers("includeMeta")) {
    properties.includeMeta = validateProtocolSchema({
      kind: "boolean",
      description: QUERY_FIELD_DOCS.includeMeta.summary,
    });
  }

  return validateProtocolSchema({
    kind: "object",
    properties,
    required: [],
    unknownProperties: "reject",
    description:
      `Semantic query options for the ${dataset.name} dataset. Any other key is refused by ` +
      `name, except ${IGNORED_BODY_KEYS.join(" and ")}, which are ignored: the tenant and ` +
      "credential come from the request's headers.",
  });
}

function datasetOutputSchema(): ProtocolSchema {
  const valueSchema = validateProtocolSchema({
    kind: "union",
    variants: [{ kind: "string" }, { kind: "number" }, { kind: "boolean" }, { kind: "null" }],
  });
  return validateProtocolSchema({
    kind: "object",
    properties: {
      data: {
        kind: "array",
        items: { kind: "record", values: valueSchema },
        description: "Rows returned by the semantic query.",
      },
      meta: validateProtocolSchema({
        kind: "object",
        properties: {
          rowCount: { kind: "integer", minimum: 0 },
          pagination: {
            kind: "object",
            properties: {
              limit: { kind: "integer", minimum: 1 },
              offset: { kind: "integer", minimum: 0 },
              hasMore: { kind: "boolean" },
            },
            required: ["limit", "offset", "hasMore"],
            unknownProperties: "reject",
          },
        },
        required: ["rowCount"],
        unknownProperties: "reject",
        description: "Row count and optional pagination details.",
      }),
    },
    required: ["data"],
    unknownProperties: "reject",
  });
}

function datasetRegistryEndpoint(dataset: DatasetContract, executionAvailable: boolean) {
  const endpoint = dataset.endpoint!;
  const access = endpoint.access;
  const requiresGatewayCredential =
    access.kind === "authenticated" || endpoint.tenant.kind !== "not-required";
  return Object.freeze({
    key: `dataset:${dataset.name}`,
    name: dataset.name,
    summary: `Query the ${dataset.name} dataset`,
    description: `Select from ${dataset.dimensions.length} dimensions, ${dataset.measures.length} measures, and ${datasetAllowedFilters(dataset).length} filters declared by this dataset${
      datasetSegments(dataset).length
        ? `, with ${plural(datasetSegments(dataset).length, "segment")}`
        : ""
    }.`,
    path: endpoint.path!,
    method: "POST" as const,
    tags: Object.freeze(["datasets"]),
    hasInput: true,
    hasTenant: endpoint.tenant.kind !== "not-required",
    requiresAuth: access.kind === "authenticated",
    ...(access.kind === "authenticated"
      ? {
          requiredRoles: Object.freeze([...access.roles]),
          requiredScopes: Object.freeze([...access.scopes]),
        }
      : {}),
    visibility: access.kind === "public" ? ("public" as const) : ("private" as const),
    executable: executionAvailable,
    ...(executionAvailable ? {} : { unavailable: "execution-unavailable" as const }),
    requiresGatewayCredential,
    responseFields: Object.freeze([
      ...dataset.dimensions
        .filter((dimension) => dimension.groupable)
        .map((dimension) => Object.freeze({ name: dimension.name, type: dimension.type })),
      ...dataset.measures.map((measure) =>
        Object.freeze({ name: measure.name, type: "scalar" as const }),
      ),
    ]) as readonly { readonly name: string; readonly type: ProtocolDatasetFieldType | "scalar" }[],
    inputSchema: datasetInputSchema(dataset),
    outputSchema: datasetOutputSchema(),
  });
}

export function createCloudGatewayRegistry(input: {
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly deployment?: AnyContract;
  readonly executionAvailable: boolean;
}) {
  const endpoints = input.deployment
    ? Object.freeze(
        input.deployment.datasets
          .filter((dataset) => dataset.endpoint?.path !== undefined)
          .map((dataset) => datasetRegistryEndpoint(dataset, input.executionAvailable)),
      )
    : Object.freeze([]);
  return Object.freeze({
    basePath: `${liveGatewayPath(input.target.project)}/execute`,
    endpoints,
    total: endpoints.length,
  });
}

export type CloudGatewayRegistry = ReturnType<typeof createCloudGatewayRegistry>;
export type CloudGatewayRegistryEndpoint = CloudGatewayRegistry["endpoints"][number];

/**
 * Protocol contracts are hardened with null-prototype records. Convert them
 * to plain JSON records before crossing a React Server Component boundary.
 */
export function serializeCloudGatewayRegistry(
  registry: CloudGatewayRegistry,
): CloudGatewayRegistry {
  return JSON.parse(JSON.stringify(registry)) as CloudGatewayRegistry;
}
