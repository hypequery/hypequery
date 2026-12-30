import type { ClickHouseConfig } from '../query-builder.js';

/** The configured server address. Rejects `host`, which 3.0 replaced with `url`. */
export function getConnectionEndpoint(config: ClickHouseConfig): string | undefined {
  if ('host' in config && config.host !== undefined) {
    throw new Error('The `host` connection option was removed in @hypequery/clickhouse 3.0. Use `url` instead.');
  }
  return typeof config.url === 'string' ? config.url : config.url?.toString();
}
