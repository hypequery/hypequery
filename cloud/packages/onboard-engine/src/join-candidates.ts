import type { MeasureCheck } from "./measure-checks";
import { rowResolutionFor } from "./row-resolution";
import { createHash } from "node:crypto";
import type { DiscoveredColumn, DiscoveredSchema, DiscoveredTable } from "./introspection";
import { grainKeyColumns, type SampleScope } from "./bounded-sample";
import {
  entityMatch,
  JOIN_CANDIDATE_LIMITS,
  keyColumn as supportedColumn,
  keyFamily as family,
  referenceEntity,
  referenceNamed,
  repeatedKeyReason,
  sortingKeyColumns,
  sourceFamily,
  splitColumn,
  timestampColumn,
  type JoinKey,
  type JoinQuery,
} from "./join-sql";
import {
  checkJoin,
  fillRecentPartitions,
  joinCheckSql,
  type JoinCheck,
  type JoinCheckRequest,
  type JoinSplit,
  type JoinSplitSpec,
} from "./join-check";
export { entityMatch, JOIN_CANDIDATE_LIMITS, type JoinKey };
/** Thrown by the query function when a probe must not run; its message is the reason. */
export class JoinCheckRefused extends Error {}
export type JoinHint = { child: JoinKey; parent: JoinKey; source: "query-history" | "declared" };
export type JoinCandidate = {
  id: string;
  child: JoinKey;
  parent: JoinKey;
  /**
   * "key": a reference column (`*_ref`, `*_key`, `*_id`) against a parent key:
   * the same-named column, the entity's id (`order_ref → orders.order_id`) or
   * a single-column sorting key.
   */
  sources: ("name" | "key" | "query-history" | "declared")[];
  entityNameMatch: boolean;
  fingerprint: string;
  outcome: "proposed" | "rejected" | "skipped";
  reason: string;
  cardinality?: "1:1" | "N:1" | "1:N" | "N:M";
  containment?: number;
  parentUniqueness?: number;
  /** Distinct parent keys on more than one current row; a many-to-one join needs none. */
  repeatedParentKeys?: number;
  /** Sampled child rows whose key matches more than one parent row. */
  fanOutRows?: number;
  /**
   * The match rate split by a low-cardinality column, when only some rows
   * match. Measured on a key sample across every partition.
   */
  split?: JoinSplit;
  /** Both key sets are dense integer ranges. */
  denseIntegerDecoy?: boolean;
  /** Dense ranges with no independent signal: the decoy guard refused the join. */
  decoyRisk?: boolean;
  attributeAgreement?: { column: string; share: number };
  scope?: SampleScope;
  /** SQL, counts and decisions are customer-only; no sampled key values are returned. */
  proof?: { sql: string; result: Record<string, string | number>; at: string };
  acceptanceBlocked?: string;
  /** Checks against a temporary relationship, not verification of the current contract until accepted. */
  fanOutProof?: readonly MeasureCheck[];
  decision?: {
    kind: "accepted" | "rejected";
    userId: string;
    at: string;
    dataset?: string;
    relationship?: string;
  };
};
export type JoinCandidateReport = {
  candidates: JoinCandidate[];
  fingerprint: string;
  queries: number;
  omitted: number;
  skippedTables?: readonly string[];
  at: string;
};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Too few distinct values to be a key, by discovery's sampled stats. The
 * stats are a few rows, so three cases say nothing about cardinality: a
 * sparse reference column (`booking_ref`, set for one source) may sample no
 * values; a child's sorting-key column is sampled in key order
 * (`responses.org_id` looks like 2 values of 13); and a small parent read
 * whole is a key when every row is a distinct value (`organizations.org_id`,
 * 14 rows). A parent's sorting-key column with few values is still no key:
 * `responses.org_id` isn't what `comments.org_id` points at.
 */
function few(table: DiscoveredTable, column: DiscoveredColumn, role: "child" | "parent") {
  const distinct = column.stats?.distinct ?? 20;
  if (distinct >= 20) return false;
  if (distinct === 0 && referenceNamed(column.name)) return false;
  if (role === "child") return !sortingKeyColumns(table).includes(column.name);
  return !(table.rows !== undefined && distinct > 0 && distinct >= table.rows);
}

/** The same two columns the other way round: `responses → comments` for `comments → responses`. */
const reverseKey = (candidate: Pick<JoinCandidate, "child" | "parent">) =>
  JSON.stringify([candidate.parent, candidate.child]);
const ownKey = (candidate: Pick<JoinCandidate, "child" | "parent">) =>
  JSON.stringify([candidate.child, candidate.parent]);
