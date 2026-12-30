import type { ClickHouseSettings as NodeSettings } from '@clickhouse/client';
import type { Equal, Expect } from '@type-challenges/utils';
import type {
  ClickHouseConfig,
  ClickHouseSettings,
  QueryExecutionOptions,
} from '../src/index.js';

type RejectsUnrelatedObjects = Expect<Equal<{ max_threads: Date } extends ClickHouseSettings ? true : false, false>>;

export type SettingsCompatibility = [
  Expect<Equal<ClickHouseSettings, NodeSettings>>,
  Expect<Equal<NodeSettings extends NonNullable<ClickHouseConfig['clickhouse_settings']> ? true : false, true>>,
  Expect<Equal<NodeSettings extends NonNullable<QueryExecutionOptions['clickhouseSettings']> ? true : false, true>>,
  RejectsUnrelatedObjects,
];
