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
