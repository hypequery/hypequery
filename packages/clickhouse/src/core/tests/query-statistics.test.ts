import { describe, expect, it, vi } from 'vitest';
import { ClickHouseAdapter } from '../adapters/clickhouse-adapter.js';
import { createQueryBuilder } from '../query-builder.js';
import { compiled } from '../compiled/template.js';
import type { QueryStatistics } from '../adapters/database-adapter.js';

const SUMMARY = JSON.stringify({ read_rows: '1000', read_bytes: '8000', result_rows: '1', elapsed_ns: '2500000' });

function clientWith(headers: Record<string, string>) {
  const query = vi.fn(async () => ({ json: async () => [{ id: 1 }], response_headers: headers, query_id: 'q-1' }));
  return { query, client: { query } as any };
}

describe('query statistics', () => {
  it('reports the summary after the rows, on every path that returns rows', async () => {
    const { query, client } = clientWith({ 'x-clickhouse-summary': SUMMARY });
    const db = createQueryBuilder<any>({ client });
    const seen: QueryStatistics[] = [];
    const onStatistics = (statistics: QueryStatistics) => { seen.push(statistics); };

    expect(await db.table('t').select(['id']).execute({ onStatistics })).toEqual([{ id: 1 }]);
    await db.query(compiled`SELECT 1`, { onStatistics });
    await db.datasetStatements.query('SELECT 1', [], { onStatistics });

    expect(seen).toEqual(Array(3).fill({ readRows: 1000, readBytes: 8000, elapsedMs: 2.5, queryId: 'q-1' }));
    for (const [request] of query.mock.calls as any[]) expect(request.clickhouse_settings.wait_end_of_query).toBe(1);
  });

  it('changes nothing about the request when nobody asks', async () => {
    const { query, client } = clientWith({ 'x-clickhouse-summary': SUMMARY });
    await createQueryBuilder<any>({ client }).table('t').select(['id']).execute();
    expect((query.mock.calls as any[])[0][0].clickhouse_settings).not.toHaveProperty('wait_end_of_query');
  });

  it.each([
    ['no header', {}],
    ['an unreadable header', { 'x-clickhouse-summary': 'not json' }],
    ['a header without counters', { 'x-clickhouse-summary': '{}' }],
  ])('stays silent with %s', async (_, headers) => {
    const onStatistics = vi.fn();
    const adapter = new ClickHouseAdapter(clientWith(headers as Record<string, string>));
    expect(await adapter.query('SELECT 1', [], { onStatistics })).toEqual([{ id: 1 }]);
    expect(onStatistics).not.toHaveBeenCalled();
  });

  it('returns the rows when the callback throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const adapter = new ClickHouseAdapter(clientWith({ 'x-clickhouse-summary': SUMMARY }));
    const rows = await adapter.query('SELECT 1', [], { onStatistics: () => { throw new Error('boom'); } });
    expect(rows).toEqual([{ id: 1 }]);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it('logs a rejected async callback instead of leaving it unhandled', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const adapter = new ClickHouseAdapter(clientWith({ 'x-clickhouse-summary': SUMMARY }));
    await adapter.query('SELECT 1', [], { onStatistics: async () => { throw new Error('boom'); } });
    await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
    error.mockRestore();
  });

  it('calls onCached for a hit and for a call that joins a running query', async () => {
    const { client } = clientWith({ 'x-clickhouse-summary': SUMMARY });
    const db = createQueryBuilder<any>({ client, cache: { mode: 'cache-first', ttlMs: 60_000 } });
    const calls: string[] = [];
    const run = (name: string) => db.table('t').select(['id']).execute({
      onStatistics: () => { calls.push(`${name} ran`); },
      onCached: () => { calls.push(`${name} cached`); },
    });
    await Promise.all([run('first'), run('joined')]);
    await run('hit');
    expect(calls.sort()).toEqual(['first ran', 'hit cached', 'joined cached']);
  });

  it('calls onCached before a stale result reports the refresh it started', async () => {
    const { client } = clientWith({ 'x-clickhouse-summary': SUMMARY });
    const db = createQueryBuilder<any>({ client, cache: { mode: 'stale-while-revalidate', ttlMs: 0, staleTtlMs: 60_000 } });
    await db.table('t').select(['id']).execute();
    const calls: string[] = [];
    await db.table('t').select(['id']).execute({ onStatistics: () => { calls.push('refreshed'); }, onCached: () => { calls.push('cached'); } });
    await vi.waitFor(() => expect(calls).toEqual(['cached', 'refreshed']));
  });

  it('is not called for rows from the cache', async () => {
    const { client } = clientWith({ 'x-clickhouse-summary': SUMMARY });
    const db = createQueryBuilder<any>({ client, cache: { mode: 'cache-first', ttlMs: 60_000 } });
    const onStatistics = vi.fn();
    await db.table('t').select(['id']).execute({ onStatistics });
    await db.table('t').select(['id']).execute({ onStatistics });
    expect(onStatistics).toHaveBeenCalledOnce();
  });
});
