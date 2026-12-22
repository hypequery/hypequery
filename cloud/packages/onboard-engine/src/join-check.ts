import {
  MIN_SAMPLE_PARTITION_ROWS,
  type DiscoveredSchema,
  type DiscoveredTable,
} from "./introspection";
import { parseSource, sourceOf } from "./table-ref";
import {
  quoteSampleIdentifier as quote,
  recentSampleScope,
  type SampleScope,
} from "./bounded-sample";
import {
  attributeColumn,
  currentRows,
  entityMatch,
  formatCount,
  formatShare,
  JOIN_CANDIDATE_LIMITS,
  joinReadLimits,
  JoinReadCeilingError,
  keyColumn,
  keyFamily,
  proofCount,
  referenceEntity,
  repeatedKeyReason,
  sourceFamily,
  splitColumn,
  type JoinKey,
  type JoinQuery,
  type JoinRead,
  type JoinReadLimits,
} from "./join-sql";

/**
 * Split the match rate by a low-cardinality column: of the child table, or of
 * a table the child reaches through a many-to-one key (`via`).
 */
export type JoinSplitSpec = {
  table: string;
  column: string;
  via?: { childColumn: string; parentColumn: string };
};
export type JoinCheckRequest = {
  child: JoinKey;
  parent: JoinKey;
  split?: JoinSplitSpec;
  /** A validated query-history prior: a signal for the dense-integer decoy guard. */
  observed?: boolean;
};
export type JoinSplitGroup = {
  /** The split column's value; customer data unless the column's type declares it. */
  value: string | null;
  childRows: number;
  matchedRows: number;
};
export type JoinSplit = JoinSplitSpec & {
  groups: JoinSplitGroup[];
  /** More values than a split reports: not a low-cardinality split. */
  truncated: boolean;
  /** Some values match fully and others not at all: the key depends on this column. */
  conditional: boolean;
};
export type JoinCheck = {
  child: JoinKey;
  parent: JoinKey;
  status: "measured" | "skipped";
  reason: string;
  scope?: SampleScope;
  childRows?: number;
  childKeys?: number;
  matchedKeys?: number;
  matchedRows?: number;
  /** Distinct sampled child keys found in the parent. */
  containment?: number;
  parentRows?: number;
  parentKeys?: number;
  /** Distinct parent keys that appear on more than one current row. */
  repeatedKeys?: number;
  /** Exactly unique: every current, non-null parent row has its own key. */
  unique?: boolean;
  parentUniqueness?: number;
  /** Sampled child rows whose key matches more than one parent row. */
  fanOutRows?: number;
  /**
   * Both key sets are dense integer ranges (at least 95% of their span);
   * measured only where the decoy guard applies.
   */
  denseIntegerRange?: boolean;
  /**
   * Dense integer ranges with no entity name, query-history prior or agreeing
   * attribute: the overlap may be coincidence (the decoy guard).
   */
  decoyRisk?: boolean;
  attributeAgreement?: { column: string; share: number };
  split?: JoinSplit;
  /** Customer-only: SQL and counts, never key values. */
  proof?: { sql: string; result: Record<string, number | string>; at: string };
};

const tableOf = (schema: DiscoveredSchema, name: string) => {
  const table = schema.tables.find((item) => item.name === name && item.supported);
  if (!table) throw new Error(`No supported table "${name}".`);
  return table;
};
function key(table: DiscoveredTable, column: string) {
  const found = keyColumn(table, column);
  if (!found) throw new Error(`${table.name}.${column} isn't a supported key column.`);
  return found;
}
/** An entity-named key is its own signal against coincidentally overlapping integer ranges. */
export const namedJoin = (child: JoinKey, parent: JoinKey) =>
  entityMatch(child.column, parent.table) ||
  referenceEntity(child.column, parent.table) ||
  // A hierarchy within one table: `parent_org_id → org_id`.
  (child.table === parent.table &&
    child.column.toLowerCase() === `parent_${parent.column.toLowerCase()}`);

