import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryBuilder } from '../query-builder.js';
import { MISSING_FINAL_WARNING_CODE } from '../utils/missing-final.js';
import type { ClickHouseSettings } from '../../types/clickhouse-settings.js';

interface Schema {
  orders: { id: 'UInt64'; amount: 'Float64' };
  events: { id: 'UInt64' };
}

const tables = {
  orders: { engine: 'ReplacingMergeTree' },
  events: { engine: 'MergeTree' },
} as const;

const adapter = {
  name: 'test',
  query: async () => [],
  stream: async () => new ReadableStream(),
};

describe('missing FINAL warning', () => {
  let emitWarning: ReturnType<typeof vi.spyOn>;
  const db = (settings?: ClickHouseSettings) =>
    createQueryBuilder<Schema>({ adapter, tables, clickhouse_settings: settings });

  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'development');
    emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('names the table and the fix, once per table', async () => {
    const { table } = db();
    await table('orders').sum('amount', 'revenue').execute();
    await table('orders').select(['id']).execute();

    expect(emitWarning).toHaveBeenCalledTimes(1);
    expect(emitWarning).toHaveBeenCalledWith(
      expect.stringMatching(/"orders" is a ReplacingMergeTree.*\.final\(\).*\.allowDuplicates\(\)/),
      { type: 'HypequeryWarning', code: MISSING_FINAL_WARNING_CODE },
    );
  });

  it('warns for streams and for a table inside db.from()', async () => {
    await db().table('orders').stream();
    const nested = db();
    await nested.from(nested.table('orders').select(['id'])).select(['id']).execute();
    expect(emitWarning).toHaveBeenCalledTimes(2);
  });

  it('stays quiet when the query already deals with duplicates', async () => {
    const { table } = db();
    await table('orders').final().execute();
    await table('orders').allowDuplicates().sum('amount', 'revenue').execute();
    await table('orders').select(['id']).limitBy(1, ['id']).execute();
    await table('orders').settings({ final: 1 }).execute();
    await db({ final: 1 }).table('orders').execute();
    expect(emitWarning).not.toHaveBeenCalled();
  });

  it('lets a query turn off a connection-wide FINAL', async () => {
    await db({ final: 1 }).table('orders').settings({ final: 0 }).execute();
    expect(emitWarning).toHaveBeenCalledTimes(1);
  });

  it('stays quiet for other engines, CTEs named like the table, and unexecuted queries', async () => {
    const builder = db();
    await builder.table('events').execute();
    await builder.withCTE('orders', builder.table('events').select(['id'])).table('orders').execute();
    builder.table('orders').toSQL();
    expect(emitWarning).not.toHaveBeenCalled();
  });

  it('is off in production and without table metadata', async () => {
    await createQueryBuilder<Schema>({ adapter }).table('orders').execute();
    vi.stubEnv('NODE_ENV', 'production');
    await db().table('orders').execute();
    expect(emitWarning).not.toHaveBeenCalled();
  });

  it('allowDuplicates() leaves the SQL unchanged', () => {
    const query = db().table('orders').select(['id']);
    expect(query.allowDuplicates().toSQL()).toBe(query.toSQL());
  });

  it("doesn't pass the table metadata to the ClickHouse client", async () => {
    const client = { query: vi.fn().mockResolvedValue({ json: async () => [] }) };
    await createQueryBuilder<Schema>({ client: client as never, tables }).table('events').execute();
    expect(JSON.stringify(client.query.mock.calls)).not.toContain('MergeTree');
  });
});
