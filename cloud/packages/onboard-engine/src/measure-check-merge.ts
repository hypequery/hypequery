import type { BaseMeasure } from "./contract-versions";
import { resolveFieldColumn, type DiscoveredSchema } from "./introspection";
import { quote, quoteTableName } from "./measure-check-sql";
import { NoVerifierError, type Dataset } from "./measure-check-types";

/** How many of the latest groups (days, for a daily view) M2 merges and compares. */
export const MERGE_CHECK_GROUPS = 7;

const familyOf = (engine: string | undefined) => engine?.replace(/^(?:Shared|Replicated)/, "");

/**
 * M2 for a merge measure: its stored states, merged over the latest groups,
 * against the same function over the view's source rows for those groups.
 * `uniqMerge` of daily `uniq` states equals `uniq` over the days' rows, so the
 * two agree exactly unless the view is missing rows (say, from before it was
 * created) or counts differently. Customer-only: the SQL carries the view's
 * filter literals.
 */
export function mergeSourceRoute(
  schema: DiscoveredSchema,
  dataset: Dataset,
  measure: BaseMeasure,
  tenant?: string,
) {
  const target = String(dataset.source);
  if (tenant)
    throw new NoVerifierError(
      "Tenant-scoped stored states need a tenant-specific source verifier.",
    );
  if (measure.filters.length)
    throw new NoVerifierError("A merge measure with filters has no source route.");
  const views = schema.tables.filter(
    (table) =>
      familyOf(table.engine) === "MaterializedView" && table.engineMetadata?.target === target,
  );
  if (!views.length)
    throw new NoVerifierError(
      `No materialized view in this database fills ${target}, so its stored states can't be compared with their source.`,
    );
  if (views.length > 1)
    throw new NoVerifierError(
      `More than one view fills ${target}, so no single source accounts for its stored states.`,
    );
  const definition = views[0]!.viewDefinition;
  if (!definition)
    throw new NoVerifierError(
      `The view that fills ${target} couldn't be read as a simple aggregation, so its stored states can't be checked against their source.`,
    );
  const column = resolveFieldColumn(dataset, measure.field);
  const state = definition.states.find((item) => item.column === column);
  if (!state || state.fn !== measure.stateFunction)
    throw new NoVerifierError(
      `The view that fills ${target} doesn't store ${column} with ${measure.stateFunction ?? "this function"}.`,
    );
  const targetTable = schema.tables.find((table) => table.name === target && table.supported);
  const sourceTable = schema.tables.find(
    (table) => table.name === definition.source && table.supported,
  );
  const has = (table: typeof targetTable, name: string) =>
    Boolean(table?.columns.some((item) => item.name === name && item.supported));
  if (
    !targetTable ||
    !sourceTable ||
    !definition.groups.every((group) => has(targetTable, group.column)) ||
    !definition.groups.every((group) => has(sourceTable, group.sourceColumn)) ||
    !definition.where.every((item) => has(sourceTable, item.column)) ||
    (state.argument !== undefined && !has(sourceTable, state.argument))
  )
    throw new NoVerifierError(
      `The view's source ${definition.source} or its columns weren't discovered, so there is no source route.`,
    );

  const sourceFamily =
    sourceTable.engineMetadata?.family ?? familyOf(sourceTable.engine) ?? "unknown";
  // A Null, Kafka or Buffer source passes rows to the view without keeping them.
  if (!sourceFamily.endsWith("MergeTree"))
    throw new NoVerifierError(
      `The view reads ${definition.source}, a ${sourceFamily} table that doesn't keep the rows it passed on, so its stored states can't be compared with it.`,
    );

  const keys = definition.groups.map((group) => quote(group.column)).join(", ");
  const sourceKeys = definition.groups
    .map((group) =>
      group.bucket ? `${group.bucket}(${quote(group.sourceColumn)})` : quote(group.sourceColumn),
    )
    .join(", ");
  // Leave out groups still being written: their source and stored rows are read a moment apart.
  const typeOf = (name: string) => targetTable.columns.find((item) => item.name === name)?.type;
  const timed = definition.groups.filter(
    (group) => group.bucket || /\bDate(?:Time)?(?:32|64)?\b/.test(typeOf(group.column) ?? ""),
  );
  const settled = timed.map((group) =>
    group.bucket
      ? `${quote(group.column)} < ${group.bucket}(now() - INTERVAL 1 DAY)`
      : `${quote(group.column)} < now() - INTERVAL 1 DAY`,
  );
  // The latest groups by time first, so a daily view compares its latest settled days.
  const latest = [...timed, ...definition.groups.filter((group) => !timed.includes(group))]
    .map((group) => `${quote(group.column)} DESC`)
    .join(", ");
  const where = [
    ...definition.where.map((item) =>
      item.literal === undefined
        ? `${quote(item.column)} IS NOT NULL`
        : `${quote(item.column)} ${item.operator} ${item.literal}`,
    ),
    `tuple(${sourceKeys}) IN (SELECT tuple(${keys}) FROM hq_groups)`,
  ];
  const plain = state.argument ? `${state.fn}(${quote(state.argument)})` : `${state.fn}()`;
  const stored = quote(column!);
  const sql = `WITH hq_groups AS (SELECT DISTINCT ${keys} FROM ${quoteTableName(target)}${settled.length ? ` WHERE ${settled.join(" AND ")}` : ""} ORDER BY ${latest} LIMIT ${MERGE_CHECK_GROUPS}) SELECT p.value AS primary_value, s.value AS secondary_value, p.rows AS primary_rows, s.rows AS secondary_rows, p.populated AS populated, 1 AS complete, p.groups AS groups FROM (SELECT toString(${state.fn}Merge(${stored})) AS value, toString(count()) AS rows, toString(count(${stored})) AS populated, toString(uniqExact(tuple(${keys}))) AS groups FROM ${quoteTableName(target)} WHERE tuple(${keys}) IN (SELECT tuple(${keys}) FROM hq_groups)) AS p CROSS JOIN (SELECT toString(${plain}) AS value, toString(count()) AS rows FROM ${quoteTableName(definition.source)} WHERE ${where.join(" AND ")}) AS s FORMAT JSONEachRow`;
  return {
    sql,
    source: definition.source,
    call: plain.replaceAll("`", ""),
    type: sourceTable.columns.find((item) => item.name === state.argument)?.type,
  };
}