const PARTITION_ID = /^[A-Za-z0-9_-]{1,128}$/;
const stringLiteral = (value: string) =>
  `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

/** Partitioned tables whose saved schema has no recent partition to sample. */
function missingRecentPartition(schema: DiscoveredSchema, tables: readonly string[]) {
  return schema.tables.filter(
    (table) =>
      tables.includes(table.name) &&
      table.supported &&
      table.partitionKey &&
      !table.recentPartitionId &&
      parseSource(table.name) !== null,
  );
}

/**
 * Discovery's choice of sample partition (the most recently modified with at
 * least MIN_SAMPLE_PARTITION_ROWS rows, else the most recently modified), for
 * named tables only, as one row of parallel arrays: join probes run with
 * `max_result_rows = 1`. Undefined when every table already has one.
 */
export function recentPartitionsSql(
  schema: DiscoveredSchema,
  tables: readonly string[],
): string | undefined {
  const missing = missingRecentPartition(schema, tables);
  if (missing.length === 0) return undefined;
  const pairs = missing.map((table) => {
    const ref = parseSource(table.name)!;
    return `(${stringLiteral(ref.database ?? schema.database)}, ${stringLiteral(ref.name)})`;
  });
  return `SELECT groupArray(database) AS databases, groupArray(table) AS tables, groupArray(recent_partition_id) AS partitions FROM (SELECT database, table, argMax(partition_id, tuple(partition_rows >= ${MIN_SAMPLE_PARTITION_ROWS}, modified, partition_id)) AS recent_partition_id FROM (SELECT database, table, partition_id, max(modification_time) AS modified, sum(rows) AS partition_rows FROM system.parts WHERE active AND (database, table) IN (${pairs.join(", ")}) GROUP BY database, table, partition_id) GROUP BY database, table) FORMAT JSONEachRow`;
}

/**
 * A schema saved before discovery recorded `recentPartitionId` (or saved when
 * system.parts couldn't be read) has partitioned tables with nothing to
 * sample, and every join from them would be skipped. One small system.parts
 * query fills them in for these checks; the saved schema is unchanged. On any
 * failure the schema comes back as it was, and those joins skip as before.
 */
export async function fillRecentPartitions(
  schema: DiscoveredSchema,
  tables: readonly string[],
  query: JoinQuery,
  timeoutMs: number = JOIN_CANDIDATE_LIMITS.timeoutMs,
): Promise<{ schema: DiscoveredSchema; queried: boolean }> {
  const sql = recentPartitionsSql(schema, tables);
  if (!sql) return { schema, queried: false };
  const found = new Map<string, string>();
  try {
    const row = JSON.parse((await query(sql, timeoutMs)).trim()) as Record<string, unknown>;
    const { databases, tables: names, partitions } = row;
    if (!Array.isArray(databases) || !Array.isArray(names) || !Array.isArray(partitions))
      throw new Error("Invalid partition lookup");
    partitions.forEach((id: unknown, index) => {
      const database: unknown = databases[index],
        name: unknown = names[index];
      if (
        typeof database === "string" &&
        typeof name === "string" &&
        typeof id === "string" &&
        PARTITION_ID.test(id)
      )
        found.set(sourceOf(database, name, schema.database), id);
    });
  } catch {
    return { schema, queried: true };
  }
  if (found.size === 0) return { schema, queried: true };
  return {
    schema: {
      ...schema,
      tables: schema.tables.map((table) =>
        !table.recentPartitionId && found.has(table.name)
          ? { ...table, recentPartitionId: found.get(table.name)! }
          : table,
      ),
    },
    queried: true,
  };
}

/** Keys (`key-sample`) or rows (`row-sample`) hashing into 1/modulus, from every partition. */
function spreadScope(child: DiscoveredTable, kind: "key-sample" | "row-sample"): SampleScope {
  const rows = child.rows ?? 0;
  return {
    kind,
    modulus: Math.max(1, Math.ceil(rows / JOIN_CANDIDATE_LIMITS.rows)),
    maxRows: JOIN_CANDIDATE_LIMITS.rows,
  };
}

/**
 * A split reads the child across every partition (a key-hash sample), so a
 * value only some periods carry is seen; otherwise the most recently modified
 * partition is the sample.
 */
function childScope(child: DiscoveredTable, split: boolean): SampleScope | undefined {
  if (!split) return recentSampleScope(child, JOIN_CANDIDATE_LIMITS.rows);
  return spreadScope(child, "key-sample");
}

/**
 * The sample a check reads. A child larger than the sample is read as a row
 * sample across the whole table when that fits the read ceiling: its first
 * rows in sort order, or one recent partition's, can all be one tenant
 * (`responses` sorted by org_id: one organisation of 13), whose keys all match
 * or are all empty. Rows, not keys: a key with few values (`project_id`, 67)
 * hashed 1 in 189 samples almost none of them. Otherwise, the recent
 * partition as before.
 */
export function joinCheckSql(schema: DiscoveredSchema, request: JoinCheckRequest) {
  const child = tableOf(schema, request.child.table);
  if (!request.split && child.rows !== undefined && child.rows > JOIN_CANDIDATE_LIMITS.rows) {
    try {
      return plannedJoinCheck(schema, request, spreadScope(child, "row-sample"));
    } catch (error) {
      if (!(error instanceof JoinReadCeilingError)) throw error;
    }
  }
  const scope = childScope(child, Boolean(request.split));
  if (!scope)
    throw new Error(
      "Most recently modified partition metadata is unavailable; no oldest-row fallback.",
    );
  return plannedJoinCheck(schema, request, scope);
}

/**
 * One bounded query. The parent is grouped by key once (its rows, keys and
 * repeated keys) and joined to the sampled child keys, so a parent is read
 * whole once however many facts are measured; attribute agreement and a split
 * read only parent rows whose key is among the sampled child keys.
 */
function plannedJoinCheck(schema: DiscoveredSchema, request: JoinCheckRequest, scope: SampleScope) {
  const child = tableOf(schema, request.child.table),
    parent = tableOf(schema, request.parent.table);
  const a = key(child, request.child.column),
    b = key(parent, request.parent.column);
  if (keyFamily(a) !== keyFamily(b))
    throw new Error(`${child.name}.${a.name} and ${parent.name}.${b.name} have different types.`);
  const split = request.split;
  // The decoy guard: integer keys without an entity name or history prior need their ranges
  // and an agreeing attribute measured. Named or observed keys skip that per-key work.
  const integer =
    keyFamily(a) === "integer" && !request.observed && !namedJoin(request.child, request.parent);
  const attribute = integer ? attributeColumn(child, parent, [a.name, b.name]) : undefined;
  const reads: JoinRead[] = [];
  const childRead: JoinRead["kind"] =
    scope.kind === "key-sample" ||
    scope.kind === "row-sample" ||
    sourceFamily(child) !== "MergeTree"
      ? "full"
      : "sample";
  let childSource: string,
    via: DiscoveredTable | undefined,
    group = "";
  const own = [a.name, ...(attribute ? [attribute] : [])];
  if (!split) childSource = currentRows(child, own, scope);
  else if (!split.via) {
    if (split.table !== child.name || !splitColumn(child, split.column))
      throw new Error(
        `${split.table}.${split.column} isn't a low-cardinality column of ${child.name}.`,
      );
    childSource = currentRows(child, [...own, split.column], scope);
    group = `, toString(${quote(split.column)}) AS g`;
  } else {
    via = tableOf(schema, split.table);
    key(child, split.via.childColumn);
    key(via, split.via.parentColumn);
    if (!splitColumn(via, split.column))
      throw new Error(`${via.name}.${split.column} isn't a low-cardinality column.`);
    if (split.column === a.name) throw new Error("Split by a column other than the key.");
    // LEFT ANY: a repeated via key must not multiply the child rows being split; rows that don't
    // reach the via table have no value to split by. The marker works without join_use_nulls.
    childSource = `SELECT ${own.map((name) => `c.${quote(name)} AS ${quote(name)}`).join(", ")}, v.${quote(split.column)} AS ${quote(split.column)} FROM (${currentRows(child, [...own, split.via.childColumn], scope)}) AS c LEFT ANY JOIN (SELECT *, 1 AS via_hit FROM (${currentRows(via, [split.via.parentColumn, split.column])})) AS v ON c.${quote(split.via.childColumn)} = v.${quote(split.via.parentColumn)} WHERE v.via_hit = 1`;
    group = `, toString(${quote(split.column)}) AS g`;
  }
  // Every embedding of child_rows reads the child (and any via table) again.
  const childRows = () => {
    reads.push({ table: child, kind: childRead });
    if (via) reads.push({ table: via, kind: "full" });
    return "child_rows";
  };
  const parentFull = (columns: string[]) => {
    reads.push({ table: parent, kind: "full" });
    return currentRows(parent, columns);
  };
  const k = quote(a.name),
    pk = quote(b.name);
  // Integer spans come from each key's own value (`v`), aggregated once per key.
  const span = (prefix: string, value: string, hit: string) =>
    integer
      ? `, toString(toDecimal256(maxIf(${value}, ${hit} = 1), 0) - toDecimal256(minIf(${value}, ${hit} = 1), 0) + 1) AS ${prefix}_span`
      : "";
  const value = integer ? ", any(v) AS v" : "";
  const sampledKeys = () => `toString(${pk}) IN (SELECT k FROM ${childRows()})`;
  // A split carries each sampled row's value with its key (`gs`; a tuple keeps NULL), so the
  // per-value match rate comes from the same single read of the child and the parent.
  const keysCte = `child_keys AS (SELECT k, count() AS cn${value}${split ? ", groupArray(tuple(g)) AS gs" : ""}, 1 AS c_hit FROM ${childRows()} GROUP BY k), parent_keys AS (SELECT toString(${pk}) AS k, count() AS pn${integer ? `, any(${pk}) AS v` : ""}, 1 AS p_hit FROM (${parentFull([b.name])}) WHERE isNotNull(${pk}) GROUP BY k), keys AS (SELECT ${integer ? "p.v AS pv, c.v AS cv, " : ""}ifNull(p.pn, 0) AS pn, p.p_hit AS p_hit, ifNull(c.cn, 0) AS cn${split ? ", c.gs AS gs" : ""}, c.c_hit AS c_hit FROM parent_keys AS p FULL OUTER JOIN child_keys AS c ON p.k = c.k)`;
  const groups = JOIN_CANDIDATE_LIMITS.splitGroups + 1;
  const splitArrays = split
    ? ", groupArrayArrayIf(gs, c_hit = 1) AS split_all, groupArrayArrayIf(gs, c_hit = 1 AND p_hit = 1) AS split_matched"
    : "";
  const measured = `SELECT sumIf(cn, c_hit = 1) AS child_rows, countIf(c_hit = 1) AS child_keys, countIf(c_hit = 1 AND p_hit = 1) AS matched_keys, sumIf(cn, c_hit = 1 AND p_hit = 1) AS matched_rows, sumIf(cn, c_hit = 1 AND pn > 1) AS fanout_rows, sumIf(pn, p_hit = 1) AS parent_rows, countIf(p_hit = 1) AS parent_keys, countIf(pn > 1) AS repeated_keys${span("child", "cv", "c_hit")}${span("parent", "pv", "p_hit")}${splitArrays} FROM keys`;
  // Largest groups first, then by value, as many as a split reports plus one to detect more.
  const splitGroups = split
    ? `, arraySlice(arraySort(x -> (-x.2, x.1), arrayMap(v -> tuple(v.1, countEqual(split_all, v), countEqual(split_matched, v)), arrayDistinct(split_all))), 1, ${groups}) AS split_groups`
    : "";
  const attributeSql = attribute
    ? ` CROSS JOIN (SELECT countIf(isNotNull(c.a) AND isNotNull(p.a)) AS attribute_compared, countIf(isNotNull(c.a) AND isNotNull(p.a) AND c.a = p.a) AS attribute_matches, uniqExact(c.a) AS child_attribute_values, uniqExact(p.a) AS parent_attribute_values FROM (SELECT toString(${pk}) AS k, toString(${quote(attribute)}) AS a FROM (${parentFull([b.name, attribute])}) WHERE isNotNull(${pk}) AND ${sampledKeys()}) AS p ALL INNER JOIN ${childRows()} AS c ON p.k = c.k) AS attr`
    : "";
  const sql = `WITH child_rows AS (SELECT toString(${k}) AS k${integer ? `, ${k} AS v` : ""}${attribute ? `, toString(${quote(attribute)}) AS a` : ""}${group} FROM (${childSource}) WHERE isNotNull(${k})), ${keysCte} SELECT *${split ? " EXCEPT (split_all, split_matched)" : ""}${splitGroups} FROM (${measured}) AS m${attributeSql} FORMAT JSONEachRow`;
  return { sql, scope, integer, attribute, limits: joinReadLimits(reads) };
}

