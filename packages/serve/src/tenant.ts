/**
 * Utilities for multi-tenant query isolation
 */

/**
 * Creates a tenant-scoped query builder wrapper that automatically
 * adds WHERE clauses to filter by tenant.
 *
 * @example
 * ```typescript
 * const api = defineServe({
 *   context: ({ auth }) => ({
 *     db: createTenantScope(myDb, {
 *       tenantId: auth?.tenantId,
 *       column: 'organization_id',
 *     }),
 *   }),
 * });
 * ```
 */
export function createTenantScope<TDb extends { table: (name: string) => any; datasetTable?: unknown }>(
  db: TDb,
  options: {
    tenantId: string | null | undefined;
    column: string;
  }
): TDb {
  if (!options.tenantId) {
    return db;
  }

  const scoped = (start: (name: string) => any) => (name: string) => {
    const query = start(name);
    // Auto-inject tenant filter
    return query && typeof query.where === 'function'
      ? query.where(options.column, 'eq', options.tenantId)
      : query;
  };

  return {
    ...db,
    table: scoped(db.table.bind(db)),
    // Datasets starts its queries here instead of at `table()` when the
    // builder has an identifier policy, so it needs the same filter.
    ...(typeof db.datasetTable === 'function' && {
      datasetTable: scoped(db.datasetTable.bind(db)),
    }),
  };
}

/**
 * Resolves the tenant isolation mode. A `column` only has an effect under
 * auto-injection, so configuring one without a `mode` opts into it rather
 * than being silently ignored.
 */
export function resolveTenantMode(config: {
  mode?: 'auto-inject' | 'manual';
  column?: string;
}): 'auto-inject' | 'manual' {
  return config.mode ?? (config.column ? 'auto-inject' : 'manual');
}

/**
 * Runtime warning when tenant isolation might be misconfigured
 */
export function warnTenantMisconfiguration(options: {
  queryKey: string;
  hasTenantConfig: boolean;
  hasTenantId: boolean;
  mode?: string;
}) {
  if (!options.hasTenantConfig) {
    console.warn(
      `[hypequery/serve] Query "${options.queryKey}" accesses user data but has no tenant configuration. ` +
        `This may lead to data leaks. Add tenant config to defineServe or the query definition.`
    );
  } else if (options.hasTenantId && options.mode === 'manual') {
    console.warn(
      `[hypequery/serve] Query "${options.queryKey}" uses manual tenant mode. ` +
        `Ensure you manually filter queries by tenantId to prevent data leaks.`
    );
  }
}
