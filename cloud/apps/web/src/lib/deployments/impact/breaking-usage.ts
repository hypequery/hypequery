import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";

import type { ItemChange, ItemKind, SemanticDiff } from "@/lib/semantic-draft/review/diff";
import { actorLabel } from "../../request-logs/model";
import type { UsageRow } from "../../request-logs/store";
import { datasetAllowedFilters, isDerivedMeasure } from "@/lib/contracts";

/**
 * "This draft breaks key X": which callers of Published sent requests
 * in the last seven days that the draft's breaking changes would fail.
 *
 * Request logs keep the validated semantic query (dataset, measures,
 * dimensions, filter expressions, order and time grain), never the fields a
 * request actually read in SQL. Matching therefore works on the names a
 * request asked for, resolved against the Published contract: a qualified
 * `customer.region` is the `region` field of the dataset the `customer`
 * relationship joins. A row without a retained query (its body failed
 * validation) only matches changes that break every request to its dataset.
 * Who's affected widens this to counts per change and every request.
 */

type Contract = ProtocolDeploymentContractAnyVersion;
type Json = Record<string, unknown>;

export type BrokenField = {
  /** `dataset` for dataset-level changes, `dataset.name` for fields. */
  readonly label: string;
  readonly dataset: string;
  readonly item: ItemKind;
  readonly name: string;
  readonly change: ItemChange["change"];
  readonly reasons: readonly string[];
};

export type AffectedCaller = {
  readonly actorKind: "credential" | "session";
  readonly actorId: string;
  readonly label: string;
  readonly transports: readonly ("rest" | "mcp")[];
  readonly requests: number;
  readonly lastSeenAt: string;
  /** Labels of the broken fields this caller's requests used. */
  readonly fields: readonly string[];
};

type Use = "dimension" | "measure" | "measure-field" | "filter" | "order" | "relationship";
type Reference = { readonly dataset: string; readonly name: string; readonly use: Use };

type Query = {
  readonly dataset: string;
  readonly measures: readonly string[];
  readonly dimensions: readonly string[];
  readonly filters: readonly unknown[];
  readonly orderBy: readonly string[];
  readonly limit?: number;
  readonly by?: string;
};

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function asQuery(body: unknown): Query | null {
  if (!isRecord(body) || typeof body.dataset !== "string") return null;
  return {
    dataset: body.dataset,
    measures: strings(body.measures),
    dimensions: strings(body.dimensions),
    filters: Array.isArray(body.filters) ? body.filters : [],
    orderBy: Array.isArray(body.orderBy)
      ? body.orderBy.flatMap((order) =>
          isRecord(order) && typeof order.field === "string" ? [order.field] : [],
        )
      : [],
    ...(typeof body.limit === "number" ? { limit: body.limit } : {}),
    ...(typeof body.by === "string" ? { by: body.by } : {}),
  };
}

/** A query that only filters: how a filter's or measure's own dependencies are resolved. */
const filterQuery = (dataset: string, filters: readonly unknown[]): Query => ({
  dataset,
  measures: [],
  dimensions: [],
  filters,
  orderBy: [],
});

/** Every reference and aggregate field named anywhere in a filter expression. */
function expressionNames(expression: unknown, names: string[] = []): string[] {
  if (Array.isArray(expression)) {
    for (const item of expression) expressionNames(item, names);
  } else if (isRecord(expression)) {
    switch (expression.kind) {
      case "literal":
        break; // Literal objects are data, never semantic references.
      case "reference":
        if (typeof expression.name === "string") names.push(expression.name);
        break;
      case "aggregate":
        if (typeof expression.field === "string") names.push(expression.field);
        if (typeof expression.argField === "string") names.push(expression.argField);
        expressionNames(expression.filters, names);
        break;
      case "binary":
      case "comparison":
        expressionNames(expression.left, names);
        expressionNames(expression.right, names);
        break;
      case "call":
        expressionNames(expression.args, names);
        break;
      case "logical":
        expressionNames(expression.operands ?? expression.operand, names);
        break;
    }
  }
  return names;
}

