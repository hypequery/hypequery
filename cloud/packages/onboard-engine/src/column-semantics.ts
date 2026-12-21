import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { BaseMeasure } from "./contract-versions";
import { measureCheckFingerprint } from "./measure-checks";
import {
  resolveFieldColumn,
  type DiscoveredColumn,
  type DiscoveredSchema,
  type DiscoveredTable,
} from "./introspection";
import { recentSampleScope } from "./bounded-sample";
import {
  COLUMN_SEMANTICS_LIMITS,
  type ColumnSemantics,
  type Dataset,
  type SemanticObservation,
  type UnitBinding,
} from "./column-semantics-types";
import { privateColumn, unitRole, statusRole, columnRoleHints } from "./column-roles";
import {
  enumLabels,
  groupingSql,
  variants,
  parseGroups,
  parseTenantCurrency,
  tenantCurrencySql,
} from "./column-semantics-sql";
import {
  additivityOf,
  boundUnit,
  observedReason,
  snapshotColumns,
  unsampled,
} from "./column-semantics-reasons";
import { currencyColumn, tenantKeyColumn } from "./currency-columns";
import { tenantScoped } from "./measure-check-tenants";
import { tableSourceOf } from "./table-source";
export * from "./column-semantics-types";
export { columnRoleHints } from "./column-roles";

type Job = {
  dataset?: Dataset;
  measure?: BaseMeasure;
  check: SemanticObservation["check"];
  /** T1 only: the tenant key column the dataset is filtered on. */
  tenant?: string;
};

