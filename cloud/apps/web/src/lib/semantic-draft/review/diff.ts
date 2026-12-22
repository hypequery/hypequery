import { canonicalJson } from "@/lib/canonical-json";
import {
  upgradeContract2To3,
  type AnyContract,
  type DraftContract,
  type DraftDataset,
} from "@/lib/contracts";

/**
 * Semantic diff between two deployment contracts: what was added,
 * modified and removed, per field, and which changes break existing API,
 * MCP and embedded-chat callers.
 *
 * Items are matched by name within their dataset, so reordering is not a
 * change and a rename shows as a removal plus an addition. "Breaking" means a
 * request that worked before can fail or be refused after; changes that only
 * alter the numbers a request returns (a measure's column, a dimension's
 * source) are listed but not breaking. Review & publish, update draft,
 *who's affected and the Logs warnings build on this.
 */

/** Compared in the contract 3 shape, so a version change alone is not a change. */
type Contract = DraftContract;
type Dataset = DraftDataset;

export type ItemKind = "dataset" | "dimension" | "measure" | "filter" | "relationship";
export type ChangeKind = "added" | "removed" | "modified";

export type FieldChange = {
  /** The property that changed, e.g. `aggregation` or `endpoint.access`. */
  readonly field: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly breaking: boolean;
  /** Why it breaks callers, in words a reviewer can act on. */
  readonly reason?: string;
  /** Set when the change lets more callers read more rows: a security review point. */
  readonly widensAccess?: string;
};

export type ItemChange = {
  readonly change: ChangeKind;
  readonly item: ItemKind;
  readonly dataset: string;
  /** The item's name; the dataset's own name for dataset-level changes. */
  readonly name: string;
  /** Where the item is: in `after`, or in `before` when it was removed. Matches gate issue paths. */
  readonly path: string;
  readonly breaking: boolean;
  readonly reasons: readonly string[];
  /** The change lets more callers read more rows. Never breaking, but worth a security look. */
  readonly widensAccess: boolean;
  readonly accessNotes: readonly string[];
  /** Per-field changes; empty for additions and removals. */
  readonly fields: readonly FieldChange[];
};

export type SemanticDiff = {
  readonly changes: readonly ItemChange[];
  readonly breaking: boolean;
  readonly widensAccess: boolean;
  readonly summary: {
    readonly added: number;
    readonly modified: number;
    readonly removed: number;
    readonly breaking: number;
    readonly widensAccess: number;
  };
};

type Json = Record<string, unknown>;
type Rule = (before: unknown, after: unknown) => string | null;

const COLLECTIONS = [
  ["dimensions", "dimension"],
  ["measures", "measure"],
  ["allowedFilters", "filter"],
  ["relationships", "relationship"],
] as const;

/** Nested records diffed one property at a time, so `limits.maxMeasures` reads as its own change. */
const FLATTENED = new Set(["endpoint", "limits", "defaults", "freshness"]);
/** Lists whose order carries no meaning. */
const UNORDERED = new Set(["synonyms", "examples", "operators", "defaults.dimensions"]);

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function sameValue(field: string, before: unknown, after: unknown) {
  if (UNORDERED.has(field) && Array.isArray(before) && Array.isArray(after)) {
    return (
      canonicalJson([...before].map(canonicalJson).sort()) ===
      canonicalJson([...after].map(canonicalJson).sort())
    );
  }
  if (field === "endpoint.access" && isRecord(before) && isRecord(after)) {
    // Compare roles and scopes as sets too.
    const normal = (access: Json) => ({
      ...access,
      roles: Array.isArray(access.roles) ? [...access.roles].sort() : access.roles,
      scopes: Array.isArray(access.scopes) ? [...access.scopes].sort() : access.scopes,
    });
    return canonicalJson(normal(before)) === canonicalJson(normal(after));
  }
  return canonicalJson(before) === canonicalJson(after);
}

