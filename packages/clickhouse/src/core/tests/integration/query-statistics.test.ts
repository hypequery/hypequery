// @ts-nocheck
/** The statistics must match ClickHouse's own query log, including for results larger than its response buffer. */
import { randomUUID } from 'node:crypto';
import { createClient as createWebClient } from '@clickhouse/client-web';
import { createQueryBuilder } from '../../query-builder.js';
import { ClickHouseConnection } from '../../connection.js';
import { compiled, param } from '../../compiled/template.js';
import { TEST_CONNECTION_CONFIG as config, initializeTestConnection, setupTestDatabase } from './setup.js';
import { SKIP_INTEGRATION_TESTS, SETUP_TIMEOUT } from './test-config.js';

const ROWS = 300_000;
const READONLY_USER = 'hypequery_statistics_readonly';
const PASSWORD = 'hypequery_readonly_test';

(SKIP_INTEGRATION_TESTS ? describe.skip : describe)('query statistics', () => {
  const admin = () => ClickHouseConnection.getClient();
  const connection = { url: config.host, username: config.user, password: config.password, database: config.database };
  const opened = [];
  const connect = options => {
    const db = createQueryBuilder({ ...connection, ...options });
    opened.push(db);
    return db;
  };

  beforeAll(async () => {
    await initializeTestConnection();
    await setupTestDatabase();
    await admin().command({ query: `DROP USER IF EXISTS ${READONLY_USER}` });
    await admin().command({
      query: `CREATE USER ${READONLY_USER} IDENTIFIED WITH plaintext_password BY '${PASSWORD}' SETTINGS readonly = 1`,
    });
    await admin().command({ query: `GRANT SELECT ON ${config.database}.* TO ${READONLY_USER}` });
  }, SETUP_TIMEOUT);

  afterAll(async () => {
    await Promise.all(opened.map(db => db.close()));
    await admin().command({ query: `DROP USER IF EXISTS ${READONLY_USER}` });
  });

  const measure = async (db, statement) => {
    const seen = [];
    const rows = await db.query(statement, { queryId: randomUUID(), onStatistics: s => seen.push(s) });
    expect(seen).toHaveLength(1);
    return { rows, statistics: seen[0] };
  };

  it('matches system.query_log for a large result, and leaves the rows unchanged', async () => {
    const db = connect({});
    const statement = compiled`SELECT number, toString(number) AS text FROM numbers(${param('UInt64', ROWS)})`;
    const { rows, statistics } = await measure(db, statement);

    expect(rows).toEqual(await db.query(statement));
    expect(statistics.readRows).toBe(ROWS);
    expect(statistics.elapsedMs === undefined || statistics.elapsedMs > 0).toBe(true);

    await admin().command({ query: 'SYSTEM FLUSH LOGS' });
    const log = await (await admin().query({
      query: `SELECT toUInt32(read_rows) AS readRows, toUInt32(read_bytes) AS readBytes FROM system.query_log
              WHERE query_id = {id:String} AND type = 'QueryFinish'`,
      query_params: { id: statistics.queryId },
      format: 'JSONEachRow',
    })).json();
    expect(log).toEqual([{ readRows: statistics.readRows, readBytes: statistics.readBytes }]);
  });

  it('works for a readonly = 1 user', async () => {
    const db = connect({ username: READONLY_USER, password: PASSWORD, integerJsonEncoding: 'server-default' });
    const { rows, statistics } = await measure(db, compiled`SELECT id FROM test_table`);
    expect(statistics.readRows).toBe(rows.length);
  });

  it('works through the web client', async () => {
    const db = createQueryBuilder({ client: createWebClient(connection) });
    opened.push(db);
    const { statistics } = await measure(db, compiled`SELECT id FROM test_table`);
    expect(statistics.readRows).toBeGreaterThan(0);
  });

  it('reports nothing for a failed query and still throws', async () => {
    const seen = [];
    await expect(connect({}).query(compiled`SELECT throwIf(number = 250000) FROM numbers(300000)`, { onStatistics: s => seen.push(s) }))
      .rejects.toThrow();
    expect(seen).toEqual([]);
  });
});