function relationshipTargets(contract: Contract): Map<string, Map<string, string>> {
  return new Map(
    contract.datasets.map((dataset) => [
      dataset.name,
      new Map(
        dataset.relationships.map((relationship) => [relationship.name, relationship.target]),
      ),
    ]),
  );
}

/** Each dataset's time dimension, which Core buckets on whenever a query sets `by`. */
function timeFieldsOf(contract: Contract): Map<string, string> {
  return new Map(
    contract.datasets.flatMap((dataset) =>
      dataset.timeField ? [[String(dataset.name), String(dataset.timeField)] as const] : [],
    ),
  );
}

/** What a query names, resolved to the dataset each name belongs to in Published. */
function queryReferences(
  query: Query,
  targets: Map<string, Map<string, string>>,
  timeFields?: Map<string, string>,
): Reference[] {
  const references: Reference[] = [];
  const add = (qualified: string, use: Use) => {
    const dot = qualified.indexOf(".");
    if (dot < 0) {
      references.push({ dataset: query.dataset, name: qualified, use });
      return;
    }
    const relationship = qualified.slice(0, dot);
    references.push({ dataset: query.dataset, name: relationship, use: "relationship" });
    const target = targets.get(query.dataset)?.get(relationship);
    if (target) references.push({ dataset: target, name: qualified.slice(dot + 1), use });
  };
  for (const name of query.measures) add(name, "measure");
  for (const name of query.dimensions) add(name, "dimension");
  for (const name of query.orderBy) add(name, "order");
  for (const name of expressionNames(query.filters)) add(name, "filter");
  const timeField = query.by === undefined ? undefined : timeFields?.get(query.dataset);
  if (timeField) add(timeField, "dimension");
  return references;
}

/** Dataset-level fields that only some requests to the dataset can trip over. */
function datasetFieldHits(
  field: { readonly field: string; readonly after: unknown },
  query: Query | null,
  transport: "rest" | "mcp",
): boolean {
  const after = typeof field.after === "number" ? field.after : null;
  switch (field.field) {
    case "endpoint.path":
      return transport === "rest";
    case "timeField":
      return query?.by !== undefined;
    case "limits.maxDimensions":
      return query !== null && after !== null && query.dimensions.length > after;
    case "limits.maxMeasures":
      return query !== null && after !== null && query.measures.length > after;
    case "limits.maxFilters":
      return query !== null && after !== null && query.filters.length > after;
    case "endpoint.maxLimit":
      return query?.limit !== undefined && after !== null && query.limit > after;
    default:
      // Removal, access, tenant and result-size changes refuse any request.
      return true;
  }
}

function itemHits(change: ItemChange, before: Contract, references: readonly Reference[]): boolean {
  const named = references.filter(
    (reference) => reference.dataset === change.dataset && reference.name === change.name,
  );
  if (change.item === "relationship") return named.some((ref) => ref.use === "relationship");
  if (change.item === "measure") return named.some((ref) => ref.use !== "relationship");
  if (change.item === "filter") {
    // The allow-list entry guards a field; requests filter by that field's name.
    const dataset = before.datasets.find((item) => item.name === change.dataset);
    const filter = dataset
      ? datasetAllowedFilters(dataset).find((candidate) => candidate.name === change.name)
      : undefined;
    return references.some(
      (ref) =>
        ref.use === "filter" &&
        ref.dataset === change.dataset &&
        (ref.name === change.name || ref.name === filter?.field),
    );
  }
  // Dimensions: a switch-off only breaks the use it switches off.
  const breaking = change.fields.filter((field) => field.breaking).map((field) => field.field);
  const uses = new Set<Use>(
    change.change === "removed" ||
      breaking.some((field) => field !== "filterable" && field !== "groupable")
      ? ["dimension", "filter", "order"]
      : [
          ...(breaking.includes("filterable") ? (["filter"] as const) : []),
          ...(breaking.includes("groupable") ? (["dimension"] as const) : []),
        ],
  );
  return named.some((ref) => uses.has(ref.use));
}

function changeHits(
  change: ItemChange,
  before: Contract,
  row: UsageRow,
  query: Query | null,
  references: readonly Reference[],
): boolean {
  if (change.item === "dataset") {
    const dataset = query?.dataset ?? row.datasetName;
    if (dataset !== change.dataset) return false;
    if (change.change === "removed") return true;
    return change.fields.some(
      (field) => field.breaking && datasetFieldHits(field, query, row.transport),
    );
  }
  return query !== null && itemHits(change, before, references);
}

