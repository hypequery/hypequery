/**
 * With HYPEQUERY_TEST_PARAMETER_BINDING=server, every query builder the
 * integration tests create binds its values server-side (ClickHouse
 * `query_params`) instead of rendering them into the SQL. CI runs the whole
 * live suite in both modes to prove they return the same results.
 *
 * Tests import the builder from clickhouse's source, so that path is mocked;
 * the package name is mocked too in case a test uses it. Builders created with
 * an explicit adapter are left alone.
 */
import { vi } from 'vitest';

type ClickHouseModule = typeof import('../../../../clickhouse/src/index.js');

// Mock factories are hoisted, so each reads the switch itself and returns the
// real module untouched when it is off.
vi.mock('../../../../clickhouse/src/index.js', async importOriginal => {
  const actual = await importOriginal<ClickHouseModule>();
  if (process.env.HYPEQUERY_TEST_PARAMETER_BINDING !== 'server') return actual;
  const { withServerBinding } = await import('./server-binding.js');
  return withServerBinding(actual);
});
vi.mock('@hypequery/clickhouse', async importOriginal => {
  const actual = await importOriginal<ClickHouseModule>();
  if (process.env.HYPEQUERY_TEST_PARAMETER_BINDING !== 'server') return actual;
  const { withServerBinding } = await import('./server-binding.js');
  return withServerBinding(actual);
});
