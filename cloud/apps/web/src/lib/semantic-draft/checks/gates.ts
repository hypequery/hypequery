import { columnSemanticsIssues } from "./column-semantics-issues";
import { supportedTable } from "./supported-table";
import type { MeasureCheck } from "@hypequery/onboard-engine/measure-checks";
import type { OnboardingResolution } from "@/lib/semantic-draft/issues/issues";
import { heldMeasureIssues } from "./held-measure-issues";
import type { ProtocolDeploymentContractAnyVersion, ProtocolExpression } from "@hypequery/protocol";
import type { ClickHouseConnection } from "@/lib/clickhouse/stored-connection";
import {
  MAX_PROBES,
  SAFE_IDENTIFIER,
  probeMeasures,
  protocolTypeOf,
  resolveFieldColumn,
  type DiscoveredSchema,
  type DiscoveredTable,
} from "@hypequery/onboard-engine/introspection";
import { mergeableStateOf } from "@hypequery/onboard-engine/field-type";
import { findTupleElement, tupleElementOfSource } from "@hypequery/onboard-engine/tuple-elements";
import { ClickHouseConnectionError, queryClickHouse } from "@/lib/clickhouse/test-connection";
import { sourceRowSafetyIssue } from "./source-row-safety";
import { isSafeSource } from "@hypequery/onboard-engine/table-ref";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import { OPERATOR_COLUMN_TYPES, filterOperatorsFor } from "../contract/filter-input";
import { collectProtocolIssues } from "./protocol-issues";
import type { GateId, GateIssue, GateResult } from "./gate-types";
import {
  datasetAllowedFilters,
  isBaseMeasure,
  isDerivedMeasure,
  isTimeMeasure,
} from "@/lib/contracts";

export type { GateId, GateIssue, GateResult } from "./gate-types";

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];
type FieldType = NonNullable<ReturnType<typeof protocolTypeOf>>;

function result(gate: GateId, issues: GateIssue[]): GateResult {
  return { gate, ok: issues.length === 0, issues };
}

/** Gate 1: the contract is a valid protocol deployment contract. Reports every error it can find. */
export function gateProtocol(contract: unknown): GateResult {
  return result("protocol", collectProtocolIssues(contract));
}

const NUMERIC_AGGREGATIONS = new Set(["sum", "avg", "percentile", "stddev", "variance"]);
const TENANT_KEY_TYPES = new Set<FieldType>(["string", "number"]);
const ARG_AGGREGATIONS = new Set(["argMax", "argMin"]);
/** The supported table a dataset reads; undefined for a SQL source, which reads none. */
const sourceTable = (schema: DiscoveredSchema, dataset: Dataset) => {
  const source = tableSourceOf(dataset);
  return source !== undefined && isSafeSource(source) ? supportedTable(schema, source) : undefined;
};

/**
 * The aggregate-state function a merge measure over `field` reads, from its
 * column's `AggregateFunction(fn, …)` type; undefined when it isn't one.
 */
export function mergeStateOf(schema: DiscoveredSchema, dataset: Dataset, field: string) {
  const column = resolveFieldColumn(dataset, field);
  const type = schema.tables
    .find((table) => table.name === dataset.source)
    ?.columns.find((item) => item.name === column)?.type;
  return mergeableStateOf(type ?? "");
}

/**
 * Gate 2: every dataset reads a supported table of the connection's databases,
 * and everything that names a field (dimensions, measures and their filters,
 * filters, the time field, the tenant key, both ends of each relationship)
 * resolves to a supported column with a compatible type. Each problem is
 * reported at the field that has it. SQL sources and SQL measures are not
 * authored in the app (decision 0014 lists no SQL surface), so they are refused,
 * and so is public access, which the app's gateway never serves. The one SQL
 * source the app writes itself, reading a named tuple element, is accepted
 * when the element exists with the dimension's type; dimensions and dataset
 * filters can use it, while measures, keys and the time field stay on columns.
 */
