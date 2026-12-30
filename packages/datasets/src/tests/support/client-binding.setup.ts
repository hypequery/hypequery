/**
 * With HYPEQUERY_TEST_PARAMETER_BINDING=client, every query builder the
 * integration tests create renders its values into the SQL instead of sending
 * them as ClickHouse `query_params`, the default. CI runs the whole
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
  if (process.env.HYPEQUERY_TEST_PARAMETER_BINDING !== 'client') return actual;
  const { withClientBinding } = await import('./client-binding.js');
  return withClientBinding(actual);
});
vi.mock('@hypequery/clickhouse', async importOriginal => {
  const actual = await importOriginal<ClickHouseModule>();
  if (process.env.HYPEQUERY_TEST_PARAMETER_BINDING !== 'client') return actual;
  const { withClientBinding } = await import('./client-binding.js');
  return withClientBinding(actual);
});