/** Top-level properties of an item, with the nested records in FLATTENED split into their own fields. */
function properties(item: Json): Map<string, unknown> {
  const result = new Map<string, unknown>();
  for (const [key, value] of Object.entries(item)) {
    if (value === undefined) continue;
    if (FLATTENED.has(key) && isRecord(value)) {
      for (const [inner, innerValue] of Object.entries(value)) {
        if (innerValue !== undefined) result.set(`${key}.${inner}`, innerValue);
      }
    } else {
      result.set(key, value);
    }
  }
  return result;
}

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const lost = (before: unknown, after: unknown) =>
  asList(before).filter(
    (item) => !asList(after).some((other) => canonicalJson(other) === canonicalJson(item)),
  );
const gained = (before: unknown, after: unknown) => lost(after, before);
const kindOf = (value: unknown) => (isRecord(value) ? value.kind : undefined);
const turnedOff = (before: unknown, after: unknown) => before === true && after === false;

/** A limit is tightened when it appears, or drops, since a request inside the old limit can now be refused. */
const tightened =
  (what: string): Rule =>
  (before, after) => {
    if (typeof after !== "number") return null;
    if (typeof before !== "number") return `A ${what} limit of ${after} now applies.`;
    return after < before ? `The ${what} limit drops from ${before} to ${after}.` : null;
  };

const tenantRequired = (tenant: unknown) => kindOf(tenant) === "required";

const DATASET_RULES: Record<string, Rule> = {
  tenant: (before, after) =>
    !tenantRequired(before) && tenantRequired(after)
      ? "Requests now need a tenant; callers that send none are refused."
      : null,
  timeField: (before, after) =>
    before !== undefined && after === undefined
      ? "The dataset no longer has a time field, so requests grouped by time fail."
      : null,
  "endpoint.access": (before, after) => {
    if (!isRecord(before) || !isRecord(after)) return null;
    if (before.kind === "public" && after.kind === "authenticated") {
      return "The dataset is no longer public; unauthenticated callers are refused.";
    }
    if (before.kind === "authenticated" && after.kind === "authenticated") {
      const roles = gained(before.roles, after.roles);
      const scopes = gained(before.scopes, after.scopes);
      if (roles.length || scopes.length) {
        return `Callers now need ${[
          roles.length ? `role ${roles.join(", ")}` : null,
          scopes.length ? `scope ${scopes.join(", ")}` : null,
        ]
          .filter(Boolean)
          .join(" and ")}.`;
      }
    }
    return null;
  },
  "endpoint.tenant": (before, after) =>
    !tenantRequired(before) && tenantRequired(after)
      ? "The endpoint now requires a tenant; callers that send none are refused."
      : null,
  "endpoint.path": (before, after) => {
    if (before === undefined) return null;
    return after === undefined
      ? `The REST path ${String(before)} is removed.`
      : `The REST path moves from ${String(before)} to ${String(after)}.`;
  },
  "endpoint.maxLimit": tightened("row"),
  "limits.maxDimensions": tightened("dimensions-per-query"),
  "limits.maxMeasures": tightened("measures-per-query"),
  "limits.maxFilters": tightened("filters-per-query"),
  "limits.maxResultSize": tightened("result-size"),
};

/**
 * Changes that can't break a caller but let more of them read more rows.
 * They aren't breaking, so they are flagged separately for Review & publish.
 */
const WIDENING_RULES: Record<string, Rule> = {
  tenant: (before, after) =>
    tenantRequired(before) && !tenantRequired(after)
      ? "Rows are no longer filtered by tenant, so every credential can read every tenant's rows."
      : null,
  "endpoint.tenant": (before, after) =>
    tenantRequired(before) && !tenantRequired(after)
      ? "The endpoint no longer requires a tenant, so callers can read rows across tenants."
      : null,
  "endpoint.access": (before, after) => {
    if (!isRecord(before) || before.kind !== "authenticated") return null;
    if (isRecord(after) && after.kind === "public") {
      return "Role and scope checks no longer apply, so any credential for the project can read it.";
    }
    if (!isRecord(after) || after.kind !== "authenticated") return null;
    const roles = lost(before.roles, after.roles);
    const scopes = lost(before.scopes, after.scopes);
    if (!roles.length && !scopes.length) return null;
    return `Callers no longer need ${[
      roles.length ? `role ${roles.join(", ")}` : null,
      scopes.length ? `scope ${scopes.join(", ")}` : null,
    ]
      .filter(Boolean)
      .join(" or ")}.`;
  },
};

