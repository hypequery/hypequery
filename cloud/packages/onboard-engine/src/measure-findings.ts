import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "./introspection";
import { idLike, nameParts } from "./name-parts";
import { semiAdditiveName } from "./column-semantics-reasons";
import {
  MEASURE_FINDING_KINDS,
  spoken,
  type MeasureFinding,
  type ScaleSplit,
} from "./measure-finding-types";
import {
  baseType,
  canBeUnset,
  countOf,
  crossScaleSql,
  DATE_TYPE,
  flagColumn,
  flagSql,
  mapOf,
  MEASURE_FINDING_LIMITS as L,
  parentLinks,
  parseRow,
  scaleColumns,
  scaleSql,
  snapshotPairs,
  snapshotSql,
  splitColumns,
  type NamedKindColumn,
  type ParentSplits,
} from "./measure-findings-sql";

import {
  better,
  childFlagFinding,
  enumOrUndefined,
  flagFinding,
  groupsOf,
  mixedScaleFinding,
  namedKindFinding,
  onScale,
  rollupFinding,
  scalesOf,
  separation,
} from "./measure-findings-rules";
export { scalesOf, separation, share } from "./measure-findings-rules";

export type MeasureFindingsReport = {
  findings: MeasureFinding[];
  queries: number;
  /** Checks that couldn't run, in plain words; nothing is concluded from them. */
  skipped: string[];
};

/**
 * Findings that change a number, measured on one selected table within a
 * fixed budget. Every query is read-only and bounded by the caller's settings;
 * a failed or skipped query concludes nothing.
 */
