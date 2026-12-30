import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { resolveFieldColumn, type DiscoveredSchema } from "./introspection";
import { DUPLICATE_SAFE, floatTolerance } from "./measure-check-compare";
import {
  field,
  independent,
  latestRows,
  countedRows,
  measureRowsFrom,
  pair,
  sampleOf,
  source,
  total,
} from "./measure-check-sql";
import { tenantCoverageSql, tenantPredicate, type TenantScope } from "./measure-check-tenants";
import { mergeSourceRoute } from "./measure-check-merge";
import { NoVerifierError, type MeasureCheck } from "./measure-check-types";
import { relationshipKeys, tupleOf } from "./relationship-keys";

/** Measures computed from another one (RFC 0015, RFC 0034), as a skipped check names them. */
const KIND_LABELS = { window: "Window", shift: "Shift", nested: "Nested", total: "Total" } as const;

/** One cell to run: its SQL and how to read the result, or why it can't run. */
export type Job = {
  result: Omit<MeasureCheck, "outcome" | "reason" | "proof">;
  sql?: string;
  /** Relative tolerance for the compared values; row counts are always exact. */
  tolerance?: number;
  /** min/max may return dates or text, compared exactly. */
  text?: boolean;
  /** Compare values only: repeated rows cannot change this aggregation. */
  duplicateSafe?: boolean;
  /** M2 of a merge measure: the source route it was compared with. */
  mergeSource?: { source: string; call: string };
  /** M2 counted distinct values of the table's own id column. */
  idColumn?: string;
  unsupported?: string;
  noVerifier?: boolean;
};

/**
 * Every applicable cell for every measure: M1, M2, J1 per relationship and,
 * for tenant-scoped datasets, S1. Tenant-scoped cells run inside the sampled
 * tenant, filtered the way the executor filters.
 */
