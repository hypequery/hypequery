import type { ExprNode, SelectQueryNode, TableSourceNode } from '../../types/index.js';
import type { TableMetadata, TableMetadataMap } from '../../types/table-metadata.js';
import { referencedNames } from './column-references.js';
import { emitProcessWarning } from './process-warning.js';

export const FULL_SCAN_WARNING_CODE = 'HYPEQUERY_FULL_SCAN';

export type FullScanChecker = (query: SelectQueryNode<any, any>) => void;

const SQL_WORDS = /^(?:AND|OR|NOT|IN|IS|NULL|LIKE|ILIKE|BETWEEN|TRUE|FALSE)$/i;

/** Warnings kept in memory per builder; a query's filters can vary without limit. */
const MAX_WARNINGS = 100;

/** The SQL on the left of every condition in a filter; a raw condition whole. */
function filterExpressions(expr: ExprNode | undefined): { sql: string; raw: boolean }[] {
  switch (expr?.kind) {
    case 'condition': return [{ sql: expr.column, raw: false }];
    case 'raw': return [{ sql: expr.expression, raw: true }];
    case 'group': return filterExpressions(expr.expression);
    case 'logical': return expr.conditions.flatMap(filterExpressions);
    case 'sequence': return expr.items.flatMap(item => filterExpressions(item.expression));
    default: return [];
  }
}

/** Names that stand for an expression in this query, which may read an indexed column. */
function aliasesOf(query: SelectQueryNode<any, any>): Set<string> {
  const texts = [...(query.select ?? []).map(item => item.selection), ...(query.ctes ?? []).map(cte => cte.expression)];
  return new Set(texts.flatMap(text =>
    [...text.matchAll(/\bAS\s+[`"]?([A-Za-z_][A-Za-z0-9_]*)/gi)].map(match => match[1]!)));
}

/**
 * The columns a query filters its table by, when none of them can use an
 * index. Undefined when one can, when there is no filter, or when that can't
 * be told from the query. Only names are returned: a filter's own text may
 * hold values, which must not reach a log.
 */
function unindexedFilters(
  query: SelectQueryNode<any, any>,
  source: TableSourceNode,
  indexColumns: readonly string[],
): string[] | undefined {
  const filters = [...filterExpressions(query.where), ...filterExpressions(query.prewhere)];
  // With a join, only a column qualified by this table is certainly its own.
  const own = `${source.name}.`;
  if (query.joins?.length && filters.some(filter => filter.raw || !filter.sql.startsWith(own))) return undefined;

  const aliases = aliasesOf(query);
  const names = new Set(filters.flatMap(filter => referencedNames(filter.sql)));
  // Checked before dropping qualifiers and keywords: a column can share their name.
  for (const name of names) {
    if (aliases.has(name) || indexColumns.includes(name)) return undefined;
  }
  const qualifiers = source.name.split('.');
  const columns = [...names].filter(name => !SQL_WORDS.test(name) && !qualifiers.includes(name));
  return columns.length ? columns.sort() : undefined;
}

/** The table a query reads, unless filters outside it may be pushed down to it. */
function filteredTable(query: SelectQueryNode<any, any>): [SelectQueryNode<any, any>, TableSourceNode] | undefined {
  if (query.from?.kind === 'subquery') {
    return query.where || query.prewhere ? undefined : filteredTable(query.from.query);
  }
  return query.from && !query.from.cte ? [query, query.from] : undefined;
}

/**
 * Returns a checker that warns, once per table and set of filters, when no
 * filter in a query can use the table's sorting key, partition key or skipping
 * indexes, so ClickHouse reads the whole table. A query without filters reads
 * it on purpose and is left alone. Does nothing without table metadata, when
 * `NODE_ENV` is `production`, or for the tables in `allowed`.
 */
export function createFullScanChecker(
  tables: TableMetadataMap | undefined,
  allowed: boolean | readonly string[] = false,
): FullScanChecker | undefined {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  if (!tables || allowed === true || env?.NODE_ENV === 'production') return undefined;
  const warned = new Set<string>();

  return query => {
    const read = filteredTable(query);
    if (!read) return;
    const [tableQuery, source] = read;
    const { name } = source;
    if (source.allowFullScan || (allowed && allowed.includes(name)) || !Object.hasOwn(tables, name)) return;
    const { sortingKey, indexColumns }: TableMetadata = tables[name]!;
    if (!sortingKey || !indexColumns?.length) return;

    const filters = unindexedFilters(tableQuery, source, indexColumns);
    if (!filters) return;
    const columns = filters.join(', ');
    const key = `${name}: ${columns}`;
    if (warned.has(key) || warned.size >= MAX_WARNINGS) return;
    warned.add(key);
    emitProcessWarning(
      `This query filters "${name}" only by ${columns}. The table is sorted by (${sortingKey}), so ClickHouse has to `
      + 'read all of it. Filter by a sorting key column too, or add .allowFullScan() if that\'s fine here. '
      + 'To allow it for a whole table, list the table in allowFullScan on createQueryBuilder().',
      FULL_SCAN_WARNING_CODE,
    );
  };
}
