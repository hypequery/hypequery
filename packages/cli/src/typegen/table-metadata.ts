/** Table engine and sorting key, written into the generated schema file. */
import type { TypeGenerationClickHouseClient } from './generate-types.js';

export interface TableInfo {
  engine: string;
  sortingKey: string;
}

/**
 * Reads each table's engine and sorting key. `Replicated` and `Shared` are
 * dropped from the engine: they say where the data lives, not how it reads, and
 * often differ between a local server and production.
 */
export async function readTableInfo(client: TypeGenerationClickHouseClient): Promise<Map<string, TableInfo>> {
  const result = await client.query({
    query: 'SELECT name, engine, sorting_key FROM system.tables WHERE database = currentDatabase()',
    format: 'JSONEachRow',
  });
  return new Map((await result.json()).map(({ name, engine, sorting_key }) => [
    name,
    { engine: engine.replace(/^(?:Replicated|Shared)(?=\w*MergeTree$)/, ''), sortingKey: sorting_key },
  ]));
}

/** One-line description of a table for its doc comment. */
export function describeTable({ engine, sortingKey }: TableInfo): string {
  const text = sortingKey ? `${engine}, sorted by ${sortingKey}` : engine;
  return text.replace(/\s+/g, ' ').replaceAll('*/', '*\\/');
}

/** Renders the `tables` value, which `createQueryBuilder` uses for development warnings. */
export function renderTableMetadata(tableNames: readonly string[], info: ReadonlyMap<string, TableInfo>): string {
  const entries = tableNames
    .filter((name) => info.has(name))
    .map((name) => `\n  ${JSON.stringify(name)}: { engine: ${JSON.stringify(info.get(name)!.engine)} },`);
  return `
/**
 * Table engines. Pass it as \`tables\` to createQueryBuilder() to be warned in
 * development when a query reads a ReplacingMergeTree without FINAL.
 * Needs @hypequery/clickhouse 2.17 or later.
 */
export const tables = {${entries.join('')}${entries.length ? '\n' : ''}} as const;
`;
}
