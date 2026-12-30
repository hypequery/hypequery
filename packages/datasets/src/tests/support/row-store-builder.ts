/**
 * A query builder over rows held in memory, for tests that need results to
 * depend on the tenant and filters a query carries (cache and tenant isolation).
 *
 * Not shipped. It covers one table with `eq` / `in` conditions and `sum` /
 * `count`; anything else belongs in an integration test.
 */
import type { QueryBuilderFactoryLike, QueryBuilderLike } from '../../query-builder-protocol.js';

type Row = Record<string, unknown>;

const unquote = (name: string) => name.replace(/`/g, '');
const bare = (column: string) => unquote(column).split('.').at(-1)!;

const matches = (row: Row, column: string, operator: string, value: unknown) => {
  const actual = row[bare(column)];
  if (operator === 'eq') return actual === value;
  if (operator === 'in' && Array.isArray(value)) return value.includes(actual);
  throw new Error(`The row-store test builder does not support operator "${operator}".`);
};

export function createRowStoreFactory(tables: Record<string, Row[]>): QueryBuilderFactoryLike {
  function table(name: string): QueryBuilderLike {
    let rows = structuredClone(tables[unquote(name)] ?? []);
    const dimensions: { read: (row: Row) => unknown; alias: string }[] = [];
    const aggregates: { alias: string; compute: (group: Row[]) => number }[] = [];

    const select = (columns: string | string[]) => {
      for (const column of [columns].flat()) {
        const [source, alias] = column.split(/ AS /i);
        dimensions.push({
          alias: unquote(alias ?? bare(source!)),
          read: row => row[bare(source!)] ?? null,
        });
      }
      return builder;
    };
    const unsupported = () => { throw new Error('The row-store test builder supports only sum and count.'); };

    const builder: QueryBuilderLike = {
      select,
      sum: (column, alias) => {
        aggregates.push({
          alias: unquote(alias!), compute: group => group.reduce((total, row) => total + Number(row[bare(column)]), 0),
        });
        return builder;
      },
      count: (_column, alias) => {
        aggregates.push({ alias: unquote(alias!), compute: group => group.length });
        return builder;
      },
      countDistinct: unsupported, avg: unsupported, min: unsupported, max: unsupported,
      where: (column, operator, value) => {
        rows = rows.filter(row => matches(row, column, operator, value));
        return builder;
      },
      groupBy: () => builder,
      orderBy: () => builder,
      limit: () => builder,
      offset: () => builder,
      toSQLWithParams: () => ({ sql: `SELECT * FROM ${name}`, parameters: [] }),
      execute: async <T,>() => {
        const groups = new Map<string, Row[]>();
        if (dimensions.length === 0) groups.set('[]', []);
        for (const row of rows) {
          const key = JSON.stringify(dimensions.map(dimension => dimension.read(row)));
          groups.set(key, [...(groups.get(key) ?? []), row]);
        }
        return [...groups.values()].map(group => Object.fromEntries([
          ...dimensions.map(dimension => [dimension.alias, dimension.read(group[0]!)]),
          ...aggregates.map(aggregate => [aggregate.alias, aggregate.compute(group)]),
        ])) as T[];
      },
    };
    return builder;
  }
  return { table, rawQuery: async () => { throw new Error('The row-store test builder has no raw SQL.'); } };
}
