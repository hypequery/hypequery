import { ProtocolDeploymentError, isProtocolIdentifier } from "@hypequery/protocol";
import { prepareAuthoredContract } from "@/lib/contracts";

export type ProtocolIssue = { readonly path: string; readonly message: string };

/** Enough to fix a draft in one pass without validating an unbounded number of times. */
export const MAX_PROTOCOL_ISSUES = 25;
/** Added after the cap when the contract still has errors past it. */
export const MORE_PROTOCOL_ISSUES = `There are more than ${MAX_PROTOCOL_ISSUES} problems. Fix these, then check again.`;

type Json = Record<string, unknown>;
type Collection =
  "dimensions" | "measures" | "filters" | "allowedFilters" | "segments" | "relationships";

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const DATASET_PATH = /^\$\.datasets\[(\d+)\](.*)$/;
const ITEM_PATH =
  /^\.(dimensions|measures|filters|allowedFilters|segments|relationships)\[(\d+)\](.*)$/;
const COLLECTION_PATH = /^\.(dimensions|measures|filters|allowedFilters|segments|relationships)$/;
const SEMANTIC_KEYS = [
  "label",
  "description",
  "examples",
  "synonyms",
  "format",
  "unit",
  "currency",
  "timezone",
  "sensitivity",
];
const OPTIONAL_ITEM_KEYS = new Set(SEMANTIC_KEYS);
const OPTIONAL_DATASET_KEYS = new Set([
  ...SEMANTIC_KEYS,
  "owner",
  "freshness",
  "defaults",
  "timeField",
  "limits",
  "endpoint",
  "alternateTimeFields",
  "segments",
]);

/**
 * Every protocol error in the contract, not only the first.
 *
 * The protocol validator throws at the first problem. To find the next one,
 * the offending part is neutralised and the contract validated again: an
 * optional or unknown key is dropped, and anything else is swapped for a
 * valid stand-in that keeps its name, so references to it still resolve and
 * do not raise errors of their own. The stand-ins only steer this search;
 * whether the contract is valid is still decided by the protocol alone.
 */
export function collectProtocolIssues(contract: unknown): ProtocolIssue[] {
  const issues: ProtocolIssue[] = [];
  const seen = new Set<string>();
  let working = contract;
  for (;;) {
    let error: ProtocolDeploymentError;
    try {
      prepareAuthoredContract(working);
      return issues;
    } catch (caught) {
      if (!(caught instanceof ProtocolDeploymentError)) {
        issues.push({ path: "$", message: "The contract is not valid." });
        return issues;
      }
      error = caught;
    }
    if (issues.length === MAX_PROTOCOL_ISSUES) {
      issues.push({ path: "$", message: MORE_PROTOCOL_ISSUES });
      return issues;
    }
    // A stand-in that fails again means the search is stuck; report what it has.
    if (seen.has(error.path)) return issues;
    seen.add(error.path);
    issues.push({ path: error.path, message: describeProtocolError(error.code, error.path) });
    const next = neutralise(working, error);
    if (next === null) return issues;
    working = next;
  }
}

function neutralise(contract: unknown, error: ProtocolDeploymentError): unknown | null {
  const match = DATASET_PATH.exec(error.path);
  if (!match || !isRecord(contract) || !Array.isArray(contract.datasets)) return null;
  const index = Number(match[1]);
  const dataset = contract.datasets[index];
  const rest = match[2]!;
  if (!isRecord(dataset)) return null;

  const replaced = neutraliseInDataset(dataset, index, rest, error.code);
  const datasets = [...contract.datasets];
  datasets[index] = replaced;
  return { ...contract, datasets };
}

function neutraliseInDataset(dataset: Json, index: number, rest: string, code: string): Json {
  const item = ITEM_PATH.exec(rest);
  const items = item ? dataset[item[1]!] : undefined;
  if (item && Array.isArray(items)) {
    const collection = item[1] as Collection;
    const position = Number(item[2]);
    const current = items[position];
    const next = [...items];
    next[position] = isRecord(current)
      ? neutraliseItem(current, collection, position, item[3]!, code, dataset)
      : standIn(collection, `invalid_${position}`, dataset);
    return { ...dataset, [collection]: next };
  }

  const collection = COLLECTION_PATH.exec(rest)?.[1];
  const list = collection ? dataset[collection] : undefined;
  if (collection && code === "HQ_DEPLOYMENT_INVALID_REFERENCE" && Array.isArray(list)) {
    // Two items share a name. Renaming the later ones keeps the rest of the dataset checked.
    return { ...dataset, [collection]: renameDuplicates(list) };
  }

  const keys = dottedKeys(rest);
  if (keys && code === "HQ_DEPLOYMENT_UNKNOWN_FIELD") return withoutPath(dataset, keys);
  const key = /^\.(\w+)/.exec(rest)?.[1];
  // Kept rather than dropped, so a default grain that relies on it is not reported too.
  if (key === "timeField") return { ...dataset, timeField: "placeholder" };
  if (key && OPTIONAL_DATASET_KEYS.has(key)) return withoutKey(dataset, key);
  if (key === "tenant") return { ...dataset, tenant: tenantStandIn(dataset) };
  if (key === "source") return { ...dataset, source: "placeholder" };
  // Anything else (the name, a collection that is not a list) stubs the dataset.
  return emptyDataset(
    nameOr(dataset.name, `invalid_dataset_${index}`),
    "allowedFilters" in dataset,
  );
}

