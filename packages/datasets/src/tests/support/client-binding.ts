type ClickHouseModule = typeof import('../../../../clickhouse/src/index.js');

/** Returns the clickhouse module with every adapter-less builder rendering values into the SQL. */
export function withClientBinding<M extends Pick<ClickHouseModule, 'createQueryBuilder'>>(actual: M): M {
  const createQueryBuilder = ((config: Parameters<ClickHouseModule['createQueryBuilder']>[0]) =>
    actual.createQueryBuilder(
      'adapter' in config && config.adapter ? config : { ...config, parameterBinding: 'client' },
    )) as ClickHouseModule['createQueryBuilder'];
  return { ...actual, createQueryBuilder };
}
