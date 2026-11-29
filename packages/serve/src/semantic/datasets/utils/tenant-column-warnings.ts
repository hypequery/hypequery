import type { AnyDatasetInstance } from '@hypequery/datasets';

/** A served dataset, named by the entry that registers it. */
export interface ServedTenantDataset {
  /** The `datasets` or `metrics` entry name, for the message. */
  readonly entry: string;
  readonly kind: 'dataset' | 'metric';
  readonly dataset: Pick<AnyDatasetInstance, 'name' | 'tenantKey'>;
}

/**
 * Startup warnings for Serve tenant config that cannot do what it appears to
 * on semantic endpoints. Dataset and metric endpoints filter on each dataset's
 * own `tenantKey`; Serve's `tenant.column` scopes only hand-written builder
 * queries. So a `column` that differs from a dataset's `tenantKey` is silently
 * unused there, and a dataset with no `tenantKey` refuses every request that
 * carries a tenant.
 *
 * Returns one message per affected entry; empty when tenancy is not configured.
 */
export function semanticTenantConfigWarnings(
  tenant: { readonly column?: string } | undefined,
  served: readonly ServedTenantDataset[],
): string[] {
  if (!tenant) return [];
  const warnings: string[] = [];
  for (const { entry, kind, dataset } of served) {
    const label = `${kind} "${entry}" (dataset "${dataset.name}")`;
    if (!dataset.tenantKey) {
      warnings.push(
        `[hypequery/serve] Tenant isolation is configured, but ${label} has no tenantKey. `
        + `Requests that carry a tenant will be refused with a 500. `
        + `Set tenantKey on the dataset to the column that holds the tenant id.`,
      );
    } else if (tenant.column && tenant.column !== dataset.tenantKey) {
      warnings.push(
        `[hypequery/serve] tenant.column is "${tenant.column}", but ${label} filters on its tenantKey "${dataset.tenantKey}". `
        + `Semantic endpoints always use the dataset's tenantKey; tenant.column only scopes hand-written builder queries.`,
      );
    }
  }
  return warnings;
}