/** Sampled facts can expose counterexamples, but agreement never verifies full-table additivity or business status meanings. */
export async function runColumnSemantics(
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
  tables: readonly string[],
  query: (sql: string) => Promise<string>,
  now = () => Date.now(),
  unitBindings: readonly UnitBinding[] = [],
): Promise<ColumnSemantics> {
  const selected = schema.tables.filter((table) => tables.includes(table.name) && table.supported);
  const allRoles = selected.flatMap((table) => columnRoleHints(table, contract));
  const report: ColumnSemantics = {
    fingerprint: measureCheckFingerprint(contract, schema),
    sourceFingerprint: measureCheckFingerprint({ ...contract, datasets: [] }, schema),
    unitBindings: [...unitBindings],
    checkedAt: new Date(now()).toISOString(),
    tables: selected.map((table) => table.name),
    roles: allRoles.slice(0, COLUMN_SEMANTICS_LIMITS.columns),
    unprofiledColumns: Math.max(0, allRoles.length - COLUMN_SEMANTICS_LIMITS.columns),
    unprofiledChecks: 0,
    observations: [],
    additivity: contract.datasets
      .filter((dataset) => tables.includes(tableSourceOf(dataset) ?? ""))
      .flatMap((dataset) =>
        dataset.measures.map((measure) => ({
          dataset: String(dataset.name),
          measure: String(measure.name),
          ...additivityOf(
            measure,
            !("kind" in measure) &&
              snapshotColumns(schema, tableSourceOf(dataset) ?? "").has(
                resolveFieldColumn(dataset, measure.field) ?? "",
              ),
          ),
        })),
      ),
    queries: 0,
  };
  const started = now();

  /** Runs one check within the budget, or records why it didn't run. */
  async function run(table: DiscoveredTable, column: DiscoveredColumn, job: Job) {
    if (report.observations.length >= COLUMN_SEMANTICS_LIMITS.observations) {
      report.unprofiledChecks++;
      return undefined;
    }
    const observation: SemanticObservation = {
      id: `${job.check}:${table.name}:${column.name}:${job.dataset?.name ?? job.tenant ?? ""}:${job.measure?.name ?? ""}`,
      fingerprint:
        job.check === "dictionary" || job.check === "T1"
          ? report.sourceFingerprint
          : report.fingerprint,
      table: table.name,
      column: column.name,
      ...(job.dataset
        ? { dataset: String(job.dataset.name), measure: String(job.measure!.name) }
        : {}),
      check: job.check,
      ...unsampled(),
      reason: "Not checked.",
      scope: recentSampleScope(table, COLUMN_SEMANTICS_LIMITS.rows) ?? null,
    };
    report.observations.push(observation);
    if (privateColumn(column)) {
      observation.reason =
        "Sensitive or unstructured column: no dictionary or values are retained.";
      return observation;
    }
    if (job.dataset && tenantScoped(job.dataset)) {
      observation.reason = "Tenant-specific semantics require a tenant-scoped check.";
      return observation;
    }
    if (!observation.scope) {
      observation.reason = "A safe recent partition is unavailable.";
      return observation;
    }
    if (
      report.queries >= COLUMN_SEMANTICS_LIMITS.queries ||
      now() - started >= COLUMN_SEMANTICS_LIMITS.deadlineMs
    ) {
      observation.reason = "The semantics query budget was exhausted.";
      return observation;
    }
    try {
      if (job.tenant) {
        const sql = tenantCurrencySql(table, column, job.tenant, observation.scope);
        report.queries++;
        const result = parseTenantCurrency(await query(sql));
        if (!result.tenants) {
          observation.reason = "No sampled rows with a tenant; currency per tenant is unknown.";
          return observation;
        }
        const mixed = result.maxDistinct > 1;
        Object.assign(observation, {
          status: mixed ? "finding" : "observed",
          sampledRows: result.sampledRows,
          sampledDistinct: result.tenants,
          perTenant: { column: job.tenant, ...result },
          reason: mixed
            ? "Some sampled tenants have rows in more than one currency, so one tenant's totals can mix currencies."
            : "Each sampled tenant's rows use one currency, so a tenant's totals never mix currencies. Observed within the stated sample; not full-table verification.",
          proof: {
            sql,
            at: new Date(now()).toISOString(),
            result: {
              sampledRows: result.sampledRows,
              sampledDistinct: result.tenants,
              groups: [],
            },
          },
        });
        return observation;
      }
      const sql = groupingSql(table, column, observation.scope, job.dataset, job.measure);
      report.queries++;
      const parsed = parseGroups(await query(sql));
      if (!parsed.sampledRows) {
        observation.reason = "No sampled rows; business semantics remain unknown.";
        return observation;
      }
      const bound = boundUnit(unitBindings, job.dataset?.name, job.measure?.name, column.name);
      const mixed = parsed.groups.filter((group) => group.populatedRows > 0).length > 1;
      Object.assign(observation, parsed, {
        status: job.check === "M3" && bound && mixed ? "finding" : "observed",
        reason: observedReason(job.check, bound, mixed),
        variants: variants(parsed.groups),
        enumLabels: enumLabels(column.type),
        proof: {
          sql,
          at: new Date(now()).toISOString(),
          result: {
            sampledRows: parsed.sampledRows,
            sampledDistinct: parsed.sampledDistinct,
            groups: parsed.groups,
          },
        },
      });
    } catch {
      observation.reason =
        "Query refused, exceeded a limit, returned unsupported data, or contained sensitive values. No dictionary was retained.";
    }
    return observation;
  }

  for (const table of selected) {
    const datasets = contract.datasets.filter((dataset) => dataset.source === table.name);
    const candidates = table.columns.filter(
      (column) =>
        column.supported &&
        (statusRole(column) ||
          unitRole(column.name) ||
          currencyColumn(column) ||
          unitBindings.some(
            (binding) =>
              datasets.some((dataset) => dataset.name === binding.dataset) &&
              binding.column === column.name,
          )),
    );
    for (const column of candidates) {
      const dictionary = await run(table, column, { check: "dictionary" });
      // A currency by its values (`ccy` holding EUR, USD) is a unit like one named `currency`.
      const currency = currencyColumn(
        column,
        dictionary?.groups.length ? dictionary.groups : undefined,
      );
      const unit = unitRole(column.name) || currency;
      for (const dataset of datasets)
        for (const measure of dataset.measures) {
          if ("kind" in measure) continue;
          if (
            (unit || boundUnit(unitBindings, dataset.name, measure.name, column.name)) &&
            ["sum", "avg"].includes(measure.aggregation)
          )
            await run(table, column, { dataset, measure, check: "M3" });
          else if (statusRole(column) && !unit)
            await run(table, column, { dataset, measure, check: "M4" });
        }
      // Tenant-scoped totals sum one tenant at a time: check each tenant's currencies.
      if (currency)
        for (const tenant of new Set(datasets.filter(tenantScoped).map(tenantKeyColumn)))
          if (tenant && table.columns.some((item) => item.name === tenant && item.supported))
            await run(table, column, { check: "T1", tenant });
    }
    for (const dataset of datasets)
      for (const measure of dataset.measures) {
        if (
          "kind" in measure ||
          !["sum", "avg"].includes(measure.aggregation) ||
          report.observations.some(
            (item) =>
              item.check === "M3" && item.dataset === dataset.name && item.measure === measure.name,
          )
        )
          continue;
        if (report.observations.length >= COLUMN_SEMANTICS_LIMITS.observations) {
          report.unprofiledChecks++;
          continue;
        }
        report.observations.push({
          id: `M3:${table.name}:${dataset.name}:${measure.name}`,
          fingerprint: report.fingerprint,
          table: table.name,
          column: "",
          dataset: String(dataset.name),
          measure: String(measure.name),
          check: "M3",
          ...unsampled(),
          reason: "No currency, unit or timezone field was identified. Additivity remains unknown.",
          scope: null,
        });
      }
  }
  return report;
}

/** A smaller follow-up run cannot erase findings from unselected tables or restamp old proof. */
export function mergeColumnSemantics(
  previous: ColumnSemantics | undefined,
  next: ColumnSemantics,
  contract: ProtocolDeploymentContractAnyVersion,
): ColumnSemantics {
  if (!previous) return next;
  const selected = new Set(next.tables);
  const retainedRoles = previous.roles.filter((role) => !selected.has(role.table));
  const retainedMeasures = previous.additivity.filter(
    (item) =>
      !selected.has(
        tableSourceOf(
          contract.datasets.find((dataset) => dataset.name === item.dataset) ?? { source: "" },
        ) ?? "",
      ),
  );
  const retainedBindings = previous.unitBindings.filter(
    (binding) =>
      !selected.has(
        tableSourceOf(
          contract.datasets.find((dataset) => dataset.name === binding.dataset) ?? { source: "" },
        ) ?? "",
      ),
  );
  return {
    ...next,
    tables: [...new Set([...previous.tables, ...next.tables])],
    roles: [...retainedRoles, ...next.roles],
    additivity: [...retainedMeasures, ...next.additivity],
    unitBindings: [...retainedBindings, ...next.unitBindings],
    observations: [
      ...previous.observations.filter((observation) => !selected.has(observation.table)),
      ...next.observations,
    ],
  };
}