/** The key names the parent table: `response_id → responses`, `order_ref → orders`. */
const namesParent = (candidate: JoinCandidate) =>
  candidate.entityNameMatch || referenceEntity(candidate.child.column, candidate.parent.table);

/**
 * Both directions of a pair are generated. Where only one direction's key
 * names its parent (`comments.response_id → responses`), that is the join and
 * the other isn't checked. Hinted candidates are always kept.
 */
function oneDirection(candidates: JoinCandidate[]) {
  const byKey = new Map(candidates.map((candidate) => [ownKey(candidate), candidate]));
  return candidates.filter((candidate) => {
    const reverse = byKey.get(reverseKey(candidate));
    if (!reverse || candidate.sources.some((source) => source !== "name" && source !== "key"))
      return true;
    return namesParent(candidate) || !namesParent(reverse);
  });
}

/**
 * After the checks, one row per pair: a proposed join over its reverse, then a
 * measured one over a skipped one, then the key that names its parent, then
 * the more unique parent. Ticking both directions would add the relationship
 * twice.
 */
function oneRowPerPair(checked: JoinCandidate[]) {
  const score = (candidate: JoinCandidate) => [
    candidate.outcome === "proposed" ? 2 : candidate.proof ? 1 : 0,
    Number(namesParent(candidate)),
    candidate.parentUniqueness ?? 0,
  ];
  const better = (a: JoinCandidate, b: JoinCandidate) => {
    const [x, y] = [score(a), score(b)];
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
    return a.id < b.id;
  };
  const byKey = new Map(checked.map((candidate) => [ownKey(candidate), candidate]));
  return checked.filter((candidate) => {
    const reverse = byKey.get(reverseKey(candidate));
    if (!reverse || candidate.child.table === candidate.parent.table) return true;
    return better(candidate, reverse);
  });
}
export const joinCandidateFingerprint = (schema: DiscoveredSchema) =>
  hash([schema.database, schema.tables]);
const rank = (candidate: JoinCandidate) =>
  Number(candidate.sources.includes("query-history")) * 8 +
  Number(candidate.sources.includes("declared")) * 4 +
  Number(candidate.entityNameMatch) * 2 +
  Number(candidate.sources.includes("key"));
/**
 * Metadata can propose a key pair; it cannot establish a relationship. Tables
 * of every allowed database are paired alike: `hq_retail.orders` is a table
 * key like `orders` (decision 0018).
 */