function neutraliseItem(
  item: Json,
  collection: Collection,
  position: number,
  rest: string,
  code: string,
  dataset: Json,
): Json {
  const keys = dottedKeys(rest);
  // A base measure with a `kind` is a mistyped derived measure: dropping the key
  // would only surface its derived fields as unknown too, so it is stood in whole.
  const mistypedKind = collection === "measures" && keys?.join(".") === "kind";
  if (keys && code === "HQ_DEPLOYMENT_UNKNOWN_FIELD" && !mistypedKind) {
    return withoutPath(item, keys);
  }
  if (keys?.length === 1 && OPTIONAL_ITEM_KEYS.has(keys[0]!)) return withoutKey(item, keys[0]!);
  return standIn(collection, nameOr(item.name, `invalid_${position}`), dataset);
}

/** Required when either the dataset or its endpoint asks for a tenant, so the two still agree. */
function tenantStandIn(dataset: Json): Json {
  const wants = (value: unknown) => isRecord(value) && value.kind === "required";
  const endpoint = dataset.endpoint;
  return wants(dataset.tenant) || (isRecord(endpoint) && wants(endpoint.tenant))
    ? { kind: "required", field: "placeholder" }
    : { kind: "not-required" };
}

function renameDuplicates(items: unknown[]): unknown[] {
  const names = new Set<string>();
  return items.map((item, position) => {
    if (!isRecord(item) || typeof item.name !== "string") return item;
    if (!names.has(item.name)) {
      names.add(item.name);
      return item;
    }
    return { ...item, name: nameOr(`${item.name}_duplicate_${position}`, `duplicate_${position}`) };
  });
}

/** `.a.b` as `["a", "b"]`; null for the item itself or a path through a list. */
function dottedKeys(rest: string): string[] | null {
  return /^(\.\w+)+$/.test(rest) ? rest.slice(1).split(".") : null;
}

function withoutPath(record: Json, keys: string[]): Json {
  const [key, ...deeper] = keys as [string, ...string[]];
  const child = record[key];
  if (deeper.length === 0 || !isRecord(child)) return withoutKey(record, key);
  return { ...record, [key]: withoutPath(child, deeper) };
}

function standIn(collection: Collection, name: string, dataset: Json): Json {
  switch (collection) {
    case "dimensions":
      return {
        name,
        type: "string",
        source: { kind: "column", column: "placeholder" },
        filterable: true,
        groupable: true,
      };
    case "measures":
      return { name, aggregation: "count", field: "placeholder", filters: [] };
    case "filters":
    case "allowedFilters":
      return { name, field: "placeholder", operators: ["eq"] };
    case "segments":
      return { name, predicate: { kind: "literal", value: true } };
    case "relationships":
      // Points back at its own dataset, which always exists.
      return {
        name,
        kind: "belongsTo",
        target: nameOr(dataset.name, "placeholder"),
        from: "placeholder",
        to: "placeholder",
        queryable: true,
      };
  }
}

/** A stand-in dataset in the shape of the contract it stands in (RFC 0015). */
function emptyDataset(name: string, version3: boolean): Json {
  return {
    name,
    source: "placeholder",
    tenant: { kind: "not-required" },
    dimensions: [],
    measures: [],
    [version3 ? "allowedFilters" : "filters"]: [],
    relationships: [],
  };
}

function withoutKey(record: Json, key: string): Json {
  const rest = { ...record };
  delete rest[key];
  return rest;
}

const nameOr = (value: unknown, fallback: string) =>
  isProtocolIdentifier(value) ? (value as string) : fallback;

