import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { compiled, createQueryBuilder, FULL_SCAN_WARNING_CODE, rawAs } from '../../../index.js';
import { initializeTestConnection } from './setup.js';
import { SETUP_TIMEOUT, SKIP_INTEGRATION_TESTS } from './test-config.js';

const TABLE = 'full_scan_events';
type Schema = { [TABLE]: Record<'id' | 'tenant_id' | 'amount' | 'code', 'UInt64'> & Record<'region' | 'status', 'String'> & { created_at: 'DateTime' } };
const tables = {
  [TABLE]: {
    engine: 'MergeTree',
    sortingKey: 'tenant_id, toDate(created_at)',
    indexColumns: ['tenant_id', 'created_at', 'region', 'code'],
  },
};

type PlanNode = { Indexes?: { 'Initial Granules'?: number; 'Selected Granules'?: number }[]; Plans?: PlanNode[] };

/** True when an index let ClickHouse leave out part of the table. */
function skipsData(node: PlanNode): boolean {
  return (node.Indexes ?? []).some(index => (index['Selected Granules'] ?? 0) < (index['Initial Granules'] ?? 0))
    || (node.Plans ?? []).some(skipsData);
}

(SKIP_INTEGRATION_TESTS ? describe.skip : describe)('full scan warning against EXPLAIN indexes = 1', () => {
  let connection: Awaited<ReturnType<typeof initializeTestConnection>>;

  beforeAll(async () => {
    connection = await initializeTestConnection();
    await connection.command(compiled`DROP TABLE IF EXISTS full_scan_events`);
    await connection.command(compiled`
      CREATE TABLE full_scan_events (
        id UInt64, tenant_id UInt64, amount UInt64, code UInt64, region String, status String, created_at DateTime,
        INDEX by_code code TYPE minmax GRANULARITY 1
      ) ENGINE = MergeTree PARTITION BY region ORDER BY (tenant_id, toDate(created_at)) SETTINGS index_granularity = 100`);
    await connection.command(compiled`
      INSERT INTO full_scan_events
      SELECT number, number % 10, number % 7, number % 10, ['eu', 'us'][number % 2 + 1],
        ['ok', 'failed'][number % 3 = 0 ? 2 : 1], toDateTime('2026-01-01 00:00:00') + number * 60
      FROM numbers(20000)`);
  }, SETUP_TIMEOUT);

  afterAll(async () => {
    await connection?.command(compiled`DROP TABLE IF EXISTS full_scan_events`);
  });

  type Query = ReturnType<ReturnType<typeof createQueryBuilder<Schema>>['table']>;
  const cases: [name: string, warns: boolean, build: (query: Query) => Query][] = [
    ['unindexed column', true, q => q.where('status', 'eq', 'failed')],
    ['two unindexed columns', true, q => q.where('status', 'eq', 'failed').orWhere('amount', 'gt', 3)],
    ['function of an unindexed column', true, q => q.where(e => e.raw("lower(status) = 'failed'"))],
    ['first key column', false, q => q.where('tenant_id', 'eq', 3)],
    ['second key column', false, q => q.where('created_at', 'gte', new Date('2026-01-13T00:00:00Z'))],
    ['partition key', false, q => q.where('region', 'eq', 'eu')],
    ['skipping index', false, q => q.where('code', 'eq', 3)],
    ['key column beside an unindexed one', false, q => q.where('status', 'eq', 'ok').where('tenant_id', 'eq', 3)],
    ['alias of a key expression', false, q =>
      q.select([rawAs('tenant_id + 0', 'tenant')] as never).where('tenant' as never, 'eq', 3 as never) as Query],
  ];

  it.each(cases)('%s', async (_name, warns, build) => {
    vi.stubEnv('NODE_ENV', 'development');
    const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    try {
      const db = createQueryBuilder<Schema>({ adapter: connection.adapter, tables });
      const query = build(db.table(TABLE));
      await query.execute();
      const warned = emitWarning.mock.calls.some(([, options]) => (options as { code?: string })?.code === FULL_SCAN_WARNING_CODE);

      const statement = query.compile();
      const [plan] = await connection.query<{ explain: string }>({ ...statement, sql: `EXPLAIN json = 1, indexes = 1 ${statement.sql}` });
      const skipped = (JSON.parse(plan!.explain) as { Plan: PlanNode }[]).some(({ Plan }) => skipsData(Plan));

      expect(warned).toBe(warns);
      if (warned) expect(skipped).toBe(false);
      else expect(skipped).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      emitWarning.mockRestore();
    }
  });
});
