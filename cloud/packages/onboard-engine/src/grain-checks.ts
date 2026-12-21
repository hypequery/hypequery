import { quoteTable } from "./table-ref";
import type { DiscoveredSchema, DiscoveredTable } from "./introspection";
import {
  grainKeyColumns,
  quoteSampleIdentifier as quote,
  recentSampleScope,
  SAMPLE_IDENTIFIER,
  sampleWhere,
  type SampleScope,
} from "./bounded-sample";
import { eventIdColumn } from "./row-identity";

export const GRAIN_CHECK_LIMITS = {
  tables: 20,
  rows: 10_000,
  keys: 100,
  columns: 20,
  examples: 5,
  timeoutMs: 1_500,
  deadlineMs: 10_000,
  maxBytes: 32_768,
  maxRowsRead: 100_000,
  maxBytesRead: 64 * 1024 ** 2,
} as const;
export type GrainExamples = { columns: string[]; rows: (string | null)[][] };
export type GrainCheckResult = {
  /** G2/G3 versioned-row grain; M6 repeated event ids (retried deliveries). */
  id: "G2" | "G3" | "M6";
  table: string;
  status: "passed" | "finding" | "skipped";
  /** False means no G2/G3 entity-resolution check applies to this engine. */
  applicable?: boolean;
  checkedAt: string;
  scope: SampleScope;
  reason?: string;
  summary: string;
  /** Customer-only measured query proof. Never placed in provider context. */
  proof?: { sql: string; result: Record<string, number> };
  examples?: GrainExamples;
};
const familyOf = (table: DiscoveredTable | undefined) =>
  table?.engine?.replace(/^(Shared|Replicated)/, "") ?? table?.engineMetadata?.family;
const VERSIONED = new Set([
  "ReplacingMergeTree",
  "CollapsingMergeTree",
  "VersionedCollapsingMergeTree",
]);
function checkedColumns(table: DiscoveredTable) {
  const keys = grainKeyColumns(table);
  const preferred = [
    table.engineMetadata?.versionColumn,
    table.engineMetadata?.deletedColumn,
    table.engineMetadata?.signColumn,
  ].filter((value): value is string => Boolean(value));
  return [
    ...new Set([
      ...keys,
      ...preferred,
      ...table.columns.filter((column) => column.supported).map((column) => column.name),
    ]),
  ]
    .filter(
      (name) =>
        SAMPLE_IDENTIFIER.test(name) &&
        table.columns.some((column) => column.name === name && column.supported),
    )
    .slice(0, GRAIN_CHECK_LIMITS.columns);
}

export function duplicateExplanationSql(table: DiscoveredTable, scope: SampleScope) {
  const keys = grainKeyColumns(table);
  const columns = checkedColumns(table);
  const variations = columns.map(
    (name, index) => `uniqExact(tuple(isNull(${quote(name)}), ${quote(name)})) AS u${index}`,
  );
  const sampleValues = columns.map((name) => `substring(toString(${quote(name)}), 1, 160)`);
  return `SELECT sum(n) AS sampled_rows, count() AS unique_keys, countIf(n > 1) AS duplicate_groups, ${columns.map((_, index) => `countIf(n > 1 AND u${index} > 1) AS varies_${index}`).join(", ")}, arraySlice(arrayFlatten(groupArrayIf(5)(examples, n > 1)), 1, ${GRAIN_CHECK_LIMITS.examples}) AS examples FROM (SELECT ${keys.map(quote).join(", ")}, count() AS n, ${variations.join(", ")}, groupArray(${GRAIN_CHECK_LIMITS.examples})(tuple(${sampleValues.join(", ")})) AS examples FROM (SELECT ${columns.map(quote).join(", ")} FROM ${quoteTable(table.name)} WHERE ${sampleWhere(scope)} LIMIT ${GRAIN_CHECK_LIMITS.rows}) GROUP BY ${keys.map(quote).join(", ")}) FORMAT JSONEachRow`;
}

