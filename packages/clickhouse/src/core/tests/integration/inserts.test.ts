import { ClickHouseConnection } from '../../connection.js';
import { ensureConnectionInitialized, TEST_CONNECTION_CONFIG } from './setup';
import { SKIP_INTEGRATION_TESTS, SETUP_TIMEOUT } from './test-config.js';
import { createQueryBuilder, buildJsonEachRowInsert } from '../../../index.js';

interface InsertTestSchema {
  insert_test: {
    id: 'Int32';
    name: 'String';
    amount: 'Float64';
    big: 'Int64';
    happened_at: 'DateTime64(3)';
    day: 'Date';
    tags: 'Array(String)';
    attributes: 'Map(String, String)';
    note: 'Nullable(String)';
    status: 'String';
  };
  insert_types_test: {
    id: 'UInt32';
    amount: 'Decimal64(4)';
    source_ip: 'IPv4';
    pair: 'Tuple(String, UInt64)';
    pairs: 'Array(Tuple(String, Int32))';
  };
}

interface InsertDefaultsSchema {
  insert_defaults_test: {
    id: 'UInt32';
    created_at: "DateTime('UTC')";
    day: 'Date';
    label: 'String';
    raw: 'String';
    upper_raw: 'String';
  };
}

interface InsertDefaults {
  insert_defaults_test: {
    created_at: 'DEFAULT';
    day: 'MATERIALIZED';
    label: 'ALIAS';
    raw: 'EPHEMERAL';
    upper_raw: 'DEFAULT';
  };
}

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS insert_test (
    id Int32,
    name String,
    amount Float64,
    big Int64,
    happened_at DateTime64(3),
    day Date,
    tags Array(String),
    attributes Map(String, String),
    note Nullable(String),
    status String DEFAULT 'pending'
  ) ENGINE = MergeTree()
  ORDER BY id
`;

const CREATE_TYPES_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS insert_types_test (
    id UInt32,
    amount Decimal64(4),
    source_ip IPv4,
    pair Tuple(String, UInt64),
    pairs Array(Tuple(String, Int32))
  ) ENGINE = MergeTree()
  ORDER BY id
`;