export function brokenFields(diff: SemanticDiff): BrokenField[] {
  return diff.changes
    .filter((change) => change.breaking && change.change !== "added")
    .map((change) => ({
      label: change.item === "dataset" ? change.dataset : `${change.dataset}.${change.name}`,
      dataset: change.dataset,
      item: change.item,
      name: change.name,
      change: change.change,
      reasons: change.reasons,
    }));
}

/**
 * Published datasets whose requests can reach a broken field: the changed
 * datasets and any dataset with a relationship into one of them.
 */
export function datasetsToScan(diff: SemanticDiff, before: Contract, allChanges = false): string[] {
  const changed = new Set(
    (allChanges
      ? diff.changes.filter((change) => change.change !== "added")
      : brokenFields(diff)
    ).map((field) => field.dataset),
  );
  for (const dataset of before.datasets) {
    if (dataset.relationships.some((relationship) => changed.has(relationship.target))) {
      changed.add(dataset.name);
    }
  }
  return [...changed].sort();
}

/** One usage row that hit changed fields, by their labels. */
type CallerHit = { readonly row: UsageRow; readonly fields: readonly string[] };

/**
 * The callers behind the rows that hit, one per key or member, most recent
 * first: their own label (from the first row) or what kind of caller they are,
 * their transports and requests, and the fields they hit in `order` (the
 * contract's).
 */
function aggregateCallers(hits: readonly CallerHit[], order: readonly string[]): AffectedCaller[] {
  const callers = new Map<
    string,
    {
      actorKind: "credential" | "session";
      actorId: string;
      label: string;
      transports: Set<"rest" | "mcp">;
      requests: number;
      lastSeenAt: Date;
      fields: Set<string>;
    }
  >();
  for (const { row, fields } of hits) {
    const actorKind = row.actorKind === "credential" ? "credential" : "session";
    const key = `${actorKind}:${row.actorId}`;
    const caller = callers.get(key) ?? {
      actorKind,
      actorId: row.actorId,
      // Only API keys and MCP clients count as callers (`readBreakingUsageRows`).
      label: actorLabel(row.actorKind, row.actorLabel, "MCP client"),
      transports: new Set(),
      requests: 0,
      lastSeenAt: row.lastSeenAt,
      fields: new Set(),
    };
    caller.transports.add(row.transport);
    caller.requests += row.requests;
    if (row.lastSeenAt > caller.lastSeenAt) caller.lastSeenAt = row.lastSeenAt;
    for (const label of fields) caller.fields.add(label);
    callers.set(key, caller);
  }
  return [...callers.values()]
    .sort(
      (a, b) =>
        b.lastSeenAt.getTime() - a.lastSeenAt.getTime() || a.actorId.localeCompare(b.actorId),
    )
    .map((caller) => ({
      actorKind: caller.actorKind,
      actorId: caller.actorId,
      label: caller.label,
      transports: [...caller.transports].sort(),
      requests: caller.requests,
      lastSeenAt: caller.lastSeenAt.toISOString(),
      fields: order.filter((label) => caller.fields.has(label)),
    }));
}

/** Callers whose recent Published requests a draft's breaking changes would fail, most recent first. */
export function matchBreakingUsage(
  diff: SemanticDiff,
  before: Contract,
  rows: readonly UsageRow[],
): { readonly fields: readonly BrokenField[]; readonly callers: readonly AffectedCaller[] } {
  const changes = diff.changes.filter((change) => change.breaking && change.change !== "added");
  const fields = brokenFields(diff);
  if (!changes.length) return { fields, callers: [] };
  const targets = relationshipTargets(before);
  const timeFields = timeFieldsOf(before);
  const hits: CallerHit[] = [];
  for (const row of rows) {
    const query = asQuery(row.requestBody);
    const references = query ? queryReferences(query, targets, timeFields) : [];
    const hit = changes.flatMap((change, index) =>
      changeHits(change, before, row, query, references) ? [fields[index]!.label] : [],
    );
    if (hit.length) hits.push({ row, fields: hit });
  }
  return {
    fields,
    callers: aggregateCallers(
      hits,
      fields.map((field) => field.label),
    ),
  };
}