export function versionResolutionSql(table: DiscoveredTable, scope: SampleScope) {
  const keys = grainKeyColumns(table).map(quote).join(", ");
  const deleted = table.engineMetadata?.deletedColumn;
  const sign = table.engineMetadata?.signColumn;
  const fields = [...grainKeyColumns(table), ...(deleted ? [deleted] : []), ...(sign ? [sign] : [])]
    .map(quote)
    .join(", ");
  const population = `SELECT DISTINCT ${keys} FROM ${quoteTable(table.name)} WHERE ${sampleWhere(scope)} ORDER BY ${keys} LIMIT ${GRAIN_CHECK_LIMITS.keys}`;
  const where = `${sampleWhere(scope)} AND tuple(${keys}) IN (SELECT tuple(${keys}) FROM candidate_keys)`;
  const live = deleted ? `${quote(deleted)} = 0` : sign ? `${quote(sign)} = 1` : undefined;
  const count = (prefix: string) =>
    `count() AS ${prefix}_rows, uniqExact(tuple(${keys})) AS ${prefix}_keys${live ? `, uniqExactIf(tuple(${keys}), ${live}) AS ${prefix}_live_keys` : ""}${sign ? `, countIf(${quote(sign)} = -1) AS ${prefix}_negative_rows` : ""}`;
  return `WITH candidate_keys AS (${population}) SELECT * FROM (SELECT ${count("raw")} FROM (SELECT ${fields} FROM ${quoteTable(table.name)} WHERE ${where} LIMIT ${GRAIN_CHECK_LIMITS.rows + 1})) AS raw_counts CROSS JOIN (SELECT ${count("resolved")} FROM (SELECT ${fields} FROM ${quoteTable(table.name)} FINAL WHERE ${where} LIMIT ${GRAIN_CHECK_LIMITS.rows + 1})) AS resolved_counts FORMAT JSONEachRow`;
}
/** M6: rows against distinct event ids in a bounded sample; a retried event repeats its id. */
export function retryDuplicateSql(table: DiscoveredTable, column: string, scope: SampleScope) {
  const id = quote(column);
  return `SELECT count() AS sampled_rows, uniqExact(id) AS unique_ids FROM (SELECT ${id} AS id FROM ${quoteTable(table.name)} WHERE ${sampleWhere(scope)} AND isNotNull(${id}) LIMIT ${GRAIN_CHECK_LIMITS.rows}) FORMAT JSONEachRow`;
}
function number(value: unknown): number {
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error("Invalid count");
  return parsed;
}
function parseRow(body: string): Record<string, unknown> {
  const row: unknown = JSON.parse(body.trim());
  if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Invalid result");
  return row as Record<string, unknown>;
}
function examples(row: Record<string, unknown>, columns: string[]): GrainExamples | undefined {
  if (!Array.isArray(row.examples) || row.examples.length > GRAIN_CHECK_LIMITS.examples)
    return undefined;
  const rows = row.examples.filter(
    (values): values is (string | null)[] =>
      Array.isArray(values) &&
      values.length === columns.length &&
      values.every((value) => value === null || (typeof value === "string" && value.length <= 160)),
  );
  return rows.length ? { columns, rows } : undefined;
}

/** Independent budget: never extends or changes the P0 three-second first-pass runner. */
/** Thrown by the query function when a check must not run; its message is the reason. */
export class GrainCheckRefused extends Error {}

