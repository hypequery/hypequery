import { createHash } from "node:crypto";
import type { MCPToolExecutor } from "@hypequery/mcp";
import type { McpPrincipalContext } from "./authorization";
import {
  createAuthorizedDiscoveryExecutor,
  type McpDiscoveryGeneration,
  readsAllCustomers,
} from "../mcp-catalog/discovery";

/**
 * How many distinct (generation, authorization shape) manifests to hold.
 *
 * Small on purpose. The cardinality is generations in flight multiplied by
 * distinct role/scope combinations, and both are small in practice: a
 * deployment has one active generation at a time, and credentials are minted
 * from a handful of role sets.
 */
export const MCP_DISCOVERY_CACHE_ENTRIES = 32;

/**
 * What the manifest actually depends on.
 *
 * Not the principal. `projectAuthorizedDeploymentContract` decides visibility
 * through `satisfiesDeploymentAccess`, which reads roles and scopes and nothing
 * else — not the subject or tenant value. Tenant presence, or a member's
 * all-customers read, determines whether tenant-required datasets are shown. Two
 * credentials with the same grants therefore see the same catalog by
 * construction, and keying on identity instead would make the cache miss on
 * every distinct token while proving nothing extra.
 *
 * Both sets are sorted, so grant order cannot split one logical shape across
 * two entries. They are joined with a separator that cannot occur in a role or
 * scope name, so `["a:b"]` and `["a", "b"]` cannot collide.
 */
/** A control character, so it cannot occur in a role or scope name. */
const SHAPE_SEPARATOR = "\u0001";

/** JSON with object keys sorted, so equal permission sets hash alike. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function authorizationShape(principal: McpPrincipalContext): string {
  // A signed-in operator carries neither, which is a shape like any other
  // and shares one entry rather than taking one per user.
  const roles = [...(principal.principal.roles ?? [])].sort().join(SHAPE_SEPARATOR);
  const scopes = [...(principal.principal.scopes ?? [])].sort().join(SHAPE_SEPARATOR);
  // An end user's catalog is narrowed by their permission set, so
  // its content is part of the shape; two users with the same set share it.
  const permission = principal.endUser
    ? createHash("sha256").update(canonicalJson(principal.endUser.permission)).digest("hex")
    : "no-permission-set";
  // A member reading across customers is listed the tenant-required datasets a
  // tenantless credential with the same grants is not, so they never share.
  const customers =
    principal.tenantId !== undefined
      ? "tenant"
      : readsAllCustomers(principal)
        ? "all-customers"
        : "no-tenant";
  return `${roles}${SHAPE_SEPARATOR}${scopes}${SHAPE_SEPARATOR}${customers}${SHAPE_SEPARATOR}${permission}`;
}

/**
 * Cache key for one manifest.
 *
 * The activation revision alone would be enough to be correct, since a rollback
 * mints a new revision even when it selects an older release. The release
 * identity is included anyway because it is content-addressed: together they
 * make a cache hit mean "this exact contract", which is the claim `_meta`
 * makes to the client.
 */
function cacheKey(generation: McpDiscoveryGeneration, principal: McpPrincipalContext): string {
  return [
    generation.draftId ?? "live",
    generation.activationRevision,
    generation.releaseIdentity,
    // Two members with different closed datasets are different catalogs of one release.
    generation.limitedForMember
      ? canonicalJson(generation.deployment.datasets.map((dataset) => String(dataset.name)).sort())
      : "every-dataset",
    authorizationShape(principal),
  ].join("|");
}

/**
 * Bounded, insertion-ordered, least-recently-used.
 *
 * A `Map` preserves insertion order, so re-inserting on read moves an entry to
 * the end and the oldest key is always first. Nothing here is invalidated:
 * releases are immutable and content-addressed, so a changed deployment
 * produces a different key rather than a stale value under the same one.
 */
const executors = new Map<string, MCPToolExecutor>();

export function getAuthorizedDiscoveryExecutor(
  generation: McpDiscoveryGeneration,
  principal: McpPrincipalContext,
): MCPToolExecutor {
  const key = cacheKey(generation, principal);
  const cached = executors.get(key);
  if (cached) {
    executors.delete(key);
    executors.set(key, cached);
    return cached;
  }

  const executor = createAuthorizedDiscoveryExecutor(generation, principal);
  executors.set(key, executor);
  if (executors.size > MCP_DISCOVERY_CACHE_ENTRIES) {
    const oldest = executors.keys().next();
    if (!oldest.done) executors.delete(oldest.value);
  }
  return executor;
}

/** Test seam. Nothing in request handling should need to clear this. */
export function resetAuthorizedDiscoveryCache(): void {
  executors.clear();
}
