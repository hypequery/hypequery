import { createClient, type ClickHouseClient } from '@clickhouse/client';
import type { ClickHouseAdapterConfig } from '../query-builder.js';
import { isClientConfig } from '../query-builder.js';
import { getConnectionEndpoint } from './connection-endpoint.js';

export function createClickHouseClient(config: ClickHouseAdapterConfig): ClickHouseClient {
  if (isClientConfig(config)) {
    return config.client;
  }

  const {
    integerJsonEncoding: _integerOption,
    arrowCompression: _arrowOption,
    parameterBinding: _bindingOption,
    settingsPolicy: _settingsOption,
    ...clientConfig
  } = config;
  return createClient(clientConfig);
}

export function deriveClickHouseNamespace(config: ClickHouseAdapterConfig): string {
  if ('client' in config && config.client) {
    return 'client';
  }

  const endpoint = getConnectionEndpoint(config);
  const database = 'database' in config ? config.database : 'default';
  const username = 'username' in config ? config.username : 'default';
  return `${endpoint || 'unknown-host'}|${database || 'default'}|${username || 'default'}`;
}