describe('Integration Tests - Inserts', () => {
  (SKIP_INTEGRATION_TESTS ? describe.skip : describe)('ClickHouse Integration', () => {
    let db: ReturnType<typeof createQueryBuilder<InsertTestSchema>>;

    beforeAll(async () => {
      ensureConnectionInitialized();
      const client = ClickHouseConnection.getClient();
      await client.command({ query: 'DROP TABLE IF EXISTS insert_test' });
      await client.command({ query: 'DROP TABLE IF EXISTS insert_types_test' });
      await client.command({ query: CREATE_TABLE_SQL });
      await client.command({ query: CREATE_TYPES_TABLE_SQL });

      db = createQueryBuilder<InsertTestSchema>({
        host: TEST_CONNECTION_CONFIG.host,
        username: TEST_CONNECTION_CONFIG.user,
        password: TEST_CONNECTION_CONFIG.password,
        database: TEST_CONNECTION_CONFIG.database,
      });
    }, SETUP_TIMEOUT);

    // Reads DateTime64 as epoch millis so the assertion does not depend on the
    // server timezone (the default text rendering uses the server's zone).
    const readHappenedAtMillis = async (id: number): Promise<number> => {
      const result = await ClickHouseConnection.getClient().query({
        query: 'SELECT toUnixTimestamp64Milli(happened_at) AS ms FROM insert_test WHERE id = {id:Int32}',
        query_params: { id },
        format: 'JSONEachRow',
      });
      const [row] = await result.json<{ ms: string | number }>();
      return Number(row.ms);
    };

    afterAll(async () => {
      const client = ClickHouseConnection.getClient();
      await client.command({ query: 'DROP TABLE IF EXISTS insert_test' });
      await client.command({ query: 'DROP TABLE IF EXISTS insert_types_test' });
    });

    test('inserts a full-width row and reads back the same values', async () => {
      const happenedAt = new Date('2026-03-04T05:06:07.890Z');

      const result = await db.insert('insert_test').values({
        id: 1,
        name: 'full-row',
        amount: 12.5,
        big: 9007199254740993n,
        happened_at: happenedAt,
        day: '2026-03-04',   // Date columns take 'YYYY-MM-DD' strings; JSONEachRow rejects datetime strings
        tags: ['a', 'b'],
        attributes: { source: 'integration' },
        note: null,
        status: 'explicit',
      }).execute();

      expect(result.executed).toBe(true);
      expect(result.queryId).not.toBe('');
      expect(Number(result.summary?.written_rows)).toBe(1);

      const [row] = await db.table('insert_test').select('*').where('id', 'eq', 1).execute();
      expect(row.name).toBe('full-row');
      expect(row.amount).toBe(12.5);
      expect(row.big).toBe('9007199254740993');
      expect(row.day).toBe('2026-03-04');
      expect(row.tags).toEqual(['a', 'b']);
      expect(row.attributes).toEqual({ source: 'integration' });
      expect(row.note).toBeNull();
      expect(row.status).toBe('explicit');
      expect(await readHappenedAtMillis(1)).toBe(happenedAt.getTime());
    });

    test('columns() subset lets ClickHouse fill DEFAULT and Nullable columns', async () => {
      const result = await db.insert('insert_test')
        .columns(['id', 'name', 'amount', 'big', 'happened_at', 'day', 'tags', 'attributes'])
        .values([
          {
            id: 2,
            name: 'defaulted',
            amount: 1,
            big: 2,
            happened_at: '2026-03-05 00:00:00.000',
            day: '2026-03-05',
            tags: [],
            attributes: {},
          },
        ])
        .execute();

      expect(result.executed).toBe(true);

      const [row] = await db.table('insert_test').select('*').where('id', 'eq', 2).execute();
      expect(row.status).toBe('pending');   // filled by column DEFAULT
      expect(row.note).toBeNull();          // Nullable defaults to NULL
    });

    test('inserts multiple rows in one request', async () => {
      const base = {
        amount: 0,
        big: 0,
        happened_at: '2026-03-06 00:00:00.000',
        day: '2026-03-06',
        tags: [],
        attributes: {},
        status: 'batch',
      };
      await db.insert('insert_test').values([
        { ...base, id: 10, name: 'batch-1' },
        { ...base, id: 11, name: 'batch-2' },
        { ...base, id: 12, name: 'batch-3' },
      ]).execute();

      const rows = await db.table('insert_test')
        .select(['id', 'name'])
        .where('status', 'eq', 'batch')
        .orderBy('id', 'ASC')
        .execute();
      expect(rows.map(row => row.name)).toEqual(['batch-1', 'batch-2', 'batch-3']);
    });

    test('inserts generator-supported decimal, IP, and tuple values', async () => {
      await db.insert('insert_types_test').values({
        id: 1,
        amount: '12.3456',
        source_ip: '192.168.1.10',
        pair: ['primary', 9007199254740993n],
        pairs: [['one', 1], ['two', 2]],
      }).execute();

      const [row] = await db.table('insert_types_test').select('*').execute();
      expect(Number(row.amount)).toBe(12.3456);
      expect(row.source_ip).toBe('192.168.1.10');
      expect(row.pair).toEqual(['primary', '9007199254740993']);
      expect(row.pairs).toEqual([['one', 1], ['two', 2]]);
    });

    // Pins the server behavior the insert row types rely on.
    test('fills defaulted columns, and reads an ephemeral one only when named', async () => {
      const client = ClickHouseConnection.getClient();
      await client.command({ query: 'DROP TABLE IF EXISTS insert_defaults_test' });
      await client.command({
        query: `CREATE TABLE insert_defaults_test (
          id UInt32,
          created_at DateTime('UTC') DEFAULT '2026-01-02 03:04:05',
          day Date MATERIALIZED toDate(created_at),
          label String ALIAS concat('#', toString(id)),
          raw String EPHEMERAL 'none',
          upper_raw String DEFAULT upper(raw)
        ) ENGINE = MergeTree ORDER BY id`,
      });

      try {
        const defaultsDb = createQueryBuilder<InsertDefaultsSchema, InsertDefaults>({ adapter: db.adapter });
        await defaultsDb.insert('insert_defaults_test').values({ id: 1 }).execute();
        await defaultsDb.insert('insert_defaults_test')
          .columns(['id', 'raw', 'created_at'])
          .values({ id: 2, raw: 'abc' })
          .execute();
        // The values the row type rejects: ignored in a full-width insert.
        await db.adapter.insert!('insert_defaults_test', [{ id: 3, day: '1999-01-01', raw: 'abc' }], {});

        const rows = await defaultsDb.table('insert_defaults_test')
          .select(['id', 'created_at', 'day', 'label', 'upper_raw'])
          .orderBy('id')
          .execute();
        const filled = { created_at: '2026-01-02 03:04:05', day: '2026-01-02' };
        expect(rows).toEqual([
          { id: 1, ...filled, label: '#1', upper_raw: 'NONE' },
          { id: 2, ...filled, label: '#2', upper_raw: 'ABC' },
          { id: 3, ...filled, label: '#3', upper_raw: 'NONE' },
        ]);

        // Named explicitly, a computed column is an error.
        await expect(db.adapter.insert!('insert_defaults_test', [{ id: 4, day: '1999-01-01' }], {
          columns: ['id', 'day'],
        })).rejects.toThrow(/MATERIALIZED/);
      } finally {
        await client.command({ query: 'DROP TABLE IF EXISTS insert_defaults_test' });
      }
    });

    test('an explicit empty batch is a no-op', async () => {
      const result = await db.insert('insert_test').values([]).execute();
      expect(result).toEqual({ queryId: '', executed: false });
    });

    test('buildJsonEachRowInsert renders a statement that runs verbatim (embedded-engine path)', async () => {
      // Mirrors how an embedded-engine adapter (e.g. chdb/hypequery) implements
      // DatabaseAdapter.insert: render the full statement, run it as SQL text.
      const statement = buildJsonEachRowInsert('insert_test', [{
        id: 20,
        name: 'helper',
        amount: 1.5,
        big: 123n,
        happened_at: new Date('2026-03-07T01:02:03.456Z'),
        day: '2026-03-07',
        tags: ['x'],
        attributes: { via: 'helper' },
        note: null,
        status: 'helper',
      }]);

      const client = ClickHouseConnection.getClient();
      await client.command({ query: statement });

      const [row] = await db.table('insert_test').select('*').where('id', 'eq', 20).execute();
      expect(row.name).toBe('helper');
      expect(row.big).toBe('123');
      expect(row.attributes).toEqual({ via: 'helper' });
      expect(await readHappenedAtMillis(20)).toBe(new Date('2026-03-07T01:02:03.456Z').getTime());
    });
  });
});
