import type { TypeGenerationClickHouseClient } from '../../typegen/index.js';
import type { IntrospectedColumn, IntrospectedTable, SchemaIntrospector } from './types.js';

/**
 * Introspect the configured ClickHouse database with `SHOW TABLES` and
 * `DESCRIBE TABLE`. Columns keep their ClickHouse type; the generator reads
 * dimension types, named tuples and aggregate states from it.
 */
export function clickhouseIntrospector(client: TypeGenerationClickHouseClient): SchemaIntrospector {
  return {
    engine: 'ClickHouse',
    async listTables(): Promise<IntrospectedTable[]> {
      const result = await client.query({ query: 'SHOW TABLES', format: 'JSONEachRow' });
      const tables = await result.json() as unknown as Array<{ name: string }>;
      return tables
        // System and materialized-view inner tables are never datasets.
        .filter((table) => !table.name.startsWith('system.') && !table.name.startsWith('.inner'))
        .map((table) => ({ name: table.name, source: table.name }));
    },
    async describeTable(table: IntrospectedTable): Promise<IntrospectedColumn[]> {
      const result = await client.query({ query: `DESCRIBE TABLE ${table.source}`, format: 'JSONEachRow' });
      return await result.json() as unknown as IntrospectedColumn[];
    },
  };
}