export async function runGrainChecks(
  schema: DiscoveredSchema,
  selectedTables: readonly string[],
  query: (sql: string, timeoutMs: number) => Promise<string>,
  now = Date.now,
): Promise<GrainCheckResult[]> {
  const deadline = now() + GRAIN_CHECK_LIMITS.deadlineMs;
  const results: GrainCheckResult[] = [];
  for (const [index, name] of [...new Set(selectedTables)].entries()) {
    const table = schema.tables.find((item) => item.name === name);
    const scope = table ? recentSampleScope(table, GRAIN_CHECK_LIMITS.rows) : undefined;
    const applicable =
      !table ||
      !familyOf(table) ||
      VERSIONED.has(familyOf(table)!) ||
      familyOf(table) === "Distributed";
    const base = {
      applicable,
      table: name,
      checkedAt: new Date(now()).toISOString(),
      scope: scope ?? { kind: "bounded-rows" as const, maxRows: GRAIN_CHECK_LIMITS.rows },
    };
    const unsupported =
      index >= GRAIN_CHECK_LIMITS.tables
        ? "Table budget exhausted."
        : !table?.supported || !SAMPLE_IDENTIFIER.test(name)
          ? "Unsupported table."
          : !VERSIONED.has(familyOf(table) ?? "")
            ? "The sorting key is not a proven entity key on this engine."
            : !grainKeyColumns(table).length
              ? "A supported plain sorting key is required."
              : !scope
                ? "Recent partition metadata is unavailable; oldest rows were not substituted."
                : undefined;
    for (const id of ["G2", "G3"] as const) {
      base.checkedAt = new Date(now()).toISOString();
      const remaining = deadline - now();
      const metadata = table?.engineMetadata;
      const semanticColumns = [
        metadata?.versionColumn,
        metadata?.deletedColumn,
        metadata?.signColumn,
      ].filter((value): value is string => Boolean(value));
      const incomplete =
        id === "G3" &&
        (familyOf(table!) === "ReplacingMergeTree"
          ? !metadata?.versionColumn
          : !metadata?.signColumn);
      const invalidMetadata = semanticColumns.some(
        (name) =>
          !SAMPLE_IDENTIFIER.test(name) ||
          !table?.columns.some((column) => column.name === name && column.supported),
      );
      const reason =
        unsupported ??
        (incomplete || invalidMetadata
          ? "Engine row-resolution columns are unsupported or unknown."
          : remaining <= 0
            ? "Query time budget exhausted."
            : undefined);
      if (reason) {
        results.push({
          ...base,
          id,
          status: "skipped",
          reason,
          summary: "Grain remains unverified.",
        });
        continue;
      }
      const sql =
        id === "G2"
          ? duplicateExplanationSql(table!, scope!)
          : versionResolutionSql(table!, scope!);
      try {
        const row = parseRow(await query(sql, Math.min(remaining, GRAIN_CHECK_LIMITS.timeoutMs)));
        if (id === "G2") {
          const columns = checkedColumns(table!);
          const counts: Record<string, number> = {
            sampled_rows: number(row.sampled_rows),
            unique_keys: number(row.unique_keys),
            duplicate_groups: number(row.duplicate_groups),
          };
          if (
            counts.sampled_rows! > GRAIN_CHECK_LIMITS.rows ||
            counts.unique_keys! > counts.sampled_rows! ||
            counts.duplicate_groups! > counts.unique_keys!
          )
            throw new Error("Invalid counts");
          columns.forEach((column, i) => {
            const varies = number(row[`varies_${i}`]);
            if (varies > counts.duplicate_groups!) throw new Error("Invalid variation");
            counts[`varies:${column}`] = varies;
          });
          const varies = columns.filter((column) => counts[`varies:${column}`]! > 0);
          const summary = counts.duplicate_groups
            ? `${counts.duplicate_groups} sampled duplicate groups; ${varies.length ? `variation measured in ${varies.join(", ")}` : "no variation in checked columns"}. ${metadata?.versionColumn && varies.includes(metadata.versionColumn) ? "The engine version varies in duplicate groups; other causes are not ruled out." : "Duplicate cause remains unknown; this is not proof of retries or lifecycle events."}`
            : "No duplicate groups in this bounded sample; the whole table remains unverified.";
          results.push({
            ...base,
            id,
            status:
              counts.sampled_rows === 0
                ? "skipped"
                : counts.duplicate_groups
                  ? "finding"
                  : "passed",
            ...(counts.sampled_rows === 0
              ? { reason: "The sample is empty; grain remains unverified." }
              : {}),
            summary,
            proof: { sql, result: counts },
            examples: examples(row, columns),
          });
        } else {
          const fields = [
            "raw_rows",
            "raw_keys",
            "resolved_rows",
            "resolved_keys",
            ...(metadata?.deletedColumn || metadata?.signColumn
              ? ["raw_live_keys", "resolved_live_keys"]
              : []),
            ...(metadata?.signColumn ? ["raw_negative_rows", "resolved_negative_rows"] : []),
          ];
          const counts = Object.fromEntries(fields.map((field) => [field, number(row[field])]));
          if (
            counts.raw_rows! > GRAIN_CHECK_LIMITS.rows ||
            counts.resolved_rows! > GRAIN_CHECK_LIMITS.rows ||
            counts.raw_keys! > GRAIN_CHECK_LIMITS.keys ||
            counts.resolved_rows! > counts.raw_rows! ||
            counts.resolved_keys! > counts.raw_keys! ||
            counts.raw_keys! > counts.raw_rows! ||
            counts.resolved_keys! > counts.resolved_rows! ||
            ((metadata?.deletedColumn || metadata?.signColumn) &&
              (counts.raw_live_keys! > counts.raw_keys! ||
                counts.resolved_live_keys! > counts.resolved_keys! ||
                counts.resolved_live_keys! > counts.raw_live_keys!))
          )
            throw new Error("Incomplete or invalid cohort");
          const stale =
            metadata?.deletedColumn || metadata?.signColumn
              ? Math.max(0, counts.raw_live_keys! - counts.resolved_live_keys!)
              : undefined;
          if (stale !== undefined)
            counts[metadata?.deletedColumn ? "stale_live_keys" : "cancelled_live_keys"] = stale;
          const differs =
            counts.raw_rows !== counts.resolved_rows ||
            Boolean(stale) ||
            Boolean(counts.resolved_negative_rows);
          results.push({
            ...base,
            id,
            scope: { ...base.scope, maxKeys: GRAIN_CHECK_LIMITS.keys },
            status: counts.raw_rows === 0 ? "skipped" : differs ? "finding" : "passed",
            ...(counts.raw_rows === 0
              ? { reason: "The key cohort is empty; row resolution remains unverified." }
              : {}),
            summary: `Within the bounded key cohort, raw rows: ${counts.raw_rows}; FINAL rows: ${counts.resolved_rows}; distinct keys: ${counts.raw_keys}.${stale === undefined ? " No engine-declared soft-delete column; delete-filter safety is unverified." : metadata?.deletedColumn ? ` ${stale} keys survive a raw live-row filter but not the resolved live-row filter.` : ` ${stale} positive-sign keys disappear after cancellation; ${counts.resolved_negative_rows} unmatched negative rows remain.`} This does not verify the whole table or any business measure.`,
            proof: { sql, result: counts },
          });
        }
      } catch (error) {
        results.push({
          ...base,
          id,
          status: "skipped",
          reason:
            error instanceof GrainCheckRefused
              ? error.message
              : "The bounded query failed, exceeded its limits, or returned incomplete proof.",
          summary: "Grain remains unverified.",
        });
      }
    }
    const eventId = table && familyOf(table) === "MergeTree" ? eventIdColumn(table) : undefined;
    if (!table || !eventId) continue;
    base.checkedAt = new Date(now()).toISOString();
    const remaining = deadline - now();
    const skip = (reason: string) =>
      results.push({
        ...base,
        applicable: true,
        id: "M6",
        status: "skipped",
        reason,
        summary: "Repeated events remain unchecked.",
      });
    const reason =
      index >= GRAIN_CHECK_LIMITS.tables
        ? "Table budget exhausted."
        : !table.supported || !SAMPLE_IDENTIFIER.test(name) || !SAMPLE_IDENTIFIER.test(eventId)
          ? "Unsupported table."
          : !scope
            ? "Recent partition metadata is unavailable; oldest rows were not substituted."
            : remaining <= 0
              ? "Query time budget exhausted."
              : undefined;
    if (reason) {
      skip(reason);
      continue;
    }
    const sql = retryDuplicateSql(table, eventId, scope!);
    try {
      const row = parseRow(await query(sql, Math.min(remaining, GRAIN_CHECK_LIMITS.timeoutMs)));
      const rows = number(row.sampled_rows),
        unique = number(row.unique_ids);
      if (rows > GRAIN_CHECK_LIMITS.rows || unique > rows) throw new Error("Invalid counts");
      if (rows === 0) {
        skip("The sample is empty; repeated events remain unchecked.");
        continue;
      }
      const repeated = rows - unique;
      // Two decimals: retries are often well under one percent.
      const share = Math.round((repeated / rows) * 10_000) / 100;
      results.push({
        ...base,
        applicable: true,
        id: "M6",
        status: repeated ? "finding" : "passed",
        summary: repeated
          ? `${repeated} of ${rows} sampled ${name} rows (${share}%) repeat an ${eventId} already seen, as retried or duplicated events do. Counting rows counts those events twice; counting distinct ${eventId} does not.`
          : `Every sampled ${name} row has its own ${eventId}; the whole table remains unverified.`,
        proof: {
          sql,
          result: {
            sampled_rows: rows,
            unique_ids: unique,
            repeated_rows: repeated,
            repeated_share_percent: share,
          },
        },
      });
    } catch (error) {
      skip(
        error instanceof GrainCheckRefused
          ? error.message
          : "The bounded query failed, exceeded its limits, or returned incomplete proof.",
      );
    }
  }
  return results;
}