export function gateSchemaReferences(
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
  resolutions?: readonly OnboardingResolution[],
): GateResult {
  const issues: GateIssue[] = heldMeasureIssues(
    contract,
    resolutions ?? [],
    resolutions ? schema : undefined,
  );
  // Like onboarding holds, measured unit findings block publication, not the edits that fix them.
  if (resolutions) issues.push(...columnSemanticsIssues(contract, schema));
  const tables = new Map<string, DiscoveredTable>();
  for (const dataset of contract.datasets) {
    const table = sourceTable(schema, dataset);
    if (table) tables.set(dataset.name, table);
  }

  /** The `column.element` a tuple-element dimension of `dataset` named `field` reads, if it is one. */
  const tupleElementField = (dataset: Dataset, field: string) => {
    const dimension = dataset.dimensions.find((item) => item.name === field);
    return dimension ? tupleElementOfSource(dimension.source, dimension.type) : null;
  };

  /** The protocol type of the column `field` resolves to in `dataset`, or null after reporting why not. */
  const columnType = (dataset: Dataset, field: string, path: string): FieldType | null => {
    const table = tables.get(dataset.name)!;
    if (tupleElementField(dataset, field)) {
      issues.push({
        path,
        message: `"${field}" reads a tuple element; only dimensions and filters can use it.`,
      });
      return null;
    }
    const name = resolveFieldColumn(dataset, field);
    const column =
      name && SAFE_IDENTIFIER.test(name)
        ? table.columns.find((item) => item.name === name && item.supported)
        : undefined;
    if (!column) {
      const state = table.columns.find((item) => item.name === name);
      issues.push({
        path,
        message:
          state && mergeableStateOf(state.type)
            ? `"${field}" stores aggregate states; only a merge measure can read it.`
            : `"${field}" is not a supported column of ${table.name}.`,
      });
      return null;
    }
    return protocolTypeOf(column.type);
  };

  contract.datasets.forEach((dataset: Dataset, d) => {
    const at = `$.datasets[${d}]`;
    const table = tables.get(dataset.name);
    if (!table) {
      const source = tableSourceOf(dataset);
      issues.push({
        path: `${at}.source`,
        message:
          source === undefined
            ? "SQL sources can only be authored in code. Read the dataset from a table."
            : `Unknown or unsupported table "${source}".`,
      });
      return;
    }
    const typeOf = (field: string, path: string) => columnType(dataset, field, path);

    if (dataset.tenant.kind === "required") {
      const type = typeOf(dataset.tenant.field, `${at}.tenant.field`);
      if (type && !TENANT_KEY_TYPES.has(type)) {
        issues.push({
          path: `${at}.tenant.field`,
          message: `The tenant key must be a string or number column, not ${type}.`,
        });
      }
    }

    // The app's gateway always requires a credential or a session, so "public"
    // would only drop the role and scope checks while still asking for one.
    if (dataset.endpoint?.access.kind === "public") {
      issues.push({
        path: `${at}.endpoint.access`,
        message:
          "Datasets built in hypequery can't be public: every request needs a credential. Use authenticated access, with roles or scopes to narrow it.",
      });
    }

    // The endpoint filters on this column directly, not through a dimension.
    const endpointTenant = dataset.endpoint?.tenant;
    if (endpointTenant && endpointTenant.kind !== "not-required" && endpointTenant.column) {
      const table = tables.get(dataset.name)!;
      const name = endpointTenant.column;
      if (
        !SAFE_IDENTIFIER.test(name) ||
        !table.columns.some((c) => c.name === name && c.supported)
      ) {
        issues.push({
          path: `${at}.endpoint.tenant.column`,
          message: `"${name}" is not a supported column of ${table.name}.`,
        });
      }
    }

    dataset.relationships.forEach((relationship, i) => {
      const path = `${at}.relationships[${i}]`;
      const fromType = typeOf(relationship.from, `${path}.from`);
      // A missing target is a protocol error; an unsupported one is reported on its own source.
      const target = contract.datasets.find((item) => item.name === relationship.target);
      if (!target || !tables.has(target.name)) return;
      const toType = columnType(target, relationship.to, `${path}.to`);
      if (fromType && toType && fromType !== toType) {
        issues.push({
          path: `${path}.to`,
          message: `The join keys have different types: ${fromType} and ${toType}.`,
        });
      }
    });

    // Field names are SQL aliases, and ClickHouse reads an alias before a column
    // of the same name: a field named like a tuple column would replace it in
    // every tupleElement that reads it.
    const tupleColumns = new Set(
      dataset.dimensions.flatMap((dimension) => {
        const element = tupleElementOfSource(dimension.source, dimension.type);
        return element ? [element.split(".")[0]!] : [];
      }),
    );
    for (const [kind, items] of [
      ["dimensions", dataset.dimensions],
      ["measures", dataset.measures],
    ] as const) {
      items.forEach((item, i) => {
        if (tupleColumns.has(String(item.name)))
          issues.push({
            path: `${at}.${kind}[${i}].name`,
            message: `"${String(item.name)}" is the name of a tuple column a dimension reads; rename it so queries don't read it in place of that column.`,
          });
      });
    }

    dataset.dimensions.forEach((dimension, i) => {
      const path = `${at}.dimensions[${i}]`;
      const element = tupleElementOfSource(dimension.source, dimension.type);
      if (element) {
        const found = findTupleElement(table.columns, element);
        if (!found)
          issues.push({
            path: `${path}.source`,
            message: `"${element}" is not a tuple element of ${table.name}.`,
          });
        else if (found.type !== dimension.type)
          issues.push({
            path: `${path}.type`,
            message: `Tuple element type is ${found.type}, not ${dimension.type}.`,
          });
        return;
      }
      if (dimension.source.kind !== "column") {
        issues.push({
          path: `${path}.source`,
          message: "SQL sources can only be authored in code. Map the dimension to a column.",
        });
        return;
      }
      const type = typeOf(dimension.source.column, `${path}.source.column`);
      if (type && type !== dimension.type) {
        issues.push({
          path: `${path}.type`,
          message: `Column type is ${type}, not ${dimension.type}.`,
        });
      }
    });

    dataset.measures.forEach((measure, i) => {
      const path = `${at}.measures[${i}]`;
      // A derived measure names only measures of its dataset, which gate 1 checks.
      if ("kind" in measure) return;
      // A merge measure reads a stored state column of its own function.
      if (measure.aggregation === "merge") {
        const state = mergeStateOf(schema, dataset, measure.field);
        if (!state)
          issues.push({
            path: `${path}.field`,
            message: `A merge measure reads a column of stored aggregate states; "${measure.field}" isn't one.`,
          });
        else if (state !== measure.stateFunction)
          issues.push({
            path: `${path}.stateFunction`,
            message: `"${measure.field}" stores ${state} states, so merge it with ${state}.`,
          });
        return;
      }
      const rowSafetyIssue = sourceRowSafetyIssue(
        schema,
        table.name,
        measure.name,
        measure.aggregation,
        measure.field ? resolveFieldColumn(dataset, measure.field) : null,
        Boolean(dataset.rowResolution),
      );
      if (rowSafetyIssue) issues.push({ path, message: rowSafetyIssue });
      if (measure.sql) {
        issues.push({
          path: `${path}.sql`,
          message: "SQL measures can only be authored in code. Aggregate a column instead.",
        });
      }
      const type = typeOf(measure.field, `${path}.field`);
      if (type && NUMERIC_AGGREGATIONS.has(measure.aggregation) && type !== "number") {
        issues.push({
          path: `${path}.field`,
          message: `${measure.aggregation} needs a numeric column.`,
        });
      }
      if (measure.argField !== undefined) typeOf(measure.argField, `${path}.argField`);
      if (ARG_AGGREGATIONS.has(measure.aggregation) && measure.filters.length > 0) {
        // The app's runtime refuses these when it rebuilds the dataset, so every query would fail.
        issues.push({
          path: `${path}.filters`,
          message: `${measure.aggregation} measures cannot have filters.`,
        });
      }
      measure.filters.forEach((filter, f) => {
        issues.push(...measureFilterIssues(filter, `${path}.filters[${f}]`, dataset, typeOf));
      });
    });

    // The allow-list's own key, so an issue's path names the filter on either shape.
    const filtersAt = `${at}.${"allowedFilters" in dataset ? "allowedFilters" : "filters"}`;
    datasetAllowedFilters(dataset).forEach((filter, i) => {
      // A filter on a tuple-element dimension compares that element; its type was checked above.
      const element = dataset.dimensions.find(
        (dimension) =>
          String(dimension.name) === String(filter.field) &&
          tupleElementOfSource(dimension.source, dimension.type),
      );
      const type = element ? element.type : typeOf(filter.field, `${filtersAt}[${i}].field`);
      if (type)
        filter.operators.forEach((operator, o) => {
          if (!filterOperatorsFor(type).includes(operator))
            issues.push({
              path: `${filtersAt}[${i}].operators[${o}]`,
              message: `${operator} is not supported for a ${type} filter.`,
            });
        });
    });

    if (dataset.timeField !== undefined) {
      const type = typeOf(dataset.timeField, `${at}.timeField`);
      if (type && type !== "timestamp") {
        issues.push({
          path: `${at}.timeField`,
          message: "The time field must be a date or time column.",
        });
      }
    }
  });

  return result("schema", issues);
}