/** A group decides when it has enough rows to read a rate from. */
const SPLIT_MIN_ROWS = 5;
export function conditionalSplit(groups: readonly JoinSplitGroup[]) {
  const decisive = groups.filter((group) => group.childRows >= SPLIT_MIN_ROWS);
  const rate = (group: JoinSplitGroup) => group.matchedRows / group.childRows;
  return (
    decisive.some((group) => rate(group) >= 0.95) && decisive.some((group) => rate(group) <= 0.05)
  );
}

function parseGroups(value: unknown): { groups: JoinSplitGroup[]; truncated: boolean } {
  if (!Array.isArray(value)) throw new Error("Invalid split proof");
  const groups = value.map((item): JoinSplitGroup => {
    if (!Array.isArray(item) || item.length !== 3) throw new Error("Invalid split proof");
    const [group, rows, matched] = item as [unknown, unknown, unknown];
    if (group !== null && typeof group !== "string") throw new Error("Invalid split proof");
    const childRows = proofCount(rows),
      matchedRows = proofCount(matched);
    if (matchedRows > childRows) throw new Error("Invalid split proof");
    return { value: group === null ? null : group.slice(0, 80), childRows, matchedRows };
  });
  return {
    groups: groups.slice(0, JOIN_CANDIDATE_LIMITS.splitGroups),
    truncated: groups.length > JOIN_CANDIDATE_LIMITS.splitGroups,
  };
}

