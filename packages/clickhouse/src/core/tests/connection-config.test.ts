import { expect, describe, it } from 'vitest';
import { createClickHouseAdapter } from '../adapters/clickhouse-adapter.js';
import type { ClickHouseClientConfig, ClickHouseConfig } from '../query-builder.js';
import { isClientConfig } from '../query-builder.js';

const fakeClient = {} as ClickHouseClientConfig['client'];

describe('isClientConfig', () => {
  it('treats configs with a client as client configs even if connection details are present', () => {
    const config: ClickHouseConfig = {
      url: 'http://localhost:8123',
      username: 'default',
      client: fakeClient
    };

    expect(isClientConfig(config)).toBe(true);
  });

  it('returns false when no client is provided', () => {
    const config: ClickHouseConfig = {
      url: 'http://localhost:8123'
    };

    expect(isClientConfig(config)).toBe(false);
  });

  it('rejects the removed host option instead of connecting without an address', () => {
    const config = { host: 'http://localhost:8123' } as ClickHouseConfig;

    expect(() => createClickHouseAdapter(config)).toThrow('Use `url` instead');
  });
});
