import { describe, expect, it, vi } from 'vitest';
import { createQueryBuilder } from '../../../../clickhouse/src/index.js';
import { TEST_CONNECTION_CONFIG } from '../../../../../tests/clickhouse/harness.mjs';

/**
 * Guards the CI leg that reruns this suite with server-side binding: if the
 * HYPEQUERY_TEST_PARAMETER_BINDING switch ever stops reaching the builders the
 * tests create, this fails instead of the leg silently repeating client mode.
 */
describe('integration parameter binding mode', () => {
  it('binds values the way HYPEQUERY_TEST_PARAMETER_BINDING asks', async () => {
    const db = createQueryBuilder({
      url: TEST_CONNECTION_CONFIG.host,
      username: TEST_CONNECTION_CONFIG.user,
      password: TEST_CONNECTION_CONFIG.password,
      database: TEST_CONNECTION_CONFIG.database,
    });
    const client = (db.adapter as unknown as { client: { query: (request: unknown) => Promise<unknown> } }).client;
    const spy = vi.spyOn(client, 'query');

    const rows = await db.datasetStatements.query<{ v: string }>('SELECT ? AS v', ["it's"]);

    expect(rows).toEqual([{ v: "it's" }]);
    const request = spy.mock.calls[0]![0] as { query: string; query_params?: Record<string, unknown> };
    if (process.env.HYPEQUERY_TEST_PARAMETER_BINDING === 'server') {
      expect(request).toMatchObject({ query: 'SELECT {hq_p0:String} AS v', query_params: { hq_p0: "it's" } });
    } else {
      expect(request.query).toBe("SELECT 'it''s' AS v");
      expect(request.query_params).toBeUndefined();
    }
    await db.close();
  });
});