const ITEM_RULES: Record<Exclude<ItemKind, "dataset">, Record<string, Rule>> = {
  dimension: {
    type: (before, after) =>
      `Its type changes from ${String(before)} to ${String(after)}, so filters and parsers built for ${String(before)} values can fail.`,
    filterable: (before, after) =>
      turnedOff(before, after) ? "It can no longer be filtered on." : null,
    groupable: (before, after) =>
      turnedOff(before, after) ? "It can no longer be grouped by." : null,
  },
  measure: {
    kind: () =>
      "It changes between a base and a derived measure, so its values mean something else.",
    // A base/derived switch is reported once, by `kind`.
    aggregation: (before, after) =>
      before === undefined || after === undefined
        ? null
        : `Its aggregation changes from ${String(before)} to ${String(after)}, so its values mean something else.`,
  },
  filter: {
    operators: (before, after) => {
      const removed = lost(before, after);
      return removed.length ? `Operator ${removed.join(", ")} is no longer allowed.` : null;
    },
  },
  relationship: {
    kind: (before, after) =>
      `Its cardinality changes from ${String(before)} to ${String(after)}, so joined results change shape.`,
    target: (before, after) =>
      `It now joins ${String(after)} instead of ${String(before)}, so fields reached through it change.`,
    queryable: (before, after) =>
      turnedOff(before, after) ? "Its fields can no longer be queried through it." : null,
  },
};

function fieldChanges(
  before: Json,
  after: Json,
  rules: Record<string, Rule>,
  widening: Record<string, Rule> = {},
): FieldChange[] {
  const left = properties(before);
  const right = properties(after);
  // `kind` is absent on base measures, so a base/derived switch shows as a `kind` change.
  const fields = [...new Set([...left.keys(), ...right.keys()])].filter(
    (field) => field !== "name",
  );
  const changes: FieldChange[] = [];
  for (const field of fields) {
    const was = left.get(field);
    const now = right.get(field);
    if (sameValue(field, was, now)) continue;
    const reason = rules[field]?.(was, now) ?? null;
    const widensAccess = widening[field]?.(was, now) ?? null;
    changes.push({
      field,
      before: was,
      after: now,
      breaking: reason !== null,
      ...(reason ? { reason } : {}),
      ...(widensAccess ? { widensAccess } : {}),
    });
  }
  return changes;
}

const REMOVED_REASON: Record<ItemKind, string> = {
  dataset: "The dataset is removed; every request to it fails.",
  dimension: "The dimension is removed; requests that group or filter by it fail.",
  measure: "The measure is removed; requests that ask for it fail.",
  filter: "The filter is removed; requests that use it fail.",
  relationship: "The relationship is removed; requests for fields reached through it fail.",
};

function itemChange(
  change: ChangeKind,
  item: ItemKind,
  dataset: string,
  name: string,
  path: string,
  fields: FieldChange[] = [],
  reasons: string[] = [],
): ItemChange {
  const all = [...reasons, ...fields.flatMap((field) => (field.reason ? [field.reason] : []))];
  const accessNotes = fields.flatMap((field) => (field.widensAccess ? [field.widensAccess] : []));
  return {
    change,
    item,
    dataset,
    name,
    path,
    breaking: all.length > 0,
    reasons: all,
    widensAccess: accessNotes.length > 0,
    accessNotes,
    fields,
  };
}