export function joinCandidates(
  schema: DiscoveredSchema,
  selectedTables: readonly string[],
  hints: readonly JoinHint[] = [],
) {
  const fingerprint = joinCandidateFingerprint(schema);
  const selected = schema.tables
    .filter((table) => table.supported && selectedTables.includes(table.name))
    .slice(0, JOIN_CANDIDATE_LIMITS.tables);
  const candidates = new Map<string, JoinCandidate>();
  const add = (
    child: JoinKey,
    parent: JoinKey,
    prior: JoinCandidate["sources"][number],
    self = false,
  ) => {
    const left = selected.find((table) => table.name === child.table),
      right = selected.find((table) => table.name === parent.table);
    const a = left && supportedColumn(left, child.column),
      b = right && supportedColumn(right, parent.column);
    const hinted = prior === "query-history" || prior === "declared";
    if (
      !left ||
      !right ||
      // A table joins itself only by the parent_* convention below.
      (left === right) !== self ||
      !a ||
      !b ||
      family(a) !== family(b) ||
      // Timestamps share names across tables (`submitted_at`) without being keys.
      (!hinted && (timestampColumn(a) || timestampColumn(b))) ||
      (prior !== "query-history" && !self && (few(left, a, "child") || few(right, b, "parent")))
    )
      return;
    const id = hash([child, parent]);
    const found = candidates.get(id);
    if (found) {
      if (!found.sources.includes(prior)) found.sources.push(prior);
      return;
    }
    candidates.set(id, {
      id,
      child,
      parent,
      sources: [prior],
      entityNameMatch: entityMatch(child.column, parent.table),
      fingerprint,
      outcome: "skipped",
      reason: "Candidate has not been checked.",
    });
  };
  // Validated observed/declared hints lead; no raw query text enters this module.
  for (const hint of hints) add(hint.child, hint.parent, hint.source);
  for (const child of selected)
    for (const column of child.columns.filter((item) => item.supported && family(item)))
      for (const parent of selected) {
        if (child === parent) continue;
        // `org_unit_id` names `org_units`, keyed by `unit_id`: the entity's id, or the leading
        // sorting-key column the reference ends with.
        const leading = sortingKeyColumns(parent)[0];
        for (const target of parent.columns.filter(
          (item) =>
            item.name === column.name ||
            (entityMatch(column.name, parent.name) &&
              (item.name === "id" ||
                (item.name === leading &&
                  referenceNamed(item.name) &&
                  column.name.endsWith(`_${item.name}`)))),
        )) {
          const pair = [
            { table: child.name, column: column.name },
            { table: parent.name, column: target.name },
          ] as const;
          add(...pair, "name");
          // A reference column against the same-named column, wherever it sits in the parent's
          // sorting key (`responses.booking_ref → bookings`, sorted by flight_id, booking_ref).
          if (referenceNamed(column.name)) add(...pair, "key");
        }
      }
  // A reference column (`customer_ref`) may point at a table keyed by a differently named id:
  // the entity's id (`order_ref → orders.order_id`) or a single-column sorting key
  // (`customer_ref → subscribers.subscriber_id`).
  for (const child of selected)
    for (const column of child.columns.filter(
      (item) => item.supported && family(item) && /_(?:ref|key)$/i.test(item.name),
    ))
      for (const parent of selected) {
        if (child === parent) continue;
        const stem = column.name.replace(/_(?:ref|key)$/i, "");
        const targets = referenceEntity(column.name, parent.name)
          ? parent.columns.filter((item) => item.name === `${stem}_id` || item.name === "id")
          : [];
        const sortKey = grainKeyColumns(parent);
        for (const name of new Set([
          ...targets.map((item) => item.name),
          ...(sortKey.length === 1 && sortKey[0] !== column.name ? [sortKey[0]!] : []),
        ]))
          add(
            { table: child.name, column: column.name },
            { table: parent.name, column: name },
            "key",
          );
      }
  // A hierarchy within one table: `parent_org_id → org_id`, `parent_id → id`.
  for (const table of selected)
    for (const column of table.columns.filter(
      (item) => item.supported && family(item) && /^parent_/i.test(item.name),
    )) {
      const target = column.name.replace(/^parent_/i, "");
      if (table.columns.some((item) => item.name === target) && referenceNamed(target))
        add(
          { table: table.name, column: column.name },
          { table: table.name, column: target },
          "key",
          true,
        );
    }
  const ranked = oneDirection([...candidates.values()]).sort(
    (a, b) => rank(b) - rank(a) || a.id.localeCompare(b.id),
  );
  const counts = new Map<string, number>();
  const perTable = ranked.filter((candidate) => {
    const count = counts.get(candidate.child.table) ?? 0;
    counts.set(candidate.child.table, count + 1);
    return count < JOIN_CANDIDATE_LIMITS.perTable;
  });
  return {
    candidates: perTable.slice(0, JOIN_CANDIDATE_LIMITS.candidates),
    omitted: ranked.length - Math.min(perTable.length, JOIN_CANDIDATE_LIMITS.candidates),
    skippedTables: [...new Set(selectedTables)].filter(
      (name) => !selected.some((table) => table.name === name),
    ),
  };
}

const candidateRequest = (candidate: JoinCandidate): JoinCheckRequest => ({
  child: candidate.child,
  parent: candidate.parent,
  observed: candidate.sources.includes("query-history"),
});
/** The planned SQL for a candidate: the same bounded query as check_join. */
export function joinCandidateSql(schema: DiscoveredSchema, candidate: JoinCandidate) {
  const tables = [candidate.child.table, candidate.parent.table].map((name) =>
    schema.tables.find((table) => table.name === name)!,
  );
  return {
    ...joinCheckSql(schema, candidateRequest(candidate)),
    // Versioned tables the app reads as current rows join like any other table.
    requiresResolvedSource: tables.some(
      (table) => sourceFamily(table) !== "MergeTree" && !rowResolutionFor(table),
    ),
  };
}

