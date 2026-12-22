import { expect, it, vi } from 'vitest';
import { createPgDriver } from './pg-driver.js';

it('discards the busy connection exactly once without a second checkout on abort', async () => {
  const controller = new AbortController();
  const release = vi.fn();
  const query = vi.fn(async (statement: unknown) => {
    if (typeof statement !== 'string') {
      controller.abort(new Error('stop'));
      throw new Error('connection closed');
    }
    return { rows: [] };
  });
  const connect = vi.fn(async () => ({ query, release, processID: 1 }));
  const driver = createPgDriver({ pool: { connect }, statementTimeoutMs: 0 });
  await expect(driver.query('SELECT 1', [], { abortSignal: controller.signal })).rejects.toThrow('stop');
  expect(connect).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledExactlyOnceWith(true);
  expect(query).toHaveBeenCalledTimes(2);
});

it('cancels on the server over a connection outside the pool, then discards the busy one', async () => {
  const controller = new AbortController();
  const events: string[] = [];
  let failQuery: (error: Error) => void = () => {};
  const query = vi.fn((statement: unknown) => {
    if (typeof statement === 'string') return Promise.resolve({ rows: [] });
    controller.abort(new Error('stop'));
    return new Promise<never>((_, reject) => { failQuery = reject; });
  });
  const release = vi.fn(() => { events.push('release'); });
  const connect = vi.fn(async () => ({ query, release, processID: 42 }));
  class Client {
    constructor(readonly config: object) { events.push(`client ${JSON.stringify(config)}`); }
    async connect() { events.push('connect'); }
    async query(text: string, values?: unknown[]) {
      events.push(`${text} ${JSON.stringify(values)}`);
      failQuery(new Error('canceling statement due to user request'));
    }
    async end() { events.push('end'); }
  }
  const driver = createPgDriver({ pool: { connect, Client, options: { host: 'db' } }, statementTimeoutMs: 0 });
  await expect(driver.query('SELECT 1', [], { abortSignal: controller.signal })).rejects.toThrow('stop');
  expect(connect).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledExactlyOnceWith(true);
  expect(events).toEqual(['client {"host":"db"}', 'connect', 'SELECT pg_cancel_backend($1) [42]', 'end', 'release']);
});

it('keeps the stream client error listener attached until the connection is released', async () => {
  const { EventEmitter } = await import('node:events');
  const client = Object.assign(new EventEmitter(), {
    processID: 7,
    listenersAtCommit: -1,
    release: vi.fn(() => { client.listenersAtRelease = client.listenerCount('error'); }),
    listenersAtRelease: -1,
    query: vi.fn(async (statement: unknown) => {
      if (statement === 'COMMIT') {
        // A dropped session during COMMIT emits `error`; it must have a listener.
        client.listenersAtCommit = client.listenerCount('error');
        client.emit('error', new Error('Connection terminated unexpectedly'));
      }
      return { rows: [] };
    }),
  });
  const driver = createPgDriver({ pool: { connect: async () => client }, statementTimeoutMs: 0 });
  const reader = (await driver.stream!('SELECT 1', [])).getReader();
  expect((await reader.read()).done).toBe(true);
  expect(client.listenersAtCommit).toBe(1);
  expect(client.listenersAtRelease).toBe(1);
  expect(client.listenerCount('error')).toBe(0);
  expect(client.release).toHaveBeenCalledExactlyOnceWith();
});
