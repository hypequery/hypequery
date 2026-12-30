import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '../adapters/database-adapter.js';
import { compiled, param } from '../compiled/template.js';
import { createQueryBuilder } from '../query-builder.js';
import { logger } from '../utils/logger.js';
import type { QueryEvent } from '../utils/query-events.js';

type Schema = { users: { id: 'UInt32'; name: 'String' } };

const SECRET = 'secret-value';

function setup(overrides: Partial<DatabaseAdapter> = {}) {
  const events: QueryEvent[] = [];
  const adapter: DatabaseAdapter = {
    name: 'test',
    query: async <T>() => [{ id: 1 }, { id: 2 }] as T[],
    stream: async <T>() => new ReadableStream<T[]>(),
    streamArrow: async () => new ReadableStream<Uint8Array>(),
    insert: async () => ({ queryId: 'server-id', executed: true }),
    ...overrides,
  };
  const db = createQueryBuilder<Schema>({
    adapter,
    cache: { mode: 'cache-first', ttlMs: 60_000 },
    onQuery: event => { events.push(event); },
  });
  const finished = () => events.map(({ status, sql, rowCount, queryId }) => ({ status, sql, rowCount, queryId }));
  return { db, events, finished };
}

const statement = () => compiled`SELECT id FROM users WHERE name = ${param('String', SECRET)}`;

describe('onQuery', () => {
  beforeEach(() => logger.configure({ enabled: false }));
  afterEach(() => {
    logger.configure({ enabled: true });
    vi.restoreAllMocks();
  });

  it('reports a builder query, then the cache hit that repeats it', async () => {
    const { db, events } = setup();
    const query = db.table('users').select(['id']).where('name', 'eq', SECRET);
    await query.execute({ queryId: 'q1' });
    await query.execute({ queryId: 'q2' });

    expect(events.map(event => [event.status, event.queryId, event.rowCount, event.cache?.status])).toEqual([
      ['started', 'q1', undefined, 'miss'],
      ['completed', 'q1', 2, 'miss'],
      ['completed', 'q2', 2, 'hit'],
    ]);
    expect(events[1]).toMatchObject({
      sql: 'SELECT id FROM users WHERE name = ?',
      durationMs: expect.any(Number),
      endTime: expect.any(Number),
      cache: { mode: 'cache-first', key: expect.any(String) },
    });
  });

  it.each([
    ['query', 2],
    ['stream', undefined],
    ['streamArrow', undefined],
    ['command', undefined],
  ] as const)('reports compiled statements run with %s()', async (method, rowCount) => {
    const { db, finished } = setup();
    const { sql } = statement();
    await db[method](statement(), { queryId: 'q' });
    expect(finished()).toEqual([
      { status: 'started', sql, rowCount: undefined, queryId: 'q' },
      { status: 'completed', sql, rowCount, queryId: 'q' },
    ]);
  });

  it('reports the statements datasets runs', async () => {
    const { db, finished } = setup();
    await db.datasetStatements.query('SELECT ?', [SECRET]);
    expect(finished()).toEqual([
      { status: 'started', sql: 'SELECT ?', rowCount: undefined, queryId: undefined },
      { status: 'completed', sql: 'SELECT ?', rowCount: 2, queryId: undefined },
    ]);
  });

  it('reports an insert, including one built in steps', async () => {
    const { db, finished } = setup();
    await db.insert('users').columns(['id', 'name']).values([{ id: 1, name: SECRET }]).execute();
    const sql = 'INSERT INTO users (id, name) FORMAT JSONEachRow /* 1 rows */';
    expect(finished()).toEqual([
      { status: 'started', sql, rowCount: undefined, queryId: undefined },
      { status: 'completed', sql, rowCount: 1, queryId: 'server-id' },
    ]);
  });

  it('never carries bound values', async () => {
    const { db, events } = setup();
    await db.table('users').select(['id']).where('name', 'eq', SECRET).execute();
    await db.query(statement());
    await db.rawQuery('SELECT ?', [SECRET]);
    await db.insert('users').values([{ id: 1, name: SECRET }]).execute();
    expect(events).toHaveLength(8);
    expect(JSON.stringify(events)).not.toContain(SECRET);
  });

  it('reports a failure and rethrows it', async () => {
    const failure = new Error('boom');
    const { db, events } = setup({ query: async () => { throw failure; } });
    await expect(db.table('users').select(['id']).execute()).rejects.toBe(failure);
    await expect(db.rawQuery('SELECT 1')).rejects.toBe(failure);
    expect(events.map(event => event.status)).toEqual(['started', 'error', 'started', 'error']);
    expect(events[1]!.error).toBe(failure);
    expect(events[3]!.error).toBe(failure);
  });

  it('keeps the query running when the handler throws or rejects', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const adapter: DatabaseAdapter = { name: 'test', query: async <T>() => [{ id: 1 }] as T[] };
    const throwing = createQueryBuilder<Schema>({ adapter, onQuery: () => { throw new Error('handler'); } });
    const rejecting = createQueryBuilder<Schema>({ adapter, onQuery: async () => { throw new Error('handler'); } });
    await expect(throwing.table('users').select(['id']).execute()).resolves.toHaveLength(1);
    await expect(rejecting.query(statement())).resolves.toHaveLength(1);
    await new Promise(resolve => setImmediate(resolve));
    expect(report).toHaveBeenCalledTimes(4);
  });

  it('still refuses SQL text passed as a compiled statement', async () => {
    const { db, events } = setup();
    await expect(db.query('SELECT 1' as never)).rejects.toThrow(/compiled statement/);
    expect(events).toEqual([]);
  });

  it('belongs to one builder', async () => {
    const { events } = setup();
    const other = createQueryBuilder<Schema>({ adapter: { name: 'other', query: async <T>() => [] as T[] } });
    await other.table('users').select(['id']).execute();
    expect(events).toEqual([]);
  });
});