/** Name → position, skipping anything without a string name (an invalid contract). */
function byName(items: readonly unknown[]): Map<string, { item: Json; index: number }> {
  const result = new Map<string, { item: Json; index: number }>();
  items.forEach((item, index) => {
    if (isRecord(item) && typeof item.name === "string" && !result.has(item.name)) {
      result.set(item.name, { item, index });
    }
  });
  return result;
}

function datasetLevel(dataset: Json): Json {
  const level: Json = { ...dataset };
  for (const [collection] of COLLECTIONS) delete level[collection];
  return level;
}

function diffDataset(
  before: Dataset,
  after: Dataset,
  path: string,
  beforePath: string,
): ItemChange[] {
  const changes: ItemChange[] = [];
  const name = after.name;
  const endpointRemoved = before.endpoint !== undefined && after.endpoint === undefined;
  const own = fieldChanges(
    datasetLevel(before as unknown as Json),
    datasetLevel(after as unknown as Json),
    DATASET_RULES,
    WIDENING_RULES,
  ).filter((change) => !endpointRemoved || !change.field.startsWith("endpoint."));
  if (endpointRemoved) {
    // Removing publication breaks all invocations, even with an implicit REST path.
    // It does not widen access by dropping the endpoint's tenant/access policy.
    own.push({
      field: "endpoint",
      before: before.endpoint,
      after: undefined,
      breaking: true,
      reason: "The dataset is no longer published; requests to it fail.",
    });
  }
  if (own.length) changes.push(itemChange("modified", "dataset", name, name, path, own));

  for (const [collection, item] of COLLECTIONS) {
    const was = byName((before as unknown as Json)[collection] as unknown[]);
    const now = byName((after as unknown as Json)[collection] as unknown[]);
    for (const [key, { item: value, index }] of now) {
      const itemPath = `${path}.${collection}[${index}]`;
      const previous = was.get(key);
      if (!previous) {
        changes.push(itemChange("added", item, name, key, itemPath));
        continue;
      }
      const fields = fieldChanges(previous.item, value, ITEM_RULES[item]);
      if (fields.length) changes.push(itemChange("modified", item, name, key, itemPath, fields));
    }
    for (const [key, { index }] of was) {
      if (!now.has(key)) {
        changes.push(
          itemChange(
            "removed",
            item,
            name,
            key,
            `${beforePath}.${collection}[${index}]`,
            [],
            [REMOVED_REASON[item]],
          ),
        );
      }
    }
  }
  return changes;
}

/** Everything that changed from `before` to `after`, in the order of `after`, removals last. */
export function diffContracts(beforeInput: AnyContract, afterInput: AnyContract): SemanticDiff {
  const before: Contract = upgradeContract2To3(beforeInput);
  const after: Contract = upgradeContract2To3(afterInput);
  const changes: ItemChange[] = [];
  const was = byName(before.datasets);
  const now = byName(after.datasets);

  for (const [name, { item, index }] of now) {
    const path = `$.datasets[${index}]`;
    const previous = was.get(name);
    if (previous) {
      changes.push(
        ...diffDataset(
          previous.item as unknown as Dataset,
          item as unknown as Dataset,
          path,
          `$.datasets[${previous.index}]`,
        ),
      );
    } else {
      changes.push(itemChange("added", "dataset", name, name, path));
    }
  }
  for (const [name, { index }] of was) {
    if (!now.has(name)) {
      changes.push(
        itemChange(
          "removed",
          "dataset",
          name,
          name,
          `$.datasets[${index}]`,
          [],
          [REMOVED_REASON.dataset],
        ),
      );
    }
  }

  const count = (change: ChangeKind) => changes.filter((item) => item.change === change).length;
  const breaking = changes.filter((item) => item.breaking).length;
  const widensAccess = changes.filter((item) => item.widensAccess).length;
  return {
    changes,
    breaking: breaking > 0,
    widensAccess: widensAccess > 0,
    summary: {
      added: count("added"),
      modified: count("modified"),
      removed: count("removed"),
      breaking,
      widensAccess,
    },
  };
}
