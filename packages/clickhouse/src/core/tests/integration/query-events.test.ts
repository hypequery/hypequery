import { createQueryBuilder } from '../../../index.js';
import type { QueryEvent } from '../../utils/query-events.js';
import { initializeTestConnection, setupTestDatabase, TEST_CONNECTION_CONFIG } from './setup.js';
import { SKIP_INTEGRATION_TESTS, SETUP_TIMEOUT } from './test-config.js';

(SKIP_INTEGRATION_TESTS ? describe.skip : describe)('onQuery', () => {
  let db: ReturnType<typeof createQueryBuilder<any>>;
  let events: QueryEvent[] = [];
  const statuses = () => events.map(event => event.status);

  beforeAll(async () => {
    await initializeTestConnection();
    await setupTestDatabase();
    db = createQueryBuilder({
      url: TEST_CONNECTION_CONFIG.host,
      username: TEST_CONNECTION_CONFIG.user,
      password: TEST_CONNECTION_CONFIG.password,
      database: TEST_CONNECTION_CONFIG.database,
      onQuery: event => { events.push(event); },
    });
  }, SETUP_TIMEOUT);

  beforeEach(() => {
    events = [];
  });

  it('reports a query with its rows and timing, without its values', async () => {
    const rows = await db.table('test_table').select(['id', 'name']).where('price', 'gt', 20).execute();

    expect(statuses()).toEqual(['started', 'completed']);
    expect(events[1]).toMatchObject({
      sql: 'SELECT id, name FROM test_table WHERE price > ?',
      rowCount: rows.length,
      durationMs: expect.any(Number),
    });
  });

  it('reports a failed query', async () => {
    const error = await db.table('nonexistent_table').select(['id']).execute().catch((caught: unknown) => caught);
    expect(statuses()).toEqual(['started', 'error']);
    expect(events[1]!.error).toBe(error);
  });

  it('reports each of several concurrent streams', async () => {
    const streams = await Promise.all([
      db.table('test_table').select(['id']).stream(),
      db.table('orders').select(['id']).stream(),
    ]);
    await Promise.all(streams.map(stream => stream.cancel()));

    expect(statuses().sort()).toEqual(['completed', 'completed', 'started', 'started']);
  });
});