export type ChangedFieldUsage = {
  readonly id: string;
  readonly label: string;
  readonly item: ItemKind;
  readonly change: ItemChange["change"];
  readonly breaking: boolean;
  readonly requests: number;
  readonly callers: number;
};
export type ConsumerUsage = {
  readonly fields: readonly ChangedFieldUsage[];
  readonly callers: readonly AffectedCaller[];
  /** Union count: a request using two changed fields counts only once here. */
  readonly requests: number;
  readonly analyzedRequests: number;
  readonly unknownRequests: number;
};

/** Count recent usage of every changed item; this is evidence of use, not a replay verdict. */
export function matchChangedUsage(
  diff: SemanticDiff,
  before: Contract,
  rows: readonly UsageRow[],
): ConsumerUsage {
  const changes = diff.changes.filter((change) => change.change !== "added");
  const published = changedUsageIndex(before);
  const fields = changes.map((change) => ({
    id: `${change.dataset}:${change.item}:${change.name}`,
    label: change.item === "dataset" ? change.dataset : `${change.dataset}.${change.name}`,
    item: change.item,
    change: change.change,
    breaking: change.breaking,
    requests: 0,
    callers: new Set<string>(),
  }));
  const hits: CallerHit[] = [];
  let requests = 0,
    analyzedRequests = 0,
    unknownRequests = 0;
  for (const row of rows) {
    analyzedRequests += row.requests;
    const query = asQuery(row.requestBody);
    if (!query) unknownRequests += row.requests;
    const references = query ? rowReferences(row, query, published) : [];
    const referenceUses = new Map<string, Set<Use>>();
    const referencedDatasets = new Set(references.map((ref) => ref.dataset));
    for (const ref of references) {
      const key = `${ref.dataset}:${ref.name}`;
      const uses = referenceUses.get(key) ?? new Set<Use>();
      uses.add(ref.use);
      referenceUses.set(key, uses);
    }
    const hit = changes.flatMap((change, index) => {
      const uses = referenceUses.get(`${change.dataset}:${change.name}`);
      let used = false;
      if (change.item === "dataset")
        used =
          (query?.dataset ?? row.datasetName) === change.dataset ||
          referencedDatasets.has(change.dataset);
      else if (query) {
        if (change.item === "filter") {
          const keys = published.filterReferences.get(`${change.dataset}:${change.name}`) ?? [];
          used =
            (query.dataset === change.dataset || referencedDatasets.has(change.dataset)) &&
            keys.some((key) => referenceUses.get(key)?.has("filter"));
        } else
          used = Boolean(
            change.item === "relationship"
              ? uses?.has("relationship")
              : change.item === "measure"
                ? uses?.has("measure") || (uses?.has("order") && !uses?.has("dimension"))
                : (uses?.has("order") && !uses?.has("measure")) ||
                  uses?.has("dimension") ||
                  uses?.has("filter") ||
                  uses?.has("measure-field"),
          );
      }
      return used ? [index] : [];
    });
    if (!hit.length) continue;
    requests += row.requests;
    const key = `${row.actorKind}:${row.actorId}`;
    for (const at of hit) {
      fields[at]!.requests += row.requests;
      fields[at]!.callers.add(key);
    }
    hits.push({ row, fields: hit.map((at) => fields[at]!.label) });
  }
  return {
    fields: fields.map((field) => ({ ...field, callers: field.callers.size })),
    // Two changed items can share a label (a filter and the dimension it guards).
    callers: aggregateCallers(hits, [...new Set(fields.map((field) => field.label))]),
    requests,
    analyzedRequests,
    unknownRequests,
  };
}