export function planMeasureChecks(
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
  fingerprint: string,
  tenants: ReadonlyMap<string, TenantScope>,
  /**
   * Sample the rows each measure counts: its filters and a value in its field. Used
   * only to re-check a measure whose ordinary sample held no values for it.
   */
  options: { counted?: boolean } = {},
): Job[] {
  const jobs: Job[] = [];
  for (const dataset of contract.datasets) {
    const tenant = tenants.get(dataset.name);
    for (const candidate of dataset.measures) {
      for (const cell of [
        { check: "M1" as const },
        { check: "M2" as const },
        ...dataset.relationships.map((relationship) => ({ check: "J1" as const, relationship })),
        ...(tenant ? [{ check: "S1" as const }] : []),
      ]) {
        const { check } = cell;
        const relationship = "relationship" in cell ? cell.relationship : undefined;
        const result = {
          check,
          dataset: String(dataset.name),
          measure: String(candidate.name),
          ...(relationship ? { relationship: String(relationship.name) } : {}),
          applicable: !relationship || relationship.queryable,
          fingerprint,
          ...(tenant && check !== "S1" ? { withinTenant: true as const } : {}),
        };
        try {
          if (!result.applicable)
            throw new Error("Not applicable: this relationship cannot be queried.");
          if (tenant && "skip" in tenant) {
            if (tenant.noVerifier) throw new NoVerifierError(tenant.skip);
            throw new Error(tenant.skip);
          }
          if ("kind" in candidate)
            throw new NoVerifierError(
              candidate.kind === "derived"
                ? "Derived measures need an independent formula verifier."
                : `${KIND_LABELS[candidate.kind]} measures need an independent ${
                    candidate.kind === "window" || candidate.kind === "shift"
                      ? "time-series"
                      : "multi-stage"
                  } verifier.`,
            );
          const table = schema.tables.find((item) => item.name === dataset.source);
          const states =
            table?.engine?.replace(/^(?:Shared|Replicated)/, "") === "AggregatingMergeTree";
          // Only merge measures read stored states correctly; anything else over them has no verifier.
          if (states !== (candidate.aggregation === "merge"))
            throw new NoVerifierError(
              states
                ? "This table stores aggregate states, which only a merge measure reads correctly; this measure has no independent route."
                : "A merge measure reads stored aggregate states; this source has none to check.",
            );
          if (check === "S1") {
            // Across all tenants: the question is which rows no tenant sees.
            const sample = table
              ? sampleOf(
                  table,
                  undefined,
                  options.counted ? countedRows(dataset, candidate) : undefined,
                )
              : undefined;
            const rows = measureRowsFrom(
              dataset,
              candidate,
              source(schema, dataset, Boolean(dataset.rowResolution), sample).text,
            );
            jobs.push({ result, sql: tenantCoverageSql(tenant!.column, rows, sample?.with) });
            continue;
          }
          const filter = tenant?.predicate;
          const sample = table
            ? sampleOf(table, filter, options.counted ? countedRows(dataset, candidate) : undefined)
            : undefined;
          // What the executor serves: current rows for a resolved dataset, else every row.
          const raw = source(schema, dataset, Boolean(dataset.rowResolution), sample, filter);
          const resolved = source(schema, dataset, true, sample, filter);
          let sql: string;
          let idColumn: string | undefined;
          let mergeSource: Job["mergeSource"];
          let sourceType: string | undefined;
          if (check === "M2" && states) {
            const route = mergeSourceRoute(schema, dataset, candidate, filter);
            sql = route.sql;
            mergeSource = { source: route.source, call: route.call };
            sourceType = route.type;
          } else if (check === "M1")
            sql = pair(
              total(dataset, candidate, raw.text),
              total(
                dataset,
                candidate,
                dataset.rowResolution ? latestRows(schema, dataset, sample, filter) : resolved.text,
              ),
              "",
              sample,
            );
          else if (check === "M2") {
            const second = independent(dataset, candidate, raw.text, raw.table);
            sql = pair(total(dataset, candidate, raw.text), second.sql, second.extra, sample);
            idColumn = "idColumn" in second ? second.idColumn : undefined;
          } else {
            const target = contract.datasets.find((item) => item.name === relationship?.target);
            if (!target || !relationship) throw new Error("Join target was not found.");
            // The executor filters a tenant-scoped join target to the base's tenant too
            // (its row scope), so the check does: same tenant on both sides of the join.
            let targetFilter: string | undefined;
            if (target.tenant.kind === "required" || target.endpoint?.tenant.kind === "required") {
              if (!tenant || !("tenant" in tenant))
                throw new NoVerifierError("Tenant-scoped joins need a tenant-specific verifier.");
              targetFilter = tenantPredicate(schema, target, tenant.tenant);
            }
            // Every pair of the equality key, as the executor joins: from/to mirror
            // only the first pair, and matching on part of a composite key can make
            // one parent look like several.
            const pairs = relationshipKeys(relationship).map((key) => ({
              from: field(dataset, key.from),
              to: field(target, key.to),
            }));
            const to = tupleOf(pairs.map((key) => key.to));
            const from = pairs.map((key) => key.from).join(", ");
            const on = pairs.map((key) => `b.${key.from} = t.${key.to}`).join(" AND ");
            // Only parent rows the sampled children can match; the join result is unchanged.
            const parent = source(
              schema,
              target,
              Boolean(target.rowResolution),
              undefined,
              targetFilter,
            );
            const parentText =
              sample || filter
                ? `(SELECT * FROM ${parent.text} WHERE ${to} IN (SELECT ${from} FROM ${raw.text}))`
                : parent.text;
            const joined = `${raw.text} AS b ALL LEFT JOIN ${parentText} AS t ON ${on}`;
            sql = pair(
              total(dataset, candidate, `${raw.text} AS b`, "b."),
              total(dataset, candidate, joined, "b."),
              "",
              sample,
            );
          }
          const type = raw.table.columns.find(
            (column) => column.name === resolveFieldColumn(dataset, candidate.field),
          )?.type;
          jobs.push({
            result,
            sql,
            // The independent average divides in Float64, so it may differ in the last bits.
            tolerance: Math.max(
              floatTolerance(
                mergeSource ? sourceType : type,
                // Merged sum states add floats in another order, on both M1 and M2.
                states && candidate.stateFunction === "sum" ? "sum" : candidate.aggregation,
              ),
              check === "M2" && candidate.aggregation === "avg" ? 1e-9 : 0,
            ),
            text:
              candidate.aggregation === "min" ||
              candidate.aggregation === "max" ||
              (states && ["min", "max"].includes(candidate.stateFunction ?? "")),
            // FINAL combines stored states into fewer rows without changing what they hold.
            duplicateSafe: DUPLICATE_SAFE.has(candidate.aggregation) || (states && check === "M1"),
            ...(mergeSource ? { mergeSource } : {}),
            ...(idColumn ? { idColumn } : {}),
          });
        } catch (error) {
          jobs.push({
            result,
            unsupported: error instanceof Error ? error.message : "Unsupported verification.",
            noVerifier: error instanceof NoVerifierError,
          });
        }
      }
    }
  }
  return jobs;
}