export async function checkJoinCandidates(
  schema: DiscoveredSchema,
  selectedTables: readonly string[],
  query: JoinQuery,
  hints: readonly JoinHint[] = [],
  now = Date.now,
): Promise<JoinCandidateReport> {
  const generated = joinCandidates(schema, selectedTables, hints),
    start = now();
  // Checks sample from `sampled`; the fingerprint stays on the schema as saved.
  const filled = await fillRecentPartitions(
    schema,
    [...new Set(generated.candidates.map((candidate) => candidate.child.table))],
    query,
  );
  const sampled = filled.schema;
  const checked: JoinCandidate[] = [];
  let queries = filled.queried ? 1 : 0;
  for (const candidate of generated.candidates) {
    const remaining = JOIN_CANDIDATE_LIMITS.deadlineMs - (now() - start);
    if (remaining <= 0) {
      checked.push({
        ...candidate,
        reason: "Query budget exhausted; no relationship was established.",
      });
      continue;
    }
    let requiresResolvedSource: boolean;
    try {
      requiresResolvedSource = joinCandidateSql(sampled, candidate).requiresResolvedSource;
    } catch (error) {
      checked.push(unmeasured(candidate, error));
      continue;
    }
    queries++;
    const measured = await checkJoin(
      sampled,
      candidateRequest(candidate),
      query,
      now,
      Math.min(remaining, JOIN_CANDIDATE_LIMITS.timeoutMs),
    );
    checked.push(
      measured.proof
        ? candidateOutcome(candidate, measured, requiresResolvedSource)
        : {
            ...candidate,
            // Refusals, planning limits and ClickHouse's own message say why.
            reason: measured.reason.replace(
              / The join wasn't measured\.$/,
              " No relationship was established.",
            ),
          },
    );
  }
  queries += await withSplits(sampled, checked, query, start, now);
  return {
    candidates: oneRowPerPair(checked),
    fingerprint: joinCandidateFingerprint(schema),
    queries,
    omitted: generated.omitted,
    skippedTables: generated.skippedTables,
    at: new Date(now()).toISOString(),
  };
}

function unmeasured(candidate: JoinCandidate, error: unknown): JoinCandidate {
  // Planning limits say why; never a generic catch-all.
  const why =
    error instanceof Error && error.message
      ? error.message.slice(0, 300)
      : "The bounded query failed or returned incomplete proof.";
  return {
    ...candidate,
    reason: `${why}${/[.!?]$/.test(why) ? "" : "."} No relationship was established.`,
  };
}

/** Proposal rules over one measured check: unique key, containment, direction, decoys. */
function candidateOutcome(
  candidate: JoinCandidate,
  check: JoinCheck,
  requiresResolvedSource: boolean,
): JoinCandidate {
  const childRows = check.childRows ?? 0,
    childKeys = check.childKeys ?? 0,
    parentRows = check.parentRows ?? 0,
    parentKeys = check.parentKeys ?? 0,
    repeatedKeys = check.repeatedKeys ?? 0,
    fanOutRows = check.fanOutRows ?? 0,
    containment = check.containment ?? 0,
    agreement = check.attributeAgreement?.share;
  const cardinality =
    parentRows === parentKeys
      ? childRows === childKeys
        ? "1:1"
        : "N:1"
      : childRows === childKeys
        ? "1:N"
        : "N:M";
  const insufficient =
    !childRows ||
    !parentRows ||
    (childKeys < JOIN_CANDIDATE_LIMITS.distinct &&
      !candidate.sources.includes("query-history") &&
      // A key named for its parent (`org_id → organizations`, 14 rows) or a parent_* hierarchy
      // can't reach 20 values; it is measured like any other, repeats included.
      !(namesParent(candidate) || candidate.child.table === candidate.parent.table));
  const decoy = Boolean(check.decoyRisk);
  // Exactly unique: any repeated parent key fans a many-to-one join out.
  const repeats = parentRows !== parentKeys;
  const rejected =
    containment < 0.6 ||
    repeats ||
    cardinality === "N:M" ||
    cardinality === "1:N" ||
    decoy ||
    (agreement !== undefined && agreement < 0.5);
  return {
    ...candidate,
    scope: check.scope,
    cardinality,
    containment,
    parentUniqueness: check.parentUniqueness,
    repeatedParentKeys: repeatedKeys,
    fanOutRows,
    denseIntegerDecoy: Boolean(check.denseIntegerRange),
    ...(decoy ? { decoyRisk: true } : {}),
    ...(check.attributeAgreement ? { attributeAgreement: check.attributeAgreement } : {}),
    outcome: insufficient ? "skipped" : rejected ? "rejected" : "proposed",
    reason: insufficient
      ? "Empty or low-cardinality input cannot establish a join."
      : decoy
        ? "Dense integer ranges lack an independent entity/history/attribute signal; overlap is a decoy risk."
        : repeats
          ? repeatedKeyReason({
              child: candidate.child,
              parent: candidate.parent,
              parentRows,
              parentKeys,
              repeatedKeys,
              fanOutRows,
              childRows,
            })
          : rejected
            ? "Containment, cardinality or attribute agreement failed; no join is proposed."
            : `${containment >= 0.95 ? "Strong sampled containment" : "Sampled containment with orphans"}; a separate full J1 check and explicit acceptance are required.`,
    ...(requiresResolvedSource
      ? {
          acceptanceBlocked:
            "This diagnostic uses resolved rows, but this table's current rows can't be read (its engine rules are unknown); do not add a raw-row join.",
        }
      : {}),
    proof: check.proof,
  };
}