export async function runMeasureFindings(input: {
  schema: DiscoveredSchema;
  contract: ProtocolDeploymentContractAnyVersion;
  table: string;
  selected: readonly string[];
  query: (sql: string) => Promise<string>;
  now?: () => number;
}): Promise<MeasureFindingsReport> {
  const now = input.now ?? Date.now;
  const started = now();
  const report: MeasureFindingsReport = { findings: [], queries: 0, skipped: [] };
  const table = input.schema.tables.find((item) => item.name === input.table && item.supported);
  if (!table) return report;
  const tableOf = (name: string) => input.schema.tables.find((item) => item.name === name);
  const links = parentLinks(input.schema, input.contract, table.name, input.selected);
  const run = async (label: string, sql: string | undefined) => {
    if (!sql) return void report.skipped.push(`${label}: no bounded sample for ${table.name}.`);
    if (report.queries >= L.queriesPerTable || now() - started > L.deadlineMs)
      return void report.skipped.push(`${label}: the check budget ran out.`);
    report.queries++;
    try {
      return parseRow(await input.query(sql));
    } catch (error) {
      report.skipped.push(`${label}: ${error instanceof Error ? error.message : "query failed"}.`);
      return undefined;
    }
  };

  // 0. A table that only materializes another chosen table: read from metadata, no query.
  const rollup = rollupFinding(input.schema, table, input.selected);
  if (rollup) report.findings.push(rollup);

  // 1. Mixed scales: a score's range by each low-cardinality column, own or a small parent's.
  const parents: ParentSplits[] = links
    .map((link) => {
      const parent = tableOf(link.table)!;
      const small = parent.rows !== undefined && parent.rows <= L.parentRows;
      return { link, columns: small ? splitColumns(parent, [link.to], L.parentSplits) : [] };
    })
    .filter((parent) => parent.columns.length)
    .slice(0, L.parents);
  for (const column of scaleColumns(table)) {
    const own = splitColumns(table, [column.name], L.ownSplits);
    const splits: ScaleSplit[] = [
      ...own.map((item) => ({
        table: table.name,
        column: item.name,
        values: enumOrUndefined(item.type),
      })),
      ...parents.flatMap((parent) =>
        parent.columns.map((item) => ({
          table: parent.link.table,
          column: item.name,
          via: parent.link,
          values: enumOrUndefined(item.type),
        })),
      ),
    ];
    if (!splits.length) continue;
    // Columns whose presence is one kind's measure: a column that can be unset,
    // named after a split's enum value (nps_group beside score_type 'nps'). Never
    // timestamps, dates or ids (scheduled_departure beside status 'scheduled').
    const named: (NamedKindColumn & { value: string })[] = table.columns.flatMap((item) => {
      if (item.name === column.name || !item.supported || idLike(item.name)) return [];
      if (DATE_TYPE.test(baseType(item.type)) || !canBeUnset(item.type)) return [];
      const parts = new Set(nameParts(item.name));
      for (const [split, candidate] of splits.entries()) {
        const value = candidate.values?.find(
          (label) => label.length >= 3 && parts.has(label.toLowerCase()),
        );
        if (value) return [{ column: item.name, split, value }];
      }
      return [];
    });
    const row = await run(
      `Scales of ${column.name}`,
      scaleSql(table, column.name, own, parents, named),
    );
    if (!row) continue;
    const rows = countOf(row.rows);
    const refs = splits.map((split, i) => ({ split, groups: groupsOf(row, i) }));
    // Only a bounded rating: whole or half steps, from 0 or 1 up to 5, 7, 10 or 100.
    const rating =
      rows > 0 && countOf(row.fractional) === 0 && onScale(countOf(row.lo), countOf(row.hi));
    const mixed = rating
      ? refs
          .map((ref, index) => ({ ref, index, ranges: scalesOf(ref.groups, rows) }))
          .filter((item) => item.ranges.length > 1)
      : [];
    if (mixed.length > 1) {
      // Several splits separate the ranges: keep the one whose groups each hold one scale.
      const picks = mixed.slice(0, 3);
      const cross = await run(
        `Scales of ${column.name} by ${picks.map((item) => item.ref.split.column).join(", ")}`,
        crossScaleSql(
          table,
          column.name,
          own,
          parents,
          picks.map((item) => item.index),
        ),
      );
      const score = new Map(
        picks.map((item, position) => [
          item,
          cross ? separation(groupsOf(cross, 0), position, countOf(cross.rows)) : 0,
        ]),
      );
      mixed.sort((a, b) => (score.get(b) ?? 0) - (score.get(a) ?? 0) || better(b.ref, a.ref));
    } else mixed.sort((a, b) => better(b.ref, a.ref));
    const best = mixed[0];
    if (best)
      report.findings.push(mixedScaleFinding(table.name, column.name, best.ref, best.ranges));
    named.forEach((item, i) => {
      const counts = mapOf(row[`z${i}`]);
      const set = [...counts.entries()].filter(
        ([key, count]) => key !== "" && count >= Math.max(1, rows * 0.005),
      );
      // Set for the kind it is named after, and left unset for some other kind with rows.
      const unset = refs[item.split]!.groups.some(
        (group) =>
          group.key !== "" &&
          group.rows >= Math.max(5, rows * 0.01) &&
          (counts.get(group.key) ?? 0) <= group.rows * 0.01,
      );
      if (set.length < 2 || !unset || !set.some(([key]) => key === item.value)) return;
      if (report.findings.some((finding) => finding.column === item.column)) return;
      const split = splits[item.split]!;
      // In the enum's own order: nps, enps.
      const kinds = split.values!.filter((value) => set.some(([key]) => key === value));
      report.findings.push(namedKindFinding(table.name, item.column, split, kinds));
    });
  }

  // 2. Snapshot tables: unique on (entity, date), several dates per entity, numbers beside the key.
  const family = table.engine?.replace(/^(?:Shared|Replicated)/, "") ?? "";
  const pairs = snapshotPairs(table);
  const numbers = (entity: string, date: string) =>
    table.columns
      .filter(
        (column) =>
          column.supported &&
          ![entity, date].includes(column.name) &&
          /^(?:U?Int(?:8|16|32|64|128|256)|Float(?:32|64)|Decimal)/.test(baseType(column.type)) &&
          !idLike(column.name) &&
          !flagColumn(table, column),
      )
      // Names that hint at a balance or stock (`possible-semi-additive`) come first.
      .sort((a, b) => Number(semiAdditiveName(b.name)) - Number(semiAdditiveName(a.name)));
  if (
    pairs.length &&
    !/^(?:Summing|Aggregating|Collapsing|VersionedCollapsing)MergeTree$/.test(family)
  ) {
    const row = await run("Snapshot key", snapshotSql(table, pairs));
    if (row) {
      const rows = countOf(row.rows);
      const index = pairs.findIndex((_, i) => {
        const [k, e, d] = [countOf(row[`k${i}`]), countOf(row[`e${i}`]), countOf(row[`d${i}`])];
        return rows >= 20 && k === rows && e >= 2 && d >= 2 && e * 2 <= rows && d * 2 <= rows;
      });
      const pair = pairs[index];
      if (pair)
        for (const column of numbers(pair.entity, pair.date).slice(0, 5))
          report.findings.push({
            id: `snapshot:${table.name}.${column.name}`,
            table: table.name,
            column: column.name,
            kind: "snapshot",
            evidence: "sample",
            finding: `${table.name} holds one row per \`${pair.entity}\` per \`${pair.date}\`, so \`${column.name}\` is a level at each ${spoken(pair.date)}; adding it up across ${spoken(pair.date)}s overstates it.`,
            question: `\`${column.name}\` is recorded once per ${spoken(pair.entity)} per ${spoken(pair.date)}. What should a total over several ${spoken(pair.date)}s show?`,
            proposedDefault: "Latest period",
            effect: `A sum over three ${spoken(pair.date)}s counts the same ${column.name} three times.`,
            askBeforeDraft: true,
            detail: { kind: "snapshot", column: column.name, entity: pair.entity, date: pair.date },
          });
    }
  }

  // 3. Flag columns, and rows pointing at flagged parent rows.
  const flags = table.columns.filter((column) => flagColumn(table, column)).slice(0, L.flagColumns);
  const parentFlags = links
    .flatMap((link) => {
      const parent = tableOf(link.table)!;
      return parent.columns
        .filter((column) => flagColumn(parent, column))
        .map((column) => ({ link, column: column.name }));
    })
    .slice(0, L.flagColumns);
  if (flags.length || parentFlags.length) {
    const row = await run(
      "Flag columns",
      flagSql(
        table,
        flags.map((flag) => flag.name),
        parentFlags,
      ),
    );
    if (row) {
      const rows = countOf(row.rows);
      flags.forEach((flag, i) => {
        const flagged = countOf(row[`g${i}`]);
        if (flagged > 0) report.findings.push(flagFinding(table, flag.name, rows, flagged));
      });
      parentFlags.forEach((parent, i) => {
        const flagged = countOf(row[`h${i}`]);
        if (flagged > 0) report.findings.push(childFlagFinding(table, parent, rows, flagged));
      });
    }
  }
  return report;
}

/** Replaces one table's measure findings in the schema's analysis. */
export function withMeasureFindings(
  schema: DiscoveredSchema,
  table: string,
  findings: readonly MeasureFinding[],
): DiscoveredSchema {
  const kept = (schema.analysis?.findings ?? []).filter(
    (finding) => !(MEASURE_FINDING_KINDS.has(finding.kind) && finding.table === table),
  );
  return {
    ...schema,
    analysis: {
      findings: [...kept, ...findings],
      queries: schema.analysis?.queries ?? 0,
      elapsedMs: schema.analysis?.elapsedMs ?? 0,
      checkedTables: schema.analysis?.checkedTables ?? [],
      skippedTables: schema.analysis?.skippedTables ?? [],
    },
  };
}
