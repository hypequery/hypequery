/**
 * Datasets against a live Postgres. Every expected value is computed in JS
 * from the seeded rows, so a wrong spelling shows as a wrong number rather
 * than a snapshot diff.
 *
 * POSTGRES_URL=postgres://postgres@localhost:55432/postgres pnpm --filter @hypequery/postgres test:integration
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatasetClient, dataset, dimension, measure, type TimeGrain } from '@hypequery/datasets';
import { createPgDriver, createPostgresQueryBuilder, postgresDatasetSqlDialect } from '../../index.js';
import { Orders, TENANT } from '../fixtures.js';

const url = process.env.POSTGRES_URL;
/**
 * Set when POSTGRES_URL goes through a pooler (CI's PgBouncer job). The
 * driver cancels an aborted statement with pg_cancel_backend(processID), and
 * a transaction-mode pooler reports its own process id, so the statement runs
 * on until statement_timeout; only the client side is asserted there.
 */
const pooled = Boolean(process.env.POSTGRES_POOLER);
const SCHEMA = 'analytics';

interface OrderRow {
  id: number; tenant: string; customer: number | null; status: string | null; region: string;
  gift: boolean; amount: number; at: string;
}

const ORDERS: OrderRow[] = [
  { id: 1, tenant: 'acme', customer: 1, status: 'paid', region: 'eu', gift: false, amount: 1000, at: '2026-01-01T10:00:00Z' },
  { id: 2, tenant: 'acme', customer: 1, status: 'paid', region: 'us', gift: true, amount: 2500, at: '2026-01-02T03:00:00Z' },
  { id: 3, tenant: 'acme', customer: 2, status: 'shipped', region: 'eu', gift: false, amount: 700, at: '2026-01-05T12:00:00Z' },
  { id: 4, tenant: 'acme', customer: 3, status: 'refunded', region: 'apac', gift: false, amount: 300, at: '2026-02-10T12:00:00Z' },
  { id: 5, tenant: 'acme', customer: null, status: null, region: 'us', gift: false, amount: 50, at: '2026-02-11T00:30:00Z' },
  { id: 6, tenant: 'acme', customer: 2, status: 'paid', region: 'us', gift: true, amount: 4100, at: '2026-03-01T23:00:00Z' },
  { id: 7, tenant: 'other', customer: 9, status: 'paid', region: 'eu', gift: false, amount: 99999, at: '2026-01-03T00:00:00Z' },
];
// Customer 2 is duplicated on purpose: a single-match join must not double-count its orders.
const CUSTOMERS = [
  { id: 1, tenant: 'acme', country: 'DE', tier: 'gold' },
  { id: 2, tenant: 'acme', country: 'US', tier: 'silver' },
  { id: 2, tenant: 'acme', country: 'US', tier: 'silver' },
  { id: 3, tenant: 'acme', country: 'JP', tier: 'gold' },
  { id: 9, tenant: 'other', country: 'FR', tier: 'gold' },
];

const acme = ORDERS.filter(order => order.tenant === 'acme');
const sum = (rows: OrderRow[]) => rows.reduce((total, row) => total + row.amount, 0);