/**
 * A measure's fixed filter must be `field <operator> value`, or a null check
 * `field isNull` / `field isNotNull` with no value (RFC 0023): the only shapes
 * the app's runtime rebuilds. The field resolves as the runtime resolves it
 * (a named filter, then a dimension, then a column) to a supported column;
 * the operator must suit the column, and the value must have its type.
 * Dates may be written as strings. A null check suits any column type and,
 * as Core allows for fixed filters, needs no listing in a named filter's
 * operators.
 */
function measureFilterIssues(
  filter: ProtocolExpression,
  path: string,
  dataset: Dataset,
  typeOf: (field: string, path: string) => FieldType | null,
): GateIssue[] {
  if (
    filter.kind !== "comparison" ||
    filter.left.kind !== "reference" ||
    ("right" in filter && filter.right.kind !== "literal")
  ) {
    return [
      {
        path,
        message:
          "A measure filter must compare one field with a value, such as status = 'paid', or check that it is set.",
      },
    ];
  }
  const name: string = filter.left.name;
  const definition = datasetAllowedFilters(dataset).find((item) => item.name === name);
  const field = definition?.field ?? name;
  const type = typeOf(field, `${path}.left`);
  // A null check has no value to type-check and suits any column.
  if (!type || !("right" in filter) || filter.right.kind !== "literal") return [];
  // A relative date range is a query filter only (RFC 0029); a measure's filter is fixed.
  if (filter.operator === "inDateRange")
    return [
      {
        path: `${path}.operator`,
        message: "A measure filter can't use a relative date range. Compare with a fixed value.",
      },
    ];
  const allowed = OPERATOR_COLUMN_TYPES[filter.operator];
  if (allowed && !allowed.includes(type)) {
    return [
      {
        path: `${path}.operator`,
        message: `${filter.operator} needs a ${allowed.join(" or ")} column, not ${type}.`,
      },
    ];
  }
  if (definition && !definition.operators.includes(filter.operator))
    return [
      {
        path: `${path}.operator`,
        message: `Filter ${name} does not allow ${filter.operator}. Keep that operator or update the measure filter first.`,
      },
    ];
  const mismatched = literalTypes(filter.right.value).find(
    (value) => value !== type && !(type === "timestamp" && value === "string"),
  );
  return mismatched
    ? [{ path: `${path}.right`, message: `Compares a ${type} column with a ${mismatched} value.` }]
    : [];
}