/** Split columns to try for a partly matching key: tables the child reaches first, then its own. */
function splitSpecs(
  schema: DiscoveredSchema,
  candidate: JoinCandidate,
  checked: readonly JoinCandidate[],
): JoinSplitSpec[] {
  const tables = new Map(schema.tables.map((table) => [table.name, table]));
  const child = tables.get(candidate.child.table)!;
  const reached = checked.filter(
    (item) =>
      item.child.table === candidate.child.table &&
      item !== candidate &&
      Boolean(item.proof) &&
      // A few projects are too few keys to propose a join, but enough to split by.
      (item.outcome === "proposed" || (item.outcome === "skipped" && item.entityNameMatch)) &&
      !item.repeatedParentKeys &&
      (item.containment ?? 0) >= 0.95,
  );
  return [
    ...reached.flatMap((via) =>
      (tables.get(via.parent.table)?.columns ?? [])
        .filter(
          (column) =>
            column.name !== via.parent.column &&
            splitColumn(tables.get(via.parent.table)!, column.name),
        )
        .map((column) => ({
          table: via.parent.table,
          column: column.name,
          via: { childColumn: via.child.column, parentColumn: via.parent.column },
        })),
    ),
    ...child.columns
      .filter((column) => column.name !== candidate.child.column && splitColumn(child, column.name))
      .map((column) => ({ table: child.name, column: column.name })),
  ];
}

/**
 * A unique key that matches only some rows may depend on another column
 * (customer_ref matches subscribers only for some projects' source). A few
 * bounded split queries, each over a key sample from every partition, look
 * for one value set that matches fully while the rest don't; the split is
 * evidence for a question, never a filter. Keys that matched in the recent
 * sample are checked too: one partition can hold only the values that
 * match. A spread sample in which every row matches ends that candidate's search.
 */
async function withSplits(
  schema: DiscoveredSchema,
  checked: JoinCandidate[],
  query: JoinQuery,
  start: number,
  now: () => number,
) {
  const sampledPart = (candidate: JoinCandidate) => {
    const rows = schema.tables.find((table) => table.name === candidate.child.table)?.rows;
    return rows === undefined || rows > JOIN_CANDIDATE_LIMITS.rows;
  };
  const eligible = [...checked.entries()].filter(([, candidate]) => {
    const containment = candidate.containment ?? 0;
    return (
      candidate.proof &&
      candidate.outcome !== "skipped" &&
      !candidate.repeatedParentKeys &&
      // Coincidental integer ranges (the decoy guard) say nothing a split could refine.
      !candidate.decoyRisk &&
      !(candidate.denseIntegerDecoy && !candidate.entityNameMatch) &&
      containment >= 0.05 &&
      (containment < 0.95 || (candidate.outcome === "proposed" && sampledPart(candidate)))
    );
  });
  // Partly matching keys first: their split is the likelier question.
  eligible.sort(
    ([, a], [, b]) => Number((a.containment ?? 0) >= 0.95) - Number((b.containment ?? 0) >= 0.95),
  );
  let queries = 0;
  for (const [index, candidate] of eligible) {
    for (const split of splitSpecs(schema, candidate, checked)) {
      if (
        queries >= JOIN_CANDIDATE_LIMITS.splits ||
        now() - start >= JOIN_CANDIDATE_LIMITS.deadlineMs
      )
        return queries;
      queries++;
      const result = await checkJoin(
        schema,
        { ...candidateRequest(candidate), split },
        query,
        now,
        Math.min(
          JOIN_CANDIDATE_LIMITS.timeoutMs,
          JOIN_CANDIDATE_LIMITS.deadlineMs - (now() - start),
        ),
      );
      if (!result.split?.conditional) {
        if (result.status === "measured" && result.matchedRows === result.childRows) break;
        continue;
      }
      const full = result.split.groups
        .filter((group) => group.childRows && group.matchedRows / group.childRows >= 0.95)
        .map((group) => group.value ?? "empty");
      checked[index] = {
        ...candidate,
        split: result.split,
        reason: `${candidate.child.table}.${candidate.child.column} matches ${candidate.parent.table}.${candidate.parent.column} only where ${split.table}.${split.column} is ${full.join(" or ")}; other rows don't match. Whether to join for those rows is a question for the user.`,
      };
      break;
    }
  }
  return queries;
}
