import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryBuilder, FULL_SCAN_WARNING_CODE, rawAs } from '../../index.js';

interface Schema {
  events: { id: 'UInt64'; tenant_id: 'String'; created_at: 'DateTime'; status: 'String'; amount: 'Float64' };
  accounts: { id: 'UInt64'; plan: 'String' };
  logs: { status: 'String' };
}

const tables = {
  events: { engine: 'MergeTree', sortingKey: 'tenant_id, toDate(created_at)', indexColumns: ['tenant_id', 'created_at'] },
  accounts: { engine: 'MergeTree', sortingKey: 'id', indexColumns: ['id'] },
  logs: { engine: 'MergeTree' },
} as const;
const adapter = { name: 'test', query: async () => [], stream: async () => new ReadableStream() };

describe('full scan warning', () => {
  let emitWarning: ReturnType<typeof vi.spyOn>;
  const db = (allowFullScan?: boolean | string[]) => createQueryBuilder<Schema>({ adapter, tables, allowFullScan });
  type DB = ReturnType<typeof db>;

  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'development');
    emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('names the table, the filters and the sorting key, once per set of filters', async () => {
    const { table } = db();
    for (const value of ['failed', 'ok']) await table('events').where('status', 'eq', value).execute();
    expect(emitWarning).toHaveBeenCalledTimes(1);
    expect(emitWarning).toHaveBeenCalledWith(
      expect.stringMatching(/"events" only by status\. The table is sorted by \(tenant_id, toDate\(created_at\)\).*allowFullScan/),
      { type: 'HypequeryWarning', code: FULL_SCAN_WARNING_CODE },
    );
    await table('events').where('amount', 'gt', 1).execute();
    expect(emitWarning).toHaveBeenCalledTimes(2);
  });

  const noisy: Record<string, (db: DB) => { execute(): Promise<unknown> }> = {
    prewhere: db => db.table('events').prewhere('status', 'eq', 'x'),
    'or of two unindexed columns': db => db.table('events').where('status', 'eq', 'x').orWhere('amount', 'gt', 1),
    'a nested group': db => db.table('events').whereGroup(g => g.where('status', 'eq', 'x')),
    'a raw condition': db => db.table('events').where(e => e.raw("status = 'tenant_id'")),
    'an inner query': db => db.from(db.table('events').where('status', 'eq', 'x')).select(['id']),
    'a qualified filter beside a join': db =>
      db.table('events').innerJoin('accounts', 'id', 'accounts.id').where('events.status' as never, 'eq', 'x' as never),
  };
  it.each(Object.entries(noisy))('warns for %s', async (_name, query) => {
    await query(db()).execute();
    expect(emitWarning).toHaveBeenCalledTimes(1);
  });

  const quiet: Record<string, (db: DB) => { execute(): Promise<unknown> }> = {
    'no filter': db => db.table('events').sum('amount', 'total'),
    'a constant filter': db => db.table('events').where(e => e.raw('1 = 1')),
    'a key column': db => db.table('events').where('tenant_id', 'eq', 'a').where('status', 'eq', 'x'),
    'a later key column': db => db.table('events').where('created_at', 'gt', new Date()),
    'a key column in a raw condition': db => db.table('events').where(e => e.raw("toDate(`created_at`) = '2026-01-01'")),
    'an alias that may read a key column': db =>
      db.table('events').select([rawAs('toDate(created_at)', 'day')]).where('day' as never, 'eq', '2026-01-01' as never),
    'a joined column': db =>
      db.table('events').innerJoin('accounts', 'id', 'accounts.id').where('accounts.plan' as never, 'eq', 'x' as never),
    'an outer filter that can be pushed down': db =>
      db.from(db.table('events').where('status', 'eq', 'x').select(['tenant_id'])).where('tenant_id', 'eq', 'a').select(['tenant_id']),
    'a table without a recorded key': db => db.table('logs').where('status', 'eq', 'x'),
    'allowFullScan() before final()': db => db.table('events').allowFullScan().final().where('status', 'eq', 'x'),
    'allowFullScan()': db => db.table('events').allowFullScan().where('status', 'eq', 'x'),
  };
  it.each(Object.entries(quiet))('stays quiet for %s', async (_name, query) => {
    await query(db()).execute();
    expect(emitWarning).not.toHaveBeenCalled();
  });

  it('names only columns, so no filter value reaches a log', async () => {
    const { table } = db();
    for (const email of ['alice@example.com', 'bob@example.com']) {
      await table('events').where(e => e.raw(`lower(status) = '${email}'`)).execute();
    }
    expect(emitWarning).toHaveBeenCalledTimes(1);
    expect(emitWarning.mock.calls[0]![0]).toContain('"events" only by status.');
    expect(emitWarning.mock.calls[0]![0]).not.toContain('example.com');
  });

  it.each(['events', 'like'])('recognises a key column named %s', async key => {
    const named = createQueryBuilder<any>({
      adapter,
      tables: { events: { engine: 'MergeTree', sortingKey: `\`${key}\``, indexColumns: [key] } },
    });
    await named.table('events').where(`"${key}"`, 'eq', 42).where('status', 'eq', 'failed').execute();
    expect(emitWarning).not.toHaveBeenCalled();
  });

  it('stays quiet for allowed tables and in production', async () => {
    await db(['events']).table('events').where('status', 'eq', 'x').execute();
    await db(true).table('events').where('status', 'eq', 'x').execute();
    vi.stubEnv('NODE_ENV', 'production');
    await db().table('events').where('status', 'eq', 'x').execute();
    expect(emitWarning).not.toHaveBeenCalled();
  });
});
