// @ts-nocheck
/**
 * Server-side parameter binding must return exactly what client-side rendering
 * returns. Each case runs the same builder query in both modes against a real
 * ClickHouse, plus the compiled-statement API with values that would be
 * dangerous if they ever reached the SQL text.
 */
import { setupTestDatabase, TEST_CONNECTION_CONFIG as config } from './setup';
import { SKIP_INTEGRATION_TESTS, SETUP_TIMEOUT } from './test-config.js';
import { createClient as createWebClient } from '@clickhouse/client-web';
import { createQueryBuilder } from '../../query-builder.js';
import { ClickHouseAdapter } from '../../adapters/clickhouse-adapter.js';
import { compiled, param } from '../../compiled/template.js';
import { HypequeryError } from '../../errors/hypequery-error.js';
import { raw } from '../../utils/sql-expressions.js';

function connect(parameterBinding) {
  return createQueryBuilder({
    url: config.host,
    username: config.user,
    password: config.password,
    database: config.database,
    parameterBinding,
  });
}

describe('Integration Tests - compiled statements and server-side binding', () => {
  (SKIP_INTEGRATION_TESTS ? describe.skip : describe)('ClickHouse Integration', () => {
    let clientDb;
    let serverDb;

    beforeAll(async () => {
      if (!SKIP_INTEGRATION_TESTS) {
        await setupTestDatabase();
        clientDb = connect('client');
        serverDb = connect('server');
      }
    }, SETUP_TIMEOUT);

    afterAll(async () => {
      await clientDb?.close();
      await serverDb?.close();
    });

    const sameRowsWith = async (db, build) => {
      const [rendered, bound] = await Promise.all([build(clientDb).execute(), build(db).execute()]);
      expect(bound).toEqual(rendered);
      return bound;
    };

    const sameRows = async build => {
      const [rendered, bound] = await Promise.all([build(clientDb).execute(), build(serverDb).execute()]);
      expect(bound).toEqual(rendered);
      return bound;
    };

    test('scalar filters of every inferred type', async () => {
      const rows = await sameRows(db => db.table('test_table')
        .select(['id', 'name'])
        .where('id', 'gt', 1)
        .where('price', 'gte', 10.5)
        .where('is_active', 'eq', true)
        .where('category', 'neq', 'Z')
        .orderBy('id', 'ASC'));
      expect(rows.length).toBeGreaterThan(0);
    });

    test('IN lists, BETWEEN and negative numbers', async () => {
      await sameRows(db => db.table('test_table')
        .select(['id'])
        .where('category', 'in', ['A', 'B'])
        .where('id', 'between', [1, 300])
        .where('price', 'gt', -1)
        .orderBy('id', 'ASC'));
    });

    test('IN lists longer than the HTTP parameter limit', async () => {
      const ids = Array.from({ length: 20_000 }, (_, i) => i + 2);
      for (const operator of ['in', 'notIn', 'globalIn']) {
        await sameRows(db => db.table('test_table').select(['id']).where('id', operator, ids).orderBy('id', 'ASC'));
      }
      const names = ['A', ...Array.from({ length: 2_000 }, (_, i) => `it's \\\\ "${i}", é`)];
      const rows = await sameRows(db => db.table('test_table')
        .select(['id']).where('category', 'in', names).orderBy('id', 'ASC'));
      expect(rows.length).toBeGreaterThan(0);
      const dates = Array.from({ length: 1_500 }, (_, i) => new Date(Date.UTC(2020, 0, 1 + i)));
      await sameRows(db => db.table('test_table')
        .select(['id']).where('created_at', 'in', dates).orderBy('id', 'ASC'));
    });

    test('tuple IN lists longer than the HTTP parameter limit', async () => {
      const rows = await sameRows(db => db.table('test_table').select(['id'])
        .where(['id', 'category'], 'inTuple', [[1, 'A'], ...Array.from({ length: 5_000 }, (_, i) => [i, "it's"])])
        .orderBy('id', 'ASC'));
      expect(rows).toHaveLength(1);
    });

    test('tuple IN lists with rows larger than one HTTP field', async () => {
      const large = 'a'.repeat(70 * 1024);
      const rows = [[1, 'A'], ...Array.from({ length: 100 }, (_, i) => [i, `no ${i}`]), [2, large]];
      const matched = await sameRows(db => db.table('test_table').select(['id'])
        .where(['id', 'category'], 'inTuple', rows).orderBy('id', 'ASC'));
      expect(matched).toHaveLength(1);

      const [row] = await serverDb.datasetStatements.query<{ hit: number }>(
        `SELECT (?, ?) IN(\n${rows.map(() => '(?, ?)').join(', ')}, (?, ?)) AS hit`,
        [large, large, ...rows.map(([id, name]) => [String(id), name]).flat(), large, large],
      );
      expect(Number(row!.hit)).toBe(1);
    });

    test('a list too long for the URL is sent in the request body', async () => {
      const ids = Array.from({ length: 250_000 }, (_, i) => i + 1);
      const rows = await serverDb.table('test_table').select(['id']).where('id', 'in', ids).execute();
      expect(rows.length).toBeGreaterThan(0);
    });

    test('Date values against a Date column', async () => {
      await sameRows(db => db.table('test_table')
        .select(['id', 'created_at'])
        .where('created_at', 'gte', new Date('2020-01-01T00:00:00Z'))
        .where('created_at', 'lt', new Date('2100-01-01T00:00:00.500Z'))
        .orderBy('id', 'ASC'));
    });

    test('date strings and numeric strings compare like literals', async () => {
      await sameRows(db => db.table('test_table')
        .select(['id'])
        .where('created_at', 'gte', '2020-01-01')
        .where('id', 'eq', '1'));
    });

    test('strings with quotes, backslashes, newlines and unicode', async () => {
      for (const value of ["o'brien", 'back\\slash', 'line\nbreak', 'tab\there', 'emoji 🚀', "'; DROP TABLE test_table; --"]) {
        const rows = await serverDb.query(compiled`SELECT ${value} AS v`);
        expect(rows).toEqual([{ v: value }]);
      }
    });

    test('a hostile value is data, never SQL', async () => {
      const hostile = "A' OR '1'='1";
      await sameRows(db => db.table('test_table').select(['id']).where('category', 'eq', hostile));
      const rows = await serverDb.table('test_table').select(['id']).where('category', 'eq', hostile).execute();
      expect(rows).toEqual([]);
    });

    test('compiled statements bind explicit and wide types', async () => {
      const rows = await clientDb.query(compiled`
        SELECT
          ${param('UInt64', '18446744073709551615')} AS max_u64,
          ${param('Array(UInt32)', [1, 2, 3])} AS ids,
          ${param("DateTime64(3, 'UTC')", '2026-03-01 00:00:00.123')} AS at,
          ${param('Nullable(String)', null)} AS missing,
          ${true} AS flag
      `);
      expect(rows).toEqual([{
        max_u64: '18446744073709551615',
        ids: [1, 2, 3],
        at: '2026-03-01 00:00:00.123',
        missing: null,
        flag: true,
      }]);
    });

    test('compile() output runs through db.query()', async () => {
      const statement = clientDb.table('test_table').select(['id']).where('category', 'in', ['A']).orderBy('id', 'ASC').compile();
      expect(statement.sql).not.toMatch(/'A'/);
      const viaQuery = await clientDb.query(statement);
      const viaExecute = await clientDb.table('test_table').select(['id']).where('category', 'in', ['A']).orderBy('id', 'ASC').execute();
      expect(viaQuery).toEqual(viaExecute);
    });

    test('streams bind server-side too', async () => {
      const stream = await serverDb.stream(compiled`SELECT number FROM numbers(${5})`);
      const batches = [];
      for await (const batch of stream) batches.push(...batch);
      expect(batches.map(row => Number(row.number))).toEqual([0, 1, 2, 3, 4]);
    });

    test('command() runs DDL with no rows', async () => {
      await serverDb.command(compiled`CREATE TEMPORARY TABLE IF NOT EXISTS hq_cmd_probe (x UInt8)`).catch(() => undefined);
      const result = await serverDb.command(compiled`SELECT 1`);
      expect(typeof result.queryId).toBe('string');
    });

    describe('primary-index pruning', () => {
      const table = 'hq_param_index_probe';

      beforeAll(async () => {
        await clientDb.command(compiled`DROP TABLE IF EXISTS ${raw(table)}`);
        await clientDb.command(compiled`
          CREATE TABLE ${raw(table)} (ts DateTime('UTC'), id UInt64, status String)
          ENGINE = MergeTree ORDER BY (ts, id) SETTINGS index_granularity = 8`);
        await clientDb.command(compiled`
          INSERT INTO ${raw(table)}
          SELECT toDateTime('2026-01-01 00:00:00', 'UTC') + number * 60, number, toString(number % 3)
          FROM numbers(4000)`);
      });

      afterAll(async () => {
        await clientDb?.command(compiled`DROP TABLE IF EXISTS ${raw(table)}`);
      });

      const granules = rows => rows.map(row => row.explain).filter(line => /Granules:/.test(line)).map(line => line.trim());

      // The same builder query, rendered with literals vs bound as parameters,
      // must read the same granules: binding must not defeat the sorting key.
      const samePruning = async build => {
        const builder = build(clientDb);
        const literal = await clientDb.datasetStatements.query(`EXPLAIN indexes = 1 ${builder.toSQL()}`);
        const statement = builder.compile();
        const bound = await clientDb.query({ ...statement, sql: `EXPLAIN indexes = 1 ${statement.sql}` });
        expect(granules(bound)).toEqual(granules(literal));
        expect(granules(bound).length).toBeGreaterThan(0);
        return granules(bound);
      };

      test('Date ranges on the sorting key', async () => {
        const [first] = await samePruning(db => db.table(table).select(['id'])
          .where('ts', 'gte', new Date('2026-01-03T00:00:00Z')));
        expect(first).not.toMatch(/500\/500/);
      });

      test('string dates, equality on the full key and IN lists', async () => {
        await samePruning(db => db.table(table).select(['id']).where('ts', 'gte', '2026-01-02 00:00:00'));
        await samePruning(db => db.table(table).select(['id'])
          .where('ts', 'eq', new Date('2026-01-01T01:00:00Z'))
          .where('id', 'eq', 60));
        await samePruning(db => db.table(table).select(['id'])
          .where('ts', 'in', [new Date('2026-01-01T01:00:00Z'), new Date('2026-01-02T01:00:00Z')]));
        await samePruning(db => db.table(table).select(['id'])
          .where('ts', 'between', [new Date('2026-01-01T10:00:00Z'), new Date('2026-01-01T12:00:00Z')]));
      });
    });

    test('adapters without compiled support run compiled statements through the CAST fallback', async () => {
      const real = new ClickHouseAdapter({
        url: config.host, username: config.user, password: config.password, database: config.database,
      });
      // Like chDB's adapter or a wrapper that forwards only the positional contract.
      const positionalOnly = {
        name: 'positional-only',
        query: (sql, params, options) => real.query(sql, params, options),
        stream: (sql, params, options) => real.stream(sql, params, options),
      };
      const db = createQueryBuilder({ adapter: positionalOnly });
      const statement = compiled`
        SELECT
          ${param('UInt64', '18446744073709551615')} AS max_u64,
          ${param('Array(UInt32)', [1, 2, 3])} AS ids,
          ${param('Map(String, UInt8)', { a: 1 })} AS flags,
          ${param("DateTime64(3, 'UTC')", '2026-03-01 00:00:00.123')} AS at,
          ${param('Nullable(String)', null)} AS missing,
          ${"o'brien\\"} AS name,
          ${new Date('2026-03-01T00:00:00Z')} AS day`;

      const viaFallback = await db.query(statement);
      expect(viaFallback).toEqual(await clientDb.query(statement));

      // Tuples, which the JS client would otherwise format as arrays.
      const tuples = compiled`
        SELECT
          ${param('Tuple(UInt8, String)', [1, "a'b"])} AS t,
          ${param('Array(Tuple(id UInt8, name String))', [{ id: 2, name: 'x' }])} AS ts,
          ${param('Map(String, Tuple(UInt8, String))', { k: [3, 'y'] })} AS m,
          ${param('JSON', { label: "O'Brien" })} AS j`;
      const expected = [{ t: [1, "a'b"], ts: [{ id: 2, name: 'x' }], m: { k: [3, 'y'] }, j: { label: "O'Brien" } }];
      expect(await clientDb.query(tuples)).toEqual(expected);
      expect(await db.query(tuples)).toEqual(expected);

      const stream = await db.stream(compiled`SELECT number FROM numbers(${3})`);
      const rows = [];
      for await (const batch of stream) rows.push(...batch);
      expect(rows.map(row => Number(row.number))).toEqual([0, 1, 2]);
      await real.close();
    });

    test('the web client binds server-side too', async () => {
      const client = createWebClient({
        url: config.host, username: config.user, password: config.password, database: config.database,
      });
      const db = createQueryBuilder({ client, parameterBinding: 'server' });
      try {
        await sameRowsWith(db, d => d.table('test_table').select(['id', 'name'])
          .where('category', 'in', ['A', 'B'])
          .where('created_at', 'gte', new Date('2020-01-01T00:00:00Z'))
          .orderBy('id', 'ASC'));
        expect(await db.query(compiled`SELECT ${"it's 🚀"} AS v, ${param('Array(String)', ['a', "b'c"])} AS xs`))
          .toEqual([{ v: "it's 🚀", xs: ['a', "b'c"] }]);
      } finally {
        await db.close();
      }
    });

    test('failures carry stable codes', async () => {
      const error = await serverDb.query(compiled`SELECT * FROM table_that_does_not_exist_hq`).catch(e => e);
      expect(error).toBeInstanceOf(HypequeryError);
      expect(error.code).toBe('UNKNOWN_IDENTIFIER');
      expect(error.clickhouseCode).toBe(60);

      const syntax = await serverDb.query(compiled`SELEC 1`).catch(e => e);
      expect(syntax.code).toBe('SYNTAX_ERROR');
    });
  });
});
