/** Table engine and sorting key, written into the generated schema file. */
import { sortingKeyColumns } from '../utils/clickhouse-engine-metadata.js';
import type { DescribedTable } from './column-defaults.js';
import type { TypeGenerationClickHouseClient } from './generate-types.js';

export interface TableInfo {
  engine: string;
  sortingKey: string;
  /**
   * Columns whose filters can skip data, apart from `ALIAS` columns. Undefined
   * when that isn't known, as for a table with a projection.
   */
  indexColumns?: string[];
}

/**
 * Reads each table's engine and sorting key. `Replicated` and `Shared` are
 * dropped from the engine: they say where the data lives, not how it reads, and
 * often differ between a local server and production.
 */
export async function readTableInfo(client: TypeGenerationClickHouseClient): Promise<Map<string, TableInfo>> {
  const skippingIndexes = await readSkippingIndexes(client);
  const result = await client.query({
    query: 'SELECT name, engine, sorting_key, partition_key, create_table_query FROM system.tables WHERE database = currentDatabase()',
    format: 'JSONEachRow',
  });
  return new Map((await result.json()).map(({ name, engine, sorting_key, partition_key, create_table_query }) => {
    const known = sorting_key && skippingIndexes && !/\bPROJECTION\b/i.test(create_table_query);
    const expressions = [sorting_key, partition_key ?? '', ...(skippingIndexes?.get(name) ?? [])];
    return [name, {
      engine: engine.replace(/^(?:Replicated|Shared)(?=\w*MergeTree$)/, ''),
      sortingKey: sorting_key,
      ...(known && { indexColumns: [...new Set(expressions.flatMap(sortingKeyColumns))] }),
    }];
  }));
}

/** Skipping index expressions by table, sorted so the output is stable, or undefined when the user can't read them. */
async function readSkippingIndexes(client: TypeGenerationClickHouseClient): Promise<Map<string, string[]> | undefined> {
  try {
    const result = await client.query({
      query: 'SELECT table, groupArray(expr) AS expressions FROM system.data_skipping_indices '
        + 'WHERE database = currentDatabase() GROUP BY table',
      format: 'JSONEachRow',
    });
    const rows = await result.json() as unknown as { table: string; expressions: string[] }[];
    return new Map(rows.map(({ table, expressions }) => [table, [...expressions].sort()]));
  } catch {
    return undefined;
  }
}

/** One-line description of a table for its doc comment. */
export function describeTable({ engine, sortingKey }: TableInfo): string {
  const text = sortingKey ? `${engine}, sorted by ${sortingKey}` : engine;
  return text.replaceAll('*/', '*\\/');
}

/** Renders the `tables` value, which `createQueryBuilder` uses for development warnings. */
export function renderTableMetadata(
  tables: readonly DescribedTable[],
  info: ReadonlyMap<string, TableInfo>,
): string {
  const entries = tables.filter(({ name }) => info.has(name)).map(({ name, columns }) => {
    const { engine, sortingKey, indexColumns } = info.get(name)!;
    const fields = [`engine: ${JSON.stringify(engine)}`];
    if (indexColumns?.length) {
      // An ALIAS column stands for an expression that may read an indexed one.
      const aliases = columns.filter((column) => column.default_type === 'ALIAS').map((column) => column.name);
      fields.push(
        `sortingKey: ${JSON.stringify(sortingKey)}`,
        `indexColumns: [${[...new Set([...indexColumns, ...aliases])].map((column) => JSON.stringify(column)).join(', ')}]`,
      );
    }
    return `\n  ${JSON.stringify(name)}: { ${fields.join(', ')} },`;
  });
  return `
/**
 * Table engines and sorting keys. Pass it as \`tables\` to createQueryBuilder()
 * to be warned in development when a query reads a ReplacingMergeTree without
 * FINAL, or filters a table only by columns its indexes don't cover.
 * Needs @hypequery/clickhouse 2.17 or later, and 2.18 for the filter warning.
 */
export const tables = {${entries.join('')}${entries.length ? '\n' : ''}} as const;
`;
}
