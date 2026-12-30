import { dataset, dimension, measure, belongsTo } from '../semantic/index.js';
import { createAPI, initServe, type InferApiType } from '../index.js';
import type { Equal, Expect } from '@type-challenges/utils';
import type { QueryBuilderFactoryLike } from '@hypequery/datasets';

const Customers = dataset('customers', {
  source: 'customers',
  dimensions: {
    id: dimension.string(),
    name: dimension.string(),
    country: dimension.string(),
  },
  measures: {
    customerCount: measure.count('id'),
  },
});

const Orders = dataset('orders', {
  source: 'orders',
  tenantKey: 'tenant_id',
  timeKey: 'created_at',
  dimensions: {
    id: dimension.string(),
    customerId: dimension.string({ column: 'customer_id' }),
    status: dimension.string(),
    createdAt: dimension.timestamp({ column: 'created_at' }),
  },
  measures: {
    revenue: measure.sum('amount'),
    orderCount: measure.count('id'),
  },
  relationships: {
    customer: belongsTo(() => Customers, { from: 'customerId', to: 'id' }),
  },
});

const queryBuilder: QueryBuilderFactoryLike = {
  table: (() => {
    throw new Error('type-only query builder');
  }) as QueryBuilderFactoryLike['table'],
  rawQuery: async () => [],
};

const semanticApi = createAPI({
  datasets: { orders: Orders },
  queryBuilder,
});

void semanticApi.execute('dataset:orders', {
  input: { dimensions: ['status'], measures: ['revenue'] },
});

// @ts-expect-error only configured semantic keys are executable
void semanticApi.execute('dataset:customers', { input: {} });

// initServe(...).serve/define without `queries` must keep the configured
// semantic keys instead of widening to a string index signature.
const semanticInit = initServe({ context: () => ({}) });

const datasetsOnlyApi = semanticInit.serve({
  datasets: { orders: Orders },
  queryBuilder,
});
type DatasetsOnlyApi = InferApiType<typeof datasetsOnlyApi>;
type _datasetsOnlyKeys = Expect<Equal<keyof DatasetsOnlyApi, 'dataset:orders'>>;
void datasetsOnlyApi.execute('dataset:orders', {
  input: { dimensions: ['status'], measures: ['revenue'] },
});
// @ts-expect-error only configured semantic keys are executable
void datasetsOnlyApi.execute('dataset:customers', { input: {} });

// @ts-expect-error standalone metrics were removed with datasets 1.0
createAPI({ metrics: {}, queryBuilder });