describe.skipIf(!url)('datasets on Postgres', () => {
  let pool: pg.Pool;
  let client: ReturnType<typeof createDatasetClient>;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 4 });
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.query(`CREATE SCHEMA ${SCHEMA}`);
    await pool.query(`CREATE TABLE ${SCHEMA}.orders (
      id int, tenant_id text, customer_id int, status text, region_code text, is_gift boolean,
      amount_cents bigint, created_at timestamptz)`);
    await pool.query(`CREATE TABLE ${SCHEMA}.customers (customer_id int, tenant_id text, country_code text, tier text)`);
    for (const o of ORDERS) {
      await pool.query(`INSERT INTO ${SCHEMA}.orders VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [o.id, o.tenant, o.customer, o.status, o.region, o.gift, o.amount, o.at]);
    }
    for (const c of CUSTOMERS) {
      await pool.query(`INSERT INTO ${SCHEMA}.customers VALUES ($1, $2, $3, $4)`, [c.id, c.tenant, c.country, c.tier]);
    }
    client = createDatasetClient({ queryBuilder: createPostgresQueryBuilder({ pool }) });
  });

  afterAll(async () => {
    await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool?.end();
  });

  const run = async (query: object) => (await client.execute(Orders, query as never, TENANT)).data as Record<string, unknown>[];

  it('aggregates every measure kind, scoped to the tenant', async () => {
    const rows = await run({
      measures: ['revenue', 'orders', 'buyers', 'approxBuyers', 'avgAmount', 'minAmount', 'maxAmount', 'topRegion', 'bottomRegion'],
    });
    const amounts = acme.map(order => order.amount);
    expect(rows).toEqual([{
      revenue: String(sum(acme)),
      orders: String(acme.filter(order => order.status !== null).length),
      buyers: '3',
      approxBuyers: '3',
      avgAmount: String(sum(acme) / acme.length),
      minAmount: String(Math.min(...amounts)),
      maxAmount: String(Math.max(...amounts)),
      topRegion: 'US',
      bottomRegion: 'US',
    }]);
  });

  it('keeps grouped alternatives and negated filters inside tenant scope', async () => {
    const rows = await run({ measures: ['revenue'], filters: [
      { or: [
        { field: 'status', operator: 'eq', value: 'shipped' },
        { not: { field: 'status', operator: 'like', value: 'ref%' } },
      ] },
      { not: { field: 'amount', operator: 'between', value: [900, 2600] } },
    ] });
    expect(rows).toEqual([{ revenue: '4800' }]);
  });

  it.each([[[]], [['customer.country']]])('keeps an OR in field SQL inside the tenant scope (dimensions %j)', async dimensions => {
    for (const value of [true, false]) {
      // SQL three-valued logic: a NULL status makes the OR NULL unless the order is a gift.
      const matches = acme.filter(order => (order.gift || (order.status === null ? null : order.status === 'paid')) === value);
      const rows = await run({ dimensions, measures: ['revenue'], filters: [{ field: 'giftOrPaid', operator: 'eq', value }] });
      expect(rows.reduce((total, row) => total + Number(row.revenue), 0)).toBe(sum(matches));
    }
  });

  it('filters a SQL measure on a relationship, reading only this tenant\'s rows', async () => {
    const gold = new Set(CUSTOMERS.filter(customer => customer.tenant === 'acme' && customer.tier === 'gold').map(customer => customer.id));
    const net = acme.filter(order => !order.gift);
    expect(await run({ measures: ['netRevenue', 'goldNetRevenue'] })).toEqual([{
      netRevenue: String(sum(net)),
      goldNetRevenue: String(sum(net.filter(order => order.customer !== null && gold.has(order.customer)))),
    }]);
  });

  it('computes percentile, stddev and variance', async () => {
    const [row] = await run({ measures: ['p95', 'spread', 'variance'] });
    const amounts = acme.map(order => order.amount).sort((a, b) => a - b);
    const mean = sum(acme) / acme.length;
    const variance = amounts.reduce((total, value) => total + (value - mean) ** 2, 0) / (amounts.length - 1);
    const rank = 0.95 * (amounts.length - 1);
    const p95 = amounts[Math.floor(rank)]! + (rank % 1) * (amounts[Math.ceil(rank)]! - amounts[Math.floor(rank)]!);
    expect(Number(row!.p95)).toBeCloseTo(p95, 6);
    expect(Number(row!.variance)).toBeCloseTo(variance, 6);
    expect(Number(row!.spread)).toBeCloseTo(Math.sqrt(variance), 6);
  });

  it('applies measure filters, segments, caller filters and NULLS LAST ordering', async () => {
    const [filtered] = await run({ measures: ['giftOrders', 'regionalOrders'] });
    expect(filtered).toEqual({ giftOrders: '2', regionalOrders: '4' });

    const segment = await run({ dimensions: ['region'], measures: ['revenue'], segments: ['paid'], orderBy: [{ field: 'region', direction: 'asc' }] });
    expect(segment).toEqual([{ region: 'EU', revenue: '1000' }, { region: 'US', revenue: '6600' }]);

    const byStatus = await run({ dimensions: ['status'], measures: ['revenue'], orderBy: [{ field: 'status', direction: 'desc' }] });
    expect(byStatus.map(row => row.status)).toEqual(['shipped', 'refunded', 'paid', null]);

    const filteredRows = await run({
      dimensions: ['status'], measures: ['revenue'],
      filters: [{ field: 'status', operator: 'in', value: ['paid', 'shipped'] }, { field: 'status', operator: 'like', value: '%a%' }],
    });
    expect(filteredRows).toEqual([{ status: 'paid', revenue: '7600' }]);
  });

  it('divides in floating point in derived measures and having', async () => {
    const rows = await run({ dimensions: ['status'], measures: ['averageOrderValue'], orderBy: [{ field: 'averageOrderValue', direction: 'desc' }] });
    const paid = acme.filter(order => order.status === 'paid');
    expect(rows[0]).toEqual({ status: 'paid', averageOrderValue: String(Math.round((sum(paid) / paid.length) * 100) / 100) });

    const having = await run({
      dimensions: ['customerId'], measures: ['revenue', 'averageOrderValue'],
      having: [{ measure: 'averageOrderValue', operator: 'between', value: [1000, 2500] }],
    });
    expect([...having].sort((a, b) => Number(a.customerId) - Number(b.customerId))).toEqual([
      { customerId: 1, revenue: '3500', averageOrderValue: '1750' },
      { customerId: 2, revenue: '4800', averageOrderValue: '2400' },
    ]);
  });

  it('traverses relationships with a single-match join (no fan-out from duplicate keys)', async () => {
    const rows = await run({ dimensions: ['customer.country'], measures: ['revenue', 'customer.customers'], orderBy: [{ field: 'revenue', direction: 'desc' }] });
    expect(rows).toEqual([
      { 'customer.country': 'US', revenue: '4800', 'customer.customers': '1' },
      { 'customer.country': 'DE', revenue: '3500', 'customer.customers': '1' },
      { 'customer.country': 'JP', revenue: '300', 'customer.customers': '1' },
      { 'customer.country': null, revenue: '50', 'customer.customers': '0' },
    ]);
  });

  it('buckets by grain in the query timezone with Sunday weeks', async () => {
    const day = await run({ by: 'day', measures: ['revenue'], timezone: 'America/New_York', filters: [{ field: 'createdAt', operator: 'lt', value: '2026-01-03' }] });
    expect(day).toEqual([
      { period: '2026-01-01 00:00:00', revenue: '3500' },
    ]);
    const week = await run({ by: 'week', measures: ['revenue'] });
    expect(week.map(row => row.period)).toEqual(['2025-12-28', '2026-01-04', '2026-02-08', '2026-03-01']);
    const instant = await run({ measures: ['revenue'], filters: [{ field: 'createdAt', operator: 'gte', value: '2026-03-01T23:00:00Z' }], timezone: 'Asia/Tokyo' });
    expect(instant).toEqual([{ revenue: '4100' }]);
  });

  it('streams the same rows execute returns', async () => {
    const query = { dimensions: ['status'], measures: ['revenue', 'orders'], orderBy: [{ field: 'revenue', direction: 'desc' }] };
    const expected = await run(query);
    const { data } = await client.stream(Orders, query as never, TENANT);
    const streamed: Record<string, unknown>[] = [];
    for await (const batch of data as unknown as AsyncIterable<Record<string, unknown>[]>) streamed.push(...batch);
    expect(streamed).toEqual(expected);
  });

  it('refuses raw SQL that only a ClickHouse lexer reads as one literal', async () => {
    // ClickHouse treats \' as an escaped quote, so this is one string there.
    // Under Postgres standard strings 'a\' closes, and the DELETE is code.
    const Evil = dataset('evil', {
      source: `${SCHEMA}.orders`,
      dimensions: { x: dimension.string({ sql: "status || 'a\\'; DELETE FROM analytics.orders; SELECT '", dependencies: ['status'] }) },
      measures: { n: measure.count('x') },
    });
    await expect(client.execute(Evil, { dimensions: ['x'], measures: ['n'] } as never)).rejects.toThrow(/sql/i);
    expect((await pool.query(`SELECT count(*) AS n FROM ${SCHEMA}.orders`)).rows[0].n).toBe(String(ORDERS.length));
  });
});

describe.skipIf(!url)('pg driver', () => {
  let pool: pg.Pool;
  beforeAll(() => { pool = new pg.Pool({ connectionString: url, max: 2 }); });
  afterAll(async () => { await pool?.end(); });

  it('rounds exact totals away from zero and float ties to even', async () => {
    const round = (value: string) => postgresDatasetSqlDialect.formulaFunction('round', [value, '-1']);
    const sql = `SELECT ${round('SUM(25)')} AS total, ${round('-25::numeric')} AS decimal_value,
      ${round('25::double precision')} AS float_value`;
    expect(await createPgDriver({ pool }).query(sql, [])).toEqual([{ total: 30, decimal_value: -30, float_value: 20 }]);
  });

  it('keeps float ties-to-even through a nested round', async () => {
    const { formulaFunction, formulaBinary } = postgresDatasetSqlDialect;
    // round(round(5 / 4, 2), 1): 1.25 is a float tie, so ClickHouse gives 1.2.
    const nested = formulaFunction('round', [formulaFunction('round', [formulaBinary('divide', '5', '4'), '2']), '1']);
    const exact = formulaFunction('round', [formulaFunction('round', ['1.25::numeric', '2']), '1']);
    expect(await createPgDriver({ pool }).query(`SELECT ${nested} AS float_value, ${exact} AS exact_value`, []))
      .toEqual([{ float_value: 1.2, exact_value: 1.3 }]);
  });

  it('rounds exact values at precisions beyond 15 places', async () => {
    const { formulaFunction } = postgresDatasetSqlDialect;
    const sql = `SELECT ${formulaFunction('round', ['1.1234567890123456789::numeric', '18'])}::text AS fine,
      ${formulaFunction('round', ['1234567890123456789012::numeric', '-18'])}::text AS coarse`;
    expect(await createPgDriver({ pool }).query(sql, [])).toEqual([{ fine: '1.123456789012345679', coarse: '1235000000000000000000' }]);
  });

  it('keeps float ties-to-even when a derived measure rounds another', async () => {
    const { formulaFunction, formulaBinary } = postgresDatasetSqlDialect;
    // The outer round reads the inner one through a column, as a derived
    // measure that references another derived measure does.
    const inner = formulaFunction('round', [formulaBinary('divide', '5', '4'), '2']);
    const sql = `SELECT ${formulaFunction('round', ['d.ratio', '1'])} AS float_value FROM (SELECT ${inner} AS ratio) AS d`;
    expect(await createPgDriver({ pool }).query(sql, [])).toEqual([{ float_value: 1.2 }]);
  });

  it('runs statements read-only and one at a time', async () => {
    const driver = createPgDriver({ pool });
    // Only a query reaches the cursor; a SELECT that writes meets the read-only transaction.
    await expect(driver.query('CREATE TABLE should_not_exist (a int)', [])).rejects.toThrow(/syntax error/);
    await pool.query('CREATE SEQUENCE IF NOT EXISTS hq_ro_probe');
    await expect(driver.query("SELECT nextval('hq_ro_probe')", [])).rejects.toThrow(/read-only/);
    await pool.query('DROP SEQUENCE hq_ro_probe');
    await expect(driver.query('SELECT 1; SELECT 2', [])).rejects.toThrow(/multiple commands|cannot insert multiple/);
    expect(await driver.query("SELECT current_setting('TimeZone') AS tz, $1::int AS n", [7])).toEqual([{ tz: 'UTC', n: 7 }]);
  });

  it('returns arrays, numerics, uuids and timestamps in the ClickHouse result shape', async () => {
    const driver = createPgDriver({ pool });
    const [row] = await driver.query<Record<string, unknown>>(
      `SELECT ARRAY[1, 2]::int[] AS ints, ARRAY['a b', 'c"d', NULL]::text[] AS texts, 12.50::numeric AS amount,
        '00000000-0000-0000-0000-000000000001'::uuid AS id, '2026-01-02 10:05:07.5+00'::timestamptz AS at,
        '{"k": [1]}'::jsonb AS doc, 9007199254740993::bigint AS big`,
      [],
    );
    expect(row).toEqual({
      ints: [1, 2], texts: ['a b', 'c"d', null], amount: 12.5,
      id: '00000000-0000-0000-0000-000000000001', at: '2026-01-02 10:05:07.5',
      doc: { k: [1] }, big: '9007199254740993',
    });
  });

  it('refuses a result beyond the row ceiling and anything but a query', async () => {
    const driver = createPgDriver({ pool, maxRows: 3 });
    expect(await driver.query('SELECT g FROM generate_series(1, 3) g ORDER BY g DESC', [])).toEqual([{ g: 3 }, { g: 2 }, { g: 1 }]);
    // One row past the ceiling passes: a full page over-fetches it to report hasMore.
    expect(await driver.query('SELECT g FROM generate_series(1, 4) g', [])).toHaveLength(4);
    await expect(driver.query('SELECT g FROM generate_series(1, 5) g', [])).rejects.toThrow(/exceeds 3 rows/);
    await expect(driver.query('DELETE FROM pg_class', [])).rejects.toThrow();
    expect(() => createPgDriver({ pool, maxRows: 0 })).toThrow(/maxRows/);
  });

  it('pins search_path when asked, with pg_catalog first and pg_temp last', async () => {
    await pool.query('DROP SCHEMA IF EXISTS "Search Path" CASCADE');
    await pool.query('CREATE SCHEMA "Search Path"');
    await pool.query(`CREATE TABLE "Search Path".t AS SELECT 'pinned' AS v`);
    try {
      const pinned = createPgDriver({ pool, searchPath: ['Search Path'] });
      expect(await pinned.query('SELECT v FROM t', [])).toEqual([{ v: 'pinned' }]);
      expect(await pinned.query("SELECT current_setting('search_path') AS p", []))
        .toEqual([{ p: 'pg_catalog, "Search Path", pg_temp' }]);
      // Unpinned, the session's own search_path applies and the table isn't found.
      await expect(createPgDriver({ pool }).query('SELECT v FROM t', [])).rejects.toThrow(/does not exist/);
      expect(() => createPgDriver({ pool, searchPath: ['pg_catalog'] })).toThrow(/placed automatically/);
    } finally {
      await pool.query('DROP SCHEMA "Search Path" CASCADE');
    }
  });

  async function drain<T>(stream: ReadableStream<T[]>): Promise<T[][]> {
    const batches: T[][] = [];
    for await (const batch of stream as unknown as AsyncIterable<T[]>) batches.push(batch);
    return batches;
  }

  const idleConnections = async () => Number((await pool.query(
    "SELECT count(*) AS n FROM pg_stat_activity WHERE state LIKE 'idle in transaction%' AND pid <> pg_backend_pid()",
  )).rows[0].n);

  it('streams in batches past the row ceiling, read-only, and returns its connection', async () => {
    const driver = createPgDriver({ pool, maxRows: 3, streamBatchRows: 4 });
    const batches = await drain(await driver.stream!<{ g: number }>('SELECT g FROM generate_series(1, $1::int) g ORDER BY g', [10]));
    expect(batches.map(batch => batch.length)).toEqual([4, 4, 2]);
    expect(batches.flat().map(row => row.g)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // An exact multiple of the batch size ends on an empty fetch.
    expect((await drain(await driver.stream!('SELECT g FROM generate_series(1, 8) g', []))).map(b => b.length)).toEqual([4, 4]);
    await pool.query('CREATE SEQUENCE IF NOT EXISTS hq_stream_probe');
    try {
      const writing = await driver.stream!("SELECT nextval('hq_stream_probe')", []);
      await expect(drain(writing)).rejects.toThrow(/read-only/);
    } finally {
      await pool.query('DROP SEQUENCE hq_stream_probe');
    }
    // A statement the server refuses rejects when the stream opens.
    await expect(driver.stream!('SELECT missing_column FROM pg_class', [])).rejects.toThrow(/missing_column/);
    expect(await idleConnections()).toBe(0);
    expect(() => createPgDriver({ pool, streamBatchRows: 0 })).toThrow(/streamBatchRows/);
  });

  it('ends the transaction when the reader stops early or the signal aborts', async () => {
    const driver = createPgDriver({ pool, streamBatchRows: 2 });
    const stream = await driver.stream!<{ g: number }>('SELECT g FROM generate_series(1, 100) g', []);
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual([{ g: 1 }, { g: 2 }]);
    await reader.cancel();
    expect(await idleConnections()).toBe(0);

    const controller = new AbortController();
    const slow = await driver.stream!('SELECT pg_sleep(5.0202), g FROM generate_series(1, 3) g', [], { abortSignal: controller.signal });
    const pending = drain(slow);
    setTimeout(() => controller.abort(new Error('stop streaming')), 100);
    await expect(pending).rejects.toThrow('stop streaming');
    const { rows } = await pool.query(
      "SELECT pid FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%pg_sleep(5.0202)%' AND pid <> pg_backend_pid()",
    );
    if (!pooled) expect(rows).toEqual([]);
    expect(await createPgDriver({ pool }).query('SELECT 1 AS one', [])).toEqual([{ one: 1 }]);
  });

  it('sends nothing when the signal aborts while the stream waits for a connection', async () => {
    // A statement sent after the abort would block on this lock indefinitely.
    await pool.query('CREATE TABLE IF NOT EXISTS hq_stream_locked (n int)');
    const locker = await pool.connect();
    const single = new pg.Pool({ connectionString: url, max: 1 });
    try {
      await locker.query('BEGIN; LOCK TABLE hq_stream_locked IN ACCESS EXCLUSIVE MODE');
      const held = await single.connect();
      const controller = new AbortController();
      const pending = createPgDriver({ pool: single, statementTimeoutMs: 0 })
        .stream!('SELECT n FROM hq_stream_locked', [], { abortSignal: controller.signal });
      controller.abort(new Error('stop waiting'));
      held.release();
      const outcome = await Promise.race([
        pending.then(() => 'opened', (error: Error) => error.message),
        new Promise(resolve => setTimeout(() => resolve('still waiting'), 2_000)),
      ]);
      expect(outcome).toBe('stop waiting');
    } finally {
      await locker.query('ROLLBACK');
      locker.release();
      await single.end();
      await pool.query('DROP TABLE IF EXISTS hq_stream_locked');
    }
  });

  it('fails a paused stream whose session is dropped, instead of throwing uncaught', async ({ onTestFinished }) => {
    const driver = createPgDriver({ pool, streamBatchRows: 2 });
    const stream = await driver.stream!<{ g: number }>("SELECT g, 'hq-dropped' AS marker FROM generate_series(1, 10) g", []);
    const reader = stream.getReader();
    expect((await reader.read()).value).toHaveLength(2);
    if (pooled) {
      // PgBouncer can report the deliberate disconnect a second time on the
      // pool after the driver has released the client. Keep other errors visible.
      const onPoolError = (error: Error & { code?: string }) => {
        if (error.code !== '08P01' || error.message !== 'server conn crashed?') throw error;
      };
      pool.on('error', onPoolError);
      onTestFinished(() => { pool.off('error', onPoolError); });
    }
    // What the server's idle-in-transaction timeout does to a stalled reader.
    await pool.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%_hq_stream%' AND state LIKE 'idle in transaction%' AND pid <> pg_backend_pid()");
    await new Promise(resolve => setTimeout(resolve, 200));
    await expect(reader.read()).rejects.toThrow();
    expect(await createPgDriver({ pool }).query('SELECT 1 AS one', [])).toEqual([{ one: 1 }]);
  });

  it('cancels a FETCH in flight when the reader stops, instead of queueing behind it', async () => {
    const driver = createPgDriver({ pool, streamBatchRows: 2 });
    const stream = await driver.stream!('SELECT pg_sleep(5.0303), g FROM generate_series(1, 3) g', []);
    const reader = stream.getReader();
    const pending = reader.read();
    await new Promise(resolve => setTimeout(resolve, 100));
    const started = Date.now();
    await reader.cancel();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect((await pending).done).toBe(true);
    const { rows } = await pool.query(
      "SELECT pid FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%FETCH%' AND pid <> pg_backend_pid()",
    );
    // Behind a transaction-mode pooler the cancel can't name the server backend.
    if (!pooled) expect(rows).toEqual([]);
    if (!pooled) expect(await idleConnections()).toBe(0);
  });

  it('commits a fully read stream, as query() does, so a writable read keeps its writes', async () => {
    await pool.query('CREATE TABLE IF NOT EXISTS hq_stream_writes (n int)');
    await pool.query('TRUNCATE hq_stream_writes');
    await pool.query('CREATE OR REPLACE FUNCTION hq_stream_write(n int) RETURNS int LANGUAGE sql AS $$ INSERT INTO hq_stream_writes VALUES (n) RETURNING n $$');
    try {
      const driver = createPgDriver({ pool, readOnly: false, streamBatchRows: 2 });
      const batches = await drain(await driver.stream!<{ n: number }>('SELECT hq_stream_write(g) AS n FROM generate_series(1, 3) g', []));
      expect(batches.flat()).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
      expect(Number((await pool.query('SELECT count(*) AS n FROM hq_stream_writes')).rows[0].n)).toBe(3);
      expect(await idleConnections()).toBe(0);
    } finally {
      await pool.query('DROP FUNCTION IF EXISTS hq_stream_write(int)');
      await pool.query('DROP TABLE IF EXISTS hq_stream_writes');
    }
  });

  it('refuses a query whose planner cost exceeds maxPlanCost, before running it', async () => {
    const capped = createPgDriver({ pool, maxPlanCost: 1_000 });
    expect(await capped.query('SELECT 1 AS one', [])).toEqual([{ one: 1 }]);
    await expect(capped.query('SELECT count(*) FROM generate_series(1, 10000000) a, generate_series(1, 1000) b', []))
      .rejects.toThrow(/exceeds the ceiling of 1000/);
    await expect(capped.stream!('SELECT a FROM generate_series(1, 10000000) a CROSS JOIN generate_series(1, 1000) b', []))
      .rejects.toThrow(/exceeds the ceiling/);
    expect(await idleConnections()).toBe(0);
    expect(() => createPgDriver({ pool, maxPlanCost: 0 })).toThrow(/maxPlanCost/);
  });

  it('returns ISO dates whatever the session DateStyle', async () => {
    const single = new pg.Pool({ connectionString: url, max: 1 });
    try {
      // A session default the driver must override inside its transaction.
      // A transaction pooler may run the next statement on another server
      // connection, so the default itself is checked only on a direct one.
      await single.query("SET DateStyle = 'SQL, DMY'");
      if (!process.env.POSTGRES_POOLER) {
        expect(await single.query("SELECT DATE '2025-12-28'::text AS d").then(r => r.rows[0].d)).toBe('28/12/2025');
      }
      expect(await createPgDriver({ pool: single }).query(
        "SELECT DATE '2025-12-28' AS d, TIMESTAMP '2025-12-28 13:45:00' AS ts", [],
      )).toEqual([{ d: '2025-12-28', ts: '2025-12-28 13:45:00' }]);
    } finally {
      await single.end();
    }
  });

  it('enforces the statement timeout and cancels on abort', async () => {
    await expect(createPgDriver({ pool, statementTimeoutMs: 50 }).query('SELECT pg_sleep(2)', [])).rejects.toThrow(/statement timeout/);
    const controller = new AbortController();
    const started = Date.now();
    const pending = createPgDriver({ pool }).query('SELECT pg_sleep(5.0101)', [], { abortSignal: controller.signal });
    setTimeout(() => controller.abort(new Error('stop')), 100);
    await expect(pending).rejects.toThrow('stop');
    expect(Date.now() - started).toBeLessThan(2_000);
    // Cancelled on the server, not just abandoned by the client.
    const { rows } = await pool.query(
      "SELECT pid FROM pg_stat_activity WHERE state = 'active' AND query LIKE 'SELECT pg_sleep(5.0101)%' AND pid <> pg_backend_pid()",
    );
    if (!pooled) expect(rows).toEqual([]);
    // The pool is still usable afterwards.
    expect(await createPgDriver({ pool }).query('SELECT 1 AS one', [])).toEqual([{ one: 1 }]);
  });
});

interface PeriodCase { grain: TimeGrain; timezone: string; instant: string; period: string }
const periodCases = (JSON.parse(readFileSync(
  fileURLToPath(new URL('../../../../../specs/datasets/period-format-v1.json', import.meta.url)), 'utf8',
)) as { cases: PeriodCase[] }).cases;

describe.skipIf(!url)('period format (RFC 0015 fixture)', () => {
  let pool: pg.Pool;
  const Events = dataset('events', {
    source: 'period_cases.events',
    timeKey: 'at',
    dimensions: { at: dimension.timestamp() },
    measures: { n: measure.count('at') },
  });

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 2 });
    await pool.query('DROP SCHEMA IF EXISTS period_cases CASCADE');
    await pool.query('CREATE SCHEMA period_cases');
    await pool.query('CREATE TABLE period_cases.events (at timestamptz)');
  });
  afterAll(async () => {
    await pool?.query('DROP SCHEMA IF EXISTS period_cases CASCADE');
    await pool?.end();
  });

  it.each(periodCases.map(c => [`${c.grain} ${c.timezone} ${c.instant}`, c] as const))('%s', async (_name, c) => {
    await pool.query('TRUNCATE period_cases.events');
    await pool.query('INSERT INTO period_cases.events VALUES ($1)', [c.instant]);
    const client = createDatasetClient({ queryBuilder: createPostgresQueryBuilder({ pool }) });
    const result = await client.execute(Events, { by: c.grain, measures: ['n'], timezone: c.timezone } as never);
    expect((result.data as Record<string, unknown>[])[0]?.period).toBe(c.period);
  });
});