const DECOY_REASON =
  "both keys are dense integer ranges that overlap, with no entity name, query history or agreeing attribute to show they mean the same thing, so the match may be a coincidence";

/** Plain-language evidence for the model and the cards; counts and names only. */
export function joinCheckSummary(check: JoinCheck) {
  if (check.status !== "measured") return check.reason;
  const parts = [
    `${formatShare(check.containment ?? 0)} of ${formatCount(check.childKeys ?? 0)} sampled ${check.child.column} values match ${check.parent.table}.${check.parent.column}`,
    check.unique
      ? `${check.parent.column} is unique in ${check.parent.table}`
      : repeatedKeyReason({
          child: check.child,
          parent: check.parent,
          parentRows: check.parentRows ?? 0,
          parentKeys: check.parentKeys ?? 0,
          repeatedKeys: check.repeatedKeys ?? 0,
          fanOutRows: check.fanOutRows ?? 0,
          childRows: check.childRows ?? 0,
        }),
  ];
  if (check.decoyRisk) parts.push(DECOY_REASON);
  if (check.split?.conditional) {
    const full = check.split.groups.filter(
      (group) => group.childRows >= SPLIT_MIN_ROWS && group.matchedRows / group.childRows >= 0.95,
    );
    parts.push(
      `the match depends on ${check.split.table}.${check.split.column}: ${full.length} of ${check.split.groups.length} values match fully and others don't`,
    );
  }
  return `${parts.join("; ")}.`;
}

