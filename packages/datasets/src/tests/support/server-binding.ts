type ClickHouseModule = typeof import('../../../../clickhouse/src/index.js');

/** Returns the clickhouse module with every adapter-less builder bound server-side. */
export function withServerBinding<M extends Pick<ClickHouseModule, 'createQueryBuilder'>>(actual: M): M {
  const createQueryBuilder = ((config: Parameters<ClickHouseModule['createQueryBuilder']>[0]) =>
    actual.createQueryBuilder(
      'adapter' in config && config.adapter ? config : { ...config, parameterBinding: 'server' },
    )) as ClickHouseModule['createQueryBuilder'];
  return { ...actual, createQueryBuilder };
}
