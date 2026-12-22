import type { ProtocolDatasetQuery } from "@hypequery/protocol";
import {
  queryFieldsFor,
  SERVED_QUERY_FIELDS,
  type QueryField,
} from "@/lib/contracts/served-capabilities";

/**
 * What the REST gateway and hosted MCP do with each field of Core's dataset
 * query, read from the served-capabilities table (`SERVED_QUERY_FIELDS`), which
 * is keyed by `keyof ProtocolDatasetQuery` so a field Core adds fails the
 * typecheck there until the app decides what each surface does with it.
 *
 * - served fields are copied from the caller into the semantic operation;
 * - `kind` and `dataset` are the route's, never the body's;
 * - an unmapped field is refused by name, never dropped: without `segments`
 *   the rows are no longer narrowed, so dropping it answers another question.
 *
 * Fail closed on everything else too: a body key that is neither a query field
 * nor one of the surface's transport keys is refused by name, so a field from
 * a newer client is never silently lost.
 */
export type GatewaySurface = "rest" | "mcp";

export const FORWARDED_QUERY_FIELDS: readonly (keyof ProtocolDatasetQuery)[] = queryFieldsFor(
  "rest",
  "serve",
);

/**
 * Keys a surface takes that are not query fields. Both ignore a caller's
 * `tenantId` and `token` (the tenant and credential come from the
 * authenticated request), and `query_dataset` names its dataset and grain
 * itself.
 */
const IGNORED_KEYS = ["tenantId", "token"];
const TRANSPORT_KEYS: Readonly<Record<GatewaySurface, readonly string[]>> = {
  rest: IGNORED_KEYS,
  mcp: [...IGNORED_KEYS, "dataset", "grain"],
};

/** MCP's `query_dataset` names `by` `grain`, and takes the dataset as an argument. */
const MCP_RENAMED: Partial<Record<QueryField, true>> = { by: true, dataset: true };

/** True when a value asks for nothing: an absent, `null` or empty-list field narrows nothing. */
function asksForNothing(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}

function knownKeys(surface: GatewaySurface): ReadonlySet<string> {
  const fields = (Object.keys(SERVED_QUERY_FIELDS) as QueryField[]).filter(
    (field) => !(surface === "mcp" && MCP_RENAMED[field]),
  );
  return new Set([...fields, ...TRANSPORT_KEYS[surface]]);
}

const KNOWN_KEYS: Readonly<Record<GatewaySurface, ReadonlySet<string>>> = {
  rest: knownKeys("rest"),
  mcp: knownKeys("mcp"),
};

const UNMAPPED_FIELDS: Readonly<Record<GatewaySurface, readonly string[]>> = {
  rest: queryFieldsFor("rest", "unmapped"),
  mcp: queryFieldsFor("mcp", "unmapped"),
};

/**
 * True when a body names a route-decided field with a value other than the
 * route's. An absent, `null` or empty value restates nothing, so it stands.
 */
function contradicts(record: Record<string, unknown>, field: string, routeValue: string): boolean {
  const value = record[field];
  return (
    Object.hasOwn(record, field) && !asksForNothing(value) && value !== "" && value !== routeValue
  );
}

/**
 * The fields in a caller's body that the surface would otherwise drop, in a
 * stable order: unmapped query fields, then unknown keys, each only when it
 * asks for something, then a `kind` other than `dataset`, then a `dataset`
 * other than the route's.
 *
 * `endpointDataset` is the dataset a REST route resolved from its URL: a body
 * naming another would otherwise run the URL's dataset and answer a different
 * question with no error. MCP's `query_dataset` takes the dataset as its own
 * argument, so it passes none.
 */
export function refusedQueryFields(
  body: unknown,
  surface: GatewaySurface = "rest",
  endpointDataset?: string,
): string[] {
  if (typeof body !== "object" || body === null) return [];
  const record = body as Record<string, unknown>;
  const refused = UNMAPPED_FIELDS[surface].filter(
    (field) => Object.hasOwn(record, field) && !asksForNothing(record[field]),
  );
  const known = KNOWN_KEYS[surface];
  // An unknown key that asks for nothing changes nothing, like an empty
  // unmapped field (a tile query's `transforms: []`, say).
  refused.push(
    ...Object.keys(record).filter((key) => !known.has(key) && !asksForNothing(record[key])),
  );
  // A body may say which kind it is; anything but a dataset query is not this route's.
  if (contradicts(record, "kind", "dataset")) refused.push("kind");
  if (endpointDataset !== undefined && contradicts(record, "dataset", endpointDataset))
    refused.push("dataset");
  return refused;
}