/** Project query results into issue facts; raw rows never become prose. */
export function withGrainFindings(
  schema: DiscoveredSchema,
  results: readonly GrainCheckResult[],
): DiscoveredSchema {
  const findings = (schema.analysis?.findings ?? []).filter(
    (finding) => !finding.id.startsWith("grain-check:") && !/^grain:(?:G[23]|M6):/.test(finding.id),
  );
  for (const check of results.filter(
    (result) => result.status !== "passed" && result.applicable !== false,
  ))
    findings.push({
      id: `grain:${check.id}:${check.table}`,
      table: check.table,
      kind: "grain",
      evidence: "sample",
      finding: check.summary,
      proposedDefault:
        check.id === "M6"
          ? "Count events as distinct event ids, not rows."
          : "Hold affected totals until the current-row rule is supported and verified.",
      effect:
        check.status === "skipped"
          ? `This check is unverified: ${check.reason}`
          : check.id === "M6"
            ? "Counting rows counts each repeated event more than once."
            : "Sampled raw rows and resolved records may give different totals. This is not a verification of business measures.",
      proof: check.proof,
      examples: check.examples,
    });
  return {
    ...schema,
    grainChecks: results,
    analysis: {
      findings,
      queries: schema.analysis?.queries ?? 0,
      elapsedMs: schema.analysis?.elapsedMs ?? 0,
      checkedTables: schema.analysis?.checkedTables ?? [],
      skippedTables: schema.analysis?.skippedTables ?? [],
    },
  };
}
