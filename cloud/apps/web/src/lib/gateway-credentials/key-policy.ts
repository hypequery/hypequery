import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { MCP_REQUIRED_SCOPE } from "@/lib/endpoints/mcp-scope";

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

/** One published dataset, as a new key's access sees it. */
export interface KeyPolicyDataset {
  readonly name: string;
  /** Anyone may call it, with or without a key. */
  readonly public: boolean;
  /** A key must hold every one of these roles. */
  readonly roles: readonly string[];
  /** And every one of these scopes. */
  readonly scopes: readonly string[];
  /** Requests must name one customer and see only their rows. */
  readonly customerScoped: boolean;
}

/** What the active release asks of an API key: the choices the create dialog offers. */
export interface KeyPolicy {
  readonly datasets: readonly KeyPolicyDataset[];
  /** Every role some dataset requires, sorted. */
  readonly roles: readonly string[];
  /** Every scope some dataset requires, sorted, without MCP's. */
  readonly scopes: readonly string[];
}

const sortedUnique = (values: Iterable<string>) => [...new Set(values)].sort();

/**
 * The published datasets' access, from the active release. Datasets with no
 * endpoint aren't callable with a key, so they are left out.
 */
export function keyPolicyOf(datasets: readonly Dataset[]): KeyPolicy {
  const published = datasets.flatMap((dataset): KeyPolicyDataset[] => {
    const endpoint = dataset.endpoint;
    if (!endpoint) return [];
    const access = endpoint.access;
    return [
      {
        name: String(dataset.name),
        public: access.kind === "public",
        roles: access.kind === "authenticated" ? sortedUnique(access.roles) : [],
        scopes: access.kind === "authenticated" ? sortedUnique(access.scopes) : [],
        customerScoped: dataset.tenant.kind === "required" || endpoint.tenant.kind === "required",
      },
    ];
  });
  return {
    datasets: published.sort((a, b) => a.name.localeCompare(b.name)),
    roles: sortedUnique(published.flatMap((dataset) => dataset.roles)),
    scopes: sortedUnique(published.flatMap((dataset) => dataset.scopes)).filter(
      (scope) => scope !== MCP_REQUIRED_SCOPE,
    ),
  };
}

export interface DatasetReach {
  readonly dataset: KeyPolicyDataset;
  readonly missingRoles: readonly string[];
  readonly missingScopes: readonly string[];
}

/**
 * Which datasets a key with these roles and scopes may call in the release,
 * and what each other one is missing. A key needs every role and every scope
 * a dataset lists, as `@hypequery/deployment` checks them
 * (`satisfiesDeploymentAccess`).
 */
export function datasetReach(
  policy: KeyPolicy,
  roles: readonly string[],
  scopes: readonly string[],
): { readonly callable: readonly KeyPolicyDataset[]; readonly blocked: readonly DatasetReach[] } {
  const heldRoles = new Set(roles);
  const heldScopes = new Set(scopes);
  const callable: KeyPolicyDataset[] = [];
  const blocked: DatasetReach[] = [];
  for (const dataset of policy.datasets) {
    const missingRoles = dataset.roles.filter((role) => !heldRoles.has(role));
    const missingScopes = dataset.scopes.filter((scope) => !heldScopes.has(scope));
    if (missingRoles.length === 0 && missingScopes.length === 0) callable.push(dataset);
    else blocked.push({ dataset, missingRoles, missingScopes });
  }
  return { callable, blocked };
}

/**
 * Roles and scopes a key would carry that no dataset in the release asks
 * for. They grant nothing today; `mcp:invoke` is never unused, it opens MCP.
 */
export function unusedClaims(
  policy: KeyPolicy,
  roles: readonly string[],
  scopes: readonly string[],
): { readonly roles: readonly string[]; readonly scopes: readonly string[] } {
  const usedRoles = new Set(policy.roles);
  const usedScopes = new Set([...policy.scopes, MCP_REQUIRED_SCOPE]);
  return {
    roles: roles.filter((role) => !usedRoles.has(role)),
    scopes: scopes.filter((scope) => !usedScopes.has(scope)),
  };
}
