/**
 * The serve→react seam for APIs built with `initServe(...).serve(...)` that
 * pass only `datasets` (no `queries`). Omitting `queries`
 * must not widen the inferred Api to a string index signature, which would
 * type `useDataset` names as `never`. Compiled by `tsc` via
 * `tsconfig.type-tests.json`; `@ts-expect-error` lines must remain errors.
 */

import { createAnalyticsHooks } from '../src/index.js';
import { initServe, type InferApiType } from '@hypequery/serve';
import { dataset, dimension, measure } from '@hypequery/datasets';

const Orders = dataset('orders', {
  source: 'orders',
  dimensions: { status: dimension.string() },
  measures: { revenue: measure.sum('amount') },
});

const { serve } = initServe({
  context: () => ({}),
  basePath: '/api/analytics',
});

// --- Datasets only ------------------------------------------------------------
const datasetsApi = serve({
  // The query builder is irrelevant to the type-level assertions below.
  queryBuilder: {} as never,
  datasets: { orders: Orders },
});

type DatasetsApi = InferApiType<typeof datasetsApi>;
const datasetKeys: keyof DatasetsApi = 'dataset:orders';
void datasetKeys;
// @ts-expect-error only configured keys exist on the inferred Api
const unknownDatasetKey: keyof DatasetsApi = 'anything';
void unknownDatasetKey;

const datasetHooks = createAnalyticsHooks<DatasetsApi>({ baseUrl: '/api' });
const datasetResult = datasetHooks.useDataset('orders', {
  dimensions: ['status'],
  measures: ['revenue'],
});
const datasetRow = datasetResult.data?.data[0];
const datasetStatus: string | null | undefined = datasetRow?.status;
const datasetRevenue: string | null | undefined = datasetRow?.revenue;
void datasetStatus;
void datasetRevenue;

// @ts-expect-error unknown measures are rejected
datasetHooks.useDataset('orders', { measures: ['revenu'] });
// @ts-expect-error unknown datasets are rejected
datasetHooks.useDataset('customers', { measures: ['revenue'] });