/** The field types a filter value can be compared with; null and unrecognised values match anything. */
function literalTypes(value: unknown): FieldType[] {
  if (typeof value === "string") return ["string"];
  if (typeof value === "number") return ["number"];
  if (typeof value === "boolean") return ["boolean"];
  if (Array.isArray(value)) return value.flatMap(literalTypes);
  if (typeof value !== "object" || value === null || !("$hypequery" in value)) return [];
  const tag = (value as { $hypequery: { type?: unknown; values?: unknown } }).$hypequery;
  switch (tag.type) {
    case "integer":
    case "decimal":
      return ["number"];
    case "date":
    case "datetime":
      return ["timestamp"];
    case "array":
    case "tuple":
      return Array.isArray(tag.values) ? tag.values.flatMap(literalTypes) : [];
    default:
      return [];
  }
}

const hasText = (value: string | undefined) => typeof value === "string" && value.trim() !== "";

/**
 * Gate 3: business copy everywhere. Datasets carry no `label` in the protocol,
 * so they need a description; everything else needs label and description.
 * Synonyms enrich discovery but are optional metadata.
 */
export function gateCopy(contract: ProtocolDeploymentContractAnyVersion): GateResult {
  const issues: GateIssue[] = [];
  contract.datasets.forEach((dataset, d) => {
    const at = `$.datasets[${d}]`;
    if (!hasText(dataset.description)) issues.push({ path: at, message: "Missing description." });
    const filtersAt = `${at}.${"allowedFilters" in dataset ? "allowedFilters" : "filters"}`;
    const items = [
      ...dataset.dimensions.map((item, i) => [`${at}.dimensions[${i}]`, item] as const),
      ...dataset.measures.map((item, i) => [`${at}.measures[${i}]`, item] as const),
      // A filter named after its dimension shares that dimension's label and description.
      ...datasetAllowedFilters(dataset).flatMap((item, i) =>
        String(item.name) === String(item.field) &&
        dataset.dimensions.some((dimension) => dimension.name === item.name)
          ? []
          : [[`${filtersAt}[${i}]`, item] as const],
      ),
    ];
    for (const [path, item] of items) {
      if (!hasText(item.label))
        issues.push({ path, message: `"${item.name}" is missing a label.` });
      if (!hasText(item.description)) {
        issues.push({ path, message: `"${item.name}" is missing a description.` });
      }
    }
  });
  return result("copy", issues);
}