const FIELD_MESSAGES: readonly [RegExp, string, string][] = [
  [/\.version$/, "HQ_DEPLOYMENT_INVALID_VALUE", "The contract version must be 2."],
  [
    /\.relationships\[\d+\]\.target$/,
    "HQ_DEPLOYMENT_INVALID_REFERENCE",
    "The relationship's target is not a dataset in this model.",
  ],
  [
    /\.relationships\[\d+\]\.queryable$/,
    "HQ_DEPLOYMENT_INVALID_VALUE",
    "hasMany relationships cannot be queryable; belongsTo and hasOne must be.",
  ],
  [
    /\.argField$/,
    "HQ_DEPLOYMENT_INVALID_VALUE",
    "argMax and argMin need an argField; other aggregations cannot have one.",
  ],
  [
    /\.level$/,
    "HQ_DEPLOYMENT_INVALID_VALUE",
    "percentile needs a level between 0 and 1; other aggregations cannot have one.",
  ],
  [
    /\.aggregation$/,
    "HQ_DEPLOYMENT_INVALID_VALUE",
    "Unknown aggregation. Use sum, count, countDistinct, avg, min, max, argMax, argMin, percentile, stddev or variance.",
  ],
  [
    /\.operators$/,
    "HQ_DEPLOYMENT_INVALID_VALUE",
    "A filter needs at least one operator, each listed once.",
  ],
  [
    /\.uses\[\d+\]\.measure$/,
    "HQ_DEPLOYMENT_INVALID_REFERENCE",
    "A derived measure can only use base measures of the same dataset.",
  ],
  [
    /\.uses$/,
    "HQ_DEPLOYMENT_INVALID_REFERENCE",
    "A derived measure needs at least one input, each with its own alias.",
  ],
  [
    /\.expression$/,
    "HQ_DEPLOYMENT_INVALID_REFERENCE",
    "The formula must use every alias in uses, and nothing else.",
  ],
  [
    /\.expression$/,
    "HQ_DEPLOYMENT_INVALID_VALUE",
    "The formula must combine its inputs with arithmetic or supported functions.",
  ],
  [
    /\.defaults\.dimensions$/,
    "HQ_DEPLOYMENT_INVALID_REFERENCE",
    "Default dimensions must be groupable dimensions of this dataset.",
  ],
  [
    /\.defaults\.timeGrain$/,
    "HQ_DEPLOYMENT_INVALID_REFERENCE",
    "A default time grain needs a time field.",
  ],
  [
    /\.endpoint\.tenant\.column$/,
    "HQ_DEPLOYMENT_INVALID_VALUE",
    "Auto-injected tenant filtering needs the tenant column.",
  ],
  [
    /\.endpoint\.tenant$/,
    "HQ_DEPLOYMENT_INVALID_REFERENCE",
    "The endpoint must require a tenant exactly when the dataset does.",
  ],
  [
    /\.(dimensions|measures|filters|allowedFilters|segments|relationships)$/,
    "HQ_DEPLOYMENT_INVALID_REFERENCE",
    "Two items in this list share a name.",
  ],
  [/\.datasets$/, "HQ_DEPLOYMENT_INVALID_REFERENCE", "Two datasets share a name."],
];

const CODE_MESSAGES: Record<string, string> = {
  HQ_DEPLOYMENT_TYPE: "Missing, or the wrong type of value.",
  HQ_DEPLOYMENT_INVALID_VERSION: "The contract version must be 2 or 3.",
  HQ_DEPLOYMENT_INVALID_IDENTIFIER:
    "Not a valid name: start with a letter or underscore and use only letters, digits and underscores.",
  HQ_DEPLOYMENT_INVALID_VALUE: "This value is not allowed here.",
  HQ_DEPLOYMENT_INVALID_REFERENCE: "Refers to something that does not exist.",
  HQ_DEPLOYMENT_TOO_MANY_ITEMS: "Too many items.",
  HQ_DEPLOYMENT_TOO_LARGE: "Too long.",
  HQ_DEPLOYMENT_UNSAFE_OBJECT: "Not plain JSON.",
};

/** A sentence a person or the assistant can act on, for one protocol error. */
export function describeProtocolError(code: string, path: string): string {
  if (code === "HQ_DEPLOYMENT_UNKNOWN_FIELD" && /\.measures\[\d+\]\.kind$/.test(path)) {
    return 'A measure\'s kind must be "derived". Leave it out for a base measure.';
  }
  if (code === "HQ_DEPLOYMENT_UNKNOWN_FIELD") {
    const key = /\.([^.[\]]+)$/.exec(path)?.[1] ?? "This field";
    return `"${key}" is not a field the contract allows here.`;
  }
  const specific = FIELD_MESSAGES.find(
    ([pattern, forCode]) => forCode === code && pattern.test(path),
  );
  return specific?.[2] ?? CODE_MESSAGES[code] ?? "The contract is not valid.";
}
