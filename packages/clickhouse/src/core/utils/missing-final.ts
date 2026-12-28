import type { SelectQueryNode, TableSourceNode } from '../../types/index.js';
import type { ClickHouseSettings } from '../../types/clickhouse-settings.js';
import type { TableMetadataMap } from '../../types/table-metadata.js';
import { emitProcessWarning } from './process-warning.js';

export const MISSING_FINAL_WARNING_CODE = 'HYPEQUERY_MISSING_FINAL';

export type MissingFinalChecker = (query: SelectQueryNode<any, any>) => void;

const isEnabled = (value: unknown) => value === 1 || value === true || value === '1' || value === 'true';

/**
 * The real tables a query selects from without `FINAL`. `LIMIT BY` is a common
 * way to keep one row per key, so a query that uses it is left alone.
 */
function readsWithoutFinal(query: SelectQueryNode<any, any>): TableSourceNode[] {
  if (!query.from || query.limitBy) return [];
  if (query.from.kind === 'subquery') return readsWithoutFinal(query.from.query);
  return query.from.final || query.from.allowDuplicates || query.from.cte ? [] : [query.from];
}

/**
 * Returns a checker that warns, once per table, when a query reads a
 * `ReplacingMergeTree` without `FINAL`. It does nothing without table metadata
 * or when `NODE_ENV` is `production`.
 */
export function createMissingFinalChecker(
  tables: TableMetadataMap | undefined,
  connectionSettings?: ClickHouseSettings,
): MissingFinalChecker | undefined {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  if (!tables || env?.NODE_ENV === 'production') return undefined;
  const warned = new Set<string>();

  return query => {
    if (isEnabled(query.settings?.final ?? connectionSettings?.final)) return;
    for (const { name } of readsWithoutFinal(query)) {
      if (warned.has(name) || !Object.hasOwn(tables, name)) continue;
      if (!tables[name]!.engine.endsWith('ReplacingMergeTree')) continue;
      warned.add(name);
      emitProcessWarning(
        `"${name}" is a ReplacingMergeTree, so this query may read rows that have since been replaced. ` +
        `Add .final(), or .allowDuplicates() if that's fine here. In a dataset, set rowResolution: { kind: 'final' }.`,
        MISSING_FINAL_WARNING_CODE,
      );
    }
  };
}