/**
 * Gates 1–3, which need no network. Gates 2 and 3 only run on a valid contract.
 * Pass `resolutions` only where onboarding holds apply (review, publish and display);
 * edit paths omit them so a held measure can still be changed or removed.
 */
export function staticGates(
  contract: unknown,
  schema: DiscoveredSchema,
  resolutions?: readonly OnboardingResolution[],
): GateResult[] {
  const protocol = gateProtocol(contract);
  if (!protocol.ok) {
    const blocked = { ok: false, issues: [{ path: "$", message: "Fix the contract first." }] };
    return [protocol, { gate: "schema", ...blocked }, { gate: "copy", ...blocked }];
  }
  const valid = contract as ProtocolDeploymentContractAnyVersion;
  return [protocol, gateSchemaReferences(valid, schema, resolutions), gateCopy(valid)];
}

/**
 * Gate 4: every measure runs against ClickHouse. Run only after gates 1 and 2
 * pass. A derived measure is arithmetic over base measures after aggregation,
 * so it runs exactly when the measures it uses do.
 */
export async function gateExecution(
  creds: ClickHouseConnection,
  contract: ProtocolDeploymentContractAnyVersion,
  measureChecks?: readonly MeasureCheck[],
): Promise<GateResult> {
  let probes: Awaited<ReturnType<typeof probeMeasures>>;
  try {
    probes = await probeMeasures(creds, queryClickHouse, contract);
  } catch (error) {
    const known = error instanceof ClickHouseConnectionError ? error : null;
    return {
      ...result("execution", [
        {
          path: "$",
          message: !known
            ? "Could not reach ClickHouse."
            : known.kind === "access"
              ? `ClickHouse refused access: ${known.message}`
              : `ClickHouse: ${known.message}`,
        },
      ]),
      // Only a connection failure clears up by waiting; access and query errors need a fix.
      ...(!known || known.kind === "connection" ? { unreachable: true } : {}),
      ...(known?.kind === "access" ? { accessDenied: true } : {}),
      ...(measureChecks ? { measureChecks } : {}),
    };
  }
  const statuses = new Map(
    probes.map((probe) => [`${probe.dataset}\n${probe.measure}`, probe.status]),
  );
  const issues: GateIssue[] = [];
  contract.datasets.forEach((dataset, d) => {
    const statusOf = (measure: string) => statuses.get(`${dataset.name}\n${measure}`) ?? "skipped";
    dataset.measures.forEach((measure, i) => {
      const path = `$.datasets[${d}].measures[${i}]`;
      // A derived measure runs its inputs; a window or shift runs the measure it wraps.
      const names = isDerivedMeasure(measure)
        ? measure.uses.map((use) => use.measure)
        : isTimeMeasure(measure)
          ? [measure.measure]
          : [measure.name];
      const runs = names.map(statusOf);
      if (runs.includes("error")) {
        const reason = probes.find(
          (probe) =>
            probe.dataset === dataset.name &&
            names.some((name) => name === probe.measure) &&
            probe.status === "error" &&
            probe.error,
        )?.error;
        const message = !isBaseMeasure(measure)
          ? `Measure "${measure.name}" uses a measure that failed to run on ClickHouse.`
          : `Measure "${measure.name}" failed to run on ClickHouse.`;
        issues.push({
          path,
          message: reason ? `${message} ${reason}` : message,
        });
      } else if (runs.includes("skipped")) {
        issues.push({
          path,
          message: `Measure "${measure.name}" was not checked: only the first ${MAX_PROBES} measures can be checked before publishing. Remove measures to publish.`,
        });
      }
    });
  });
  for (const check of measureChecks ?? []) {
    if (check.outcome !== "failed") continue;
    const datasetIndex = contract.datasets.findIndex((dataset) => dataset.name === check.dataset);
    const dataset = contract.datasets[datasetIndex];
    const measureIndex =
      dataset?.measures.findIndex((measure) => measure.name === check.measure) ?? -1;
    if (datasetIndex < 0 || measureIndex < 0) continue;
    issues.push({
      path: `$.datasets[${datasetIndex}].measures[${measureIndex}]`,
      message: `${check.check}${check.relationship ? ` (${check.relationship})` : ""}: ${check.reason}`,
    });
  }
  const accessDenied = probes.some((probe) => probe.error?.startsWith("Access denied"));
  return {
    ...result("execution", issues),
    ...(accessDenied ? { accessDenied: true } : {}),
    ...(measureChecks ? { measureChecks } : {}),
  };
}

export { supportedTable } from "./supported-table";
