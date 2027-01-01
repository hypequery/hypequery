import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQueryBuilder } from '../../../../clickhouse/src/index.js';
import { createDatasetClient, dataset, dimension, measure } from '../../index.js';
import { TEST_CONNECTION_CONFIG as config, runSql } from '../../../../../tests/clickhouse/harness.mjs';

const table = 'hq_query_cost';
const db = createQueryBuilder({ url: config.host, username: config.user, password: config.password, database: config.database });
const client = createDatasetClient({ queryBuilder: db, queryCost: true, cache: { ttlMs: 60_000 } });
const Events = dataset('events', {
  source: table, tenantKey: 'tenant_id',
  dimensions: { country: dimension.string() }, measures: { total: measure.count('id') },
});

describe('query cost', () => {
  beforeAll(async () => {
    await runSql(`CREATE TABLE ${table} (tenant_id String, id UInt64, country String) ENGINE = MergeTree ORDER BY (tenant_id, id) SETTINGS index_granularity = 1000`);
    // One tenant is ten times the size of the other.
    await runSql(`INSERT INTO ${table} SELECT if(number < 100000, 'large', 'small'), number, 'ES' FROM numbers(110000)`);
  });
  afterAll(async () => { await runSql(`DROP TABLE IF EXISTS ${table}`); await db.close(); });

  it('tells an expensive tenant from a cheap one, and a cached result from a query', async () => {
    const run = (tenant: string) => client.execute(Events, { dimensions: ['country'], measures: ['total'] }, { runtime: { tenant } });
    const large = (await run('large')).meta!.cost!;
    const small = (await run('small')).meta!.cost!;
    expect(large).toMatchObject({ dataset: 'events', tenant: 'large', cached: false, statements: 1 });
    expect(large.readRows).toBeGreaterThanOrEqual(100_000);
    expect(small.readRows).toBeLessThan(20_000);
    expect(large.readBytes).toBeGreaterThan(small.readBytes!);
    expect((await run('large')).meta!.cost).toEqual({ dataset: 'events', tenant: 'large', cached: true });
  });
});