/** What `matchChangedUsage` reads from Published once, for every row. */
function changedUsageIndex(before: Contract) {
  const targets = relationshipTargets(before);
  const filterFields = new Map<string, string>(
    before.datasets.flatMap((dataset) =>
      datasetAllowedFilters(dataset).map(
        (filter) => [`${dataset.name}:${filter.name}`, String(filter.field)] as const,
      ),
    ),
  );
  return {
    targets,
    timeFields: timeFieldsOf(before),
    datasets: new Map(before.datasets.map((dataset) => [String(dataset.name), dataset])),
    measures: new Map(
      before.datasets.map((dataset) => [
        String(dataset.name),
        new Map(dataset.measures.map((measure) => [String(measure.name), measure])),
      ]),
    ),
    dimensions: new Map(
      before.datasets.map((dataset) => [
        String(dataset.name),
        new Set(dataset.dimensions.map((dimension) => String(dimension.name))),
      ]),
    ),
    filterFields,
    /** Each filter, and the fields its own field resolves to. */
    filterReferences: new Map(
      [...filterFields].map(([key, field]) => {
        const dataset = key.slice(0, key.indexOf(":"));
        const resolved = queryReferences(
          filterQuery(dataset, [{ kind: "reference", name: field }]),
          targets,
        );
        return [
          key,
          [
            key,
            ...resolved
              .filter((ref) => ref.use === "filter")
              .map((ref) => `${ref.dataset}:${ref.name}`),
          ],
        ] as const;
      }),
    ),
  };
}

/**
 * The dimensions a nested measure adds to the grouping, which a request that
 * selects it need not name. A total's `keep` and `exclude` add none: they only
 * narrow what the request already groups by. Read structurally: the pinned
 * protocol's types don't have these measures yet.
 */
function groupingReferences(
  dataset: string,
  measure: object,
  timeFields: Map<string, string>,
): Reference[] {
  const { grain, timeGrain } = measure as Json;
  const names = Array.isArray(grain) ? [...grain] : [];
  const timeField = timeGrain === undefined ? undefined : timeFields.get(dataset);
  if (timeField) names.push(timeField);
  return names.map((name) => ({ dataset, name: String(name), use: "measure-field" }));
}

/**
 * Everything a row's query reaches: what it names, plus declared derived-measure
 * inputs, measure filters and fields, and fixed filter dependencies.
 */
function rowReferences(
  row: UsageRow,
  asked: Query,
  index: ReturnType<typeof changedUsageIndex>,
): Reference[] {
  const { targets, timeFields, datasets, measures, dimensions, filterFields } = index;
  let query = asked;
  // Core selects all base measures when measures is omitted (an explicit [] selects none).
  if (isRecord(row.requestBody) && row.requestBody.measures === undefined) {
    query = {
      ...query,
      measures:
        datasets
          .get(query.dataset)
          ?.measures.filter((measure) => !("kind" in measure))
          .map((measure) => measure.name) ?? [],
    };
  }
  const references = queryReferences(query, targets, timeFields);
  // Follow declared derived-measure inputs and fixed filter dependencies. Cycles are bounded.
  const visited = new Set<string>();
  for (let i = 0; i < references.length; i++) {
    const ref = references[i]!;
    if (ref.use === "filter") {
      const key = `filter:${ref.dataset}:${ref.name}`;
      const field = filterFields.get(`${ref.dataset}:${ref.name}`);
      if (field && field !== ref.name && !visited.has(key)) {
        visited.add(key);
        references.push(
          ...queryReferences(
            filterQuery(ref.dataset, [{ kind: "reference", name: field }]),
            targets,
          ),
        );
      }
    }
    if (ref.use !== "measure") continue;
    const key = `${ref.dataset}:${ref.name}`;
    if (visited.has(key)) continue;
    visited.add(key);
    const measure = measures.get(ref.dataset)?.get(ref.name);
    if (!measure) continue;
    if (isDerivedMeasure(measure)) {
      for (const use of measure.uses)
        references.push({ dataset: ref.dataset, name: use.measure, use: "measure" });
    } else if ("measure" in measure) {
      references.push({ dataset: ref.dataset, name: String(measure.measure), use: "measure" });
      references.push(...groupingReferences(ref.dataset, measure, timeFields));
    } else {
      references.push(...queryReferences(filterQuery(ref.dataset, measure.filters), targets));
      if (dimensions.get(ref.dataset)?.has(String(measure.field)))
        references.push({ dataset: ref.dataset, name: measure.field, use: "measure-field" });
    }
  }
  return references;
}