export async function checkJoin(
  schema: DiscoveredSchema,
  request: JoinCheckRequest,
  query: JoinQuery,
  now = Date.now,
  timeoutMs: number = JOIN_CANDIDATE_LIMITS.timeoutMs,
): Promise<JoinCheck> {
  const base = { child: request.child, parent: request.parent };
  try {
    const planned = joinCheckSql(schema, request);
    const parsed: unknown = JSON.parse(
      (await query(planned.sql, timeoutMs, planned.limits)).trim(),
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("Invalid proof");
    const row = parsed as Record<string, unknown>;
    const childRows = proofCount(row.child_rows),
      childKeys = proofCount(row.child_keys),
      matchedKeys = proofCount(row.matched_keys),
      matchedRows = proofCount(row.matched_rows),
      fanOutRows = proofCount(row.fanout_rows),
      parentRows = proofCount(row.parent_rows),
      parentKeys = proofCount(row.parent_keys),
      repeatedKeys = proofCount(row.repeated_keys);
    if (
      childRows > JOIN_CANDIDATE_LIMITS.rows ||
      childKeys > childRows ||
      matchedKeys > childKeys ||
      matchedRows > childRows ||
      fanOutRows > matchedRows ||
      parentKeys > parentRows ||
      repeatedKeys > parentKeys ||
      parentRows > planned.limits.maxRowsRead
    )
      throw new Error("Invalid coverage");
    const split = request.split ? parseGroups(row.split_groups) : undefined;
    const result: Record<string, number | string> = {
      child_rows: childRows,
      child_keys: childKeys,
      matched_keys: matchedKeys,
      matched_rows: matchedRows,
      fanout_rows: fanOutRows,
      parent_rows: parentRows,
      parent_keys: parentKeys,
      repeated_keys: repeatedKeys,
    };
    let dense = false;
    if (planned.integer) {
      if (
        ![row.child_span, row.parent_span].every(
          (value) => typeof value === "string" && /^\d+$/.test(value),
        )
      )
        throw new Error("Invalid range proof");
      const childSpan = BigInt(row.child_span as string),
        parentSpan = BigInt(row.parent_span as string);
      result.child_span = String(childSpan);
      result.parent_span = String(parentSpan);
      dense =
        childSpan > 0n &&
        parentSpan > 0n &&
        BigInt(childKeys) * 100n >= childSpan * 95n &&
        BigInt(parentKeys) * 100n >= parentSpan * 95n;
    }
    const compared = planned.attribute ? proofCount(row.attribute_compared) : 0,
      matches = planned.attribute ? proofCount(row.attribute_matches) : 0;
    if (matches > compared || compared > childRows * Math.max(1, parentRows))
      throw new Error("Invalid attribute proof");
    let attributeValues = { child: 0, parent: 0 };
    if (planned.attribute) {
      attributeValues = {
        child: proofCount(row.child_attribute_values),
        parent: proofCount(row.parent_attribute_values),
      };
      result.attribute_compared = compared;
      result.attribute_matches = matches;
      result.child_attribute_values = attributeValues.child;
      result.parent_attribute_values = attributeValues.parent;
    }
    const agreement = compared ? matches / compared : undefined;
    const decoyRisk =
      dense &&
      !request.observed &&
      !namedJoin(request.child, request.parent) &&
      (agreement === undefined ||
        agreement < 0.5 ||
        attributeValues.child < 2 ||
        attributeValues.parent < 2);
    const check: JoinCheck = {
      ...base,
      status: childRows && parentRows ? "measured" : "skipped",
      reason: "",
      scope: planned.scope,
      childRows,
      childKeys,
      matchedKeys,
      matchedRows,
      containment: childKeys ? matchedKeys / childKeys : 0,
      parentRows,
      parentKeys,
      repeatedKeys,
      unique: parentRows > 0 && parentRows === parentKeys,
      parentUniqueness: parentRows ? parentKeys / parentRows : 0,
      fanOutRows,
      ...(planned.integer ? { denseIntegerRange: dense, decoyRisk } : {}),
      ...(planned.attribute && agreement !== undefined
        ? { attributeAgreement: { column: planned.attribute, share: agreement } }
        : {}),
      ...(split && request.split
        ? {
            split: {
              ...request.split,
              ...split,
              conditional: !split.truncated && conditionalSplit(split.groups),
            },
          }
        : {}),
      proof: { sql: planned.sql, result, at: new Date(now()).toISOString() },
    };
    check.reason =
      check.status === "measured"
        ? joinCheckSummary(check)
        : "The sampled child rows or the parent table had no keys to compare.";
    return check;
  } catch (error) {
    const why =
      error instanceof Error && error.message
        ? error.message.slice(0, 300)
        : "The bounded query failed or returned incomplete proof.";
    return {
      ...base,
      status: "skipped",
      reason: `${why}${/[.!?]$/.test(why) ? "" : "."} The join wasn't measured.`,
    };
  }
}

/**
 * Whether a many-to-one or one-to-one join is safe on this evidence: the target
 * key is exactly unique, most sampled keys match, and an integer match isn't
 * a coincidence of dense ranges. Anything else is a question for the user,
 * never a silent add or refusal.
 */
export function joinProblem(check: JoinCheck | undefined): string | null {
  if (!check) return "No check_join evidence for this key pair.";
  if (check.status !== "measured") return `The join couldn't be measured: ${check.reason}`;
  if (!check.unique) return joinCheckSummary(check);
  if ((check.containment ?? 0) < 0.6) return joinCheckSummary(check);
  if (check.decoyRisk) return joinCheckSummary(check);
  return null;
}

export type { JoinReadLimits };
