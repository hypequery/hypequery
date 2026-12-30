/**
 * Compile-time checks that `InferAPIType` carries field-level types through the
 * semantic endpoint map: dataset inputs constrain dimension/measure/
 * orderBy fields, and result rows are typed. Compiled by `tsc` via
 * `tsconfig.type-tests.json`; `@ts-expect-error` lines must remain errors.
 */

import { createAPI } from '../src/server/create-api.js';
import type { InferAPIType, InferApiType } from '../src/types.js';
import type { DimensionResultValue } from '../src/index.js';
import { belongsTo, dataset, dimension, measure } from '@hypequery/datasets';

const Customers = dataset('customers', {
  source: 'customers',
  dimensions: {
    country: dimension.string(),
  },
});

const Orders = dataset('orders', {
  source: 'orders',
  timeKey: 'created_at',
  dimensions: {
    country: dimension.string(),
    status: dimension.string(),
    amount: dimension.number(),
  },
  measures: {
    revenue: measure.sum('amount'),
    orderCount: measure.count('country'),
  },
  relationships: {
    customer: belongsTo(() => Customers, { from: 'customer_id', to: 'id' }),
  },
});

const Countries = dataset('countries', {
  source: 'countries',
  dimensions: {
    country: dimension.string(),
  },
});

const api = createAPI({
  datasets: { orders: Orders, countries: Countries },
  // The query builder is irrelevant to the type-level assertions below.
  queryBuilder: {} as never,
});

type Api = InferAPIType<typeof api>;
type ApiAlias = InferApiType<typeof api>;
type ApiKeys = keyof ApiAlias;
const knownDatasetKey: ApiKeys = 'dataset:orders';
void knownDatasetKey;

// @ts-expect-error literal keys should not widen to arbitrary strings
const unknownKey: ApiKeys = 'dataset:missing';
void unknownKey;

// --- Semantic metadata marks dataset endpoints ------------------------------
type OrdersSemantic = NonNullable<Api['dataset:orders']['__hypequerySemantic']>;

const ordersKind: OrdersSemantic['kind'] = 'dataset';
void ordersKind;

// --- Dataset input: dimensions/measures narrowed to the dataset's fields -----
type OrdersInput = Api['dataset:orders']['input'];

const okDatasetInput: OrdersInput = {
  dimensions: ['country', 'status', 'amount', 'customer.country'],
  measures: ['revenue', 'orderCount'],
  orderBy: [{ field: 'revenue', direction: 'desc' }],
  by: 'month',
};
void okDatasetInput;

const okRelationshipOrder: OrdersInput = {
  dimensions: ['customer.country'],
  orderBy: [{ field: 'customer.country', direction: 'asc' }],
};
void okRelationshipOrder;

// @ts-expect-error - unknown dimension name
const badDatasetDim: OrdersInput = { dimensions: ['nope'] };
void badDatasetDim;

// @ts-expect-error - unknown measure name
const badDatasetMeasure: OrdersInput = { measures: ['nope'] };
void badDatasetMeasure;

// --- Dataset output rows are typed by dimension/measure -----------------------
// Measure values are `string | null`: @hypequery/datasets normalizes every
// non-null aggregate to a string while preserving SQL NULL.
type OrdersRow = Api['dataset:orders']['output']['data'][number];
const datasetRow: OrdersRow = {};
const rowRevenue: string | null | undefined = datasetRow.revenue;
void rowRevenue;

// @ts-expect-error - measure values are strings, not numbers
const rowRevenueAsNumber: number | undefined = datasetRow.revenue;
void rowRevenueAsNumber;

// @ts-expect-error - dimensions are projection-dependent and omitted by default
void datasetRow.country;

// --- Datasets without measures do not widen measure fields to string ---------
type CountriesInput = Api['dataset:countries']['input'];

const okDimensionOnlyInput: CountriesInput = {
  dimensions: ['country'],
  orderBy: [{ field: 'country', direction: 'asc' }],
};
void okDimensionOnlyInput;

// @ts-expect-error - dimension-only datasets do not accept arbitrary measures
const badDimensionOnlyMeasure: CountriesInput = { measures: ['revenue'] };
void badDimensionOnlyMeasure;

const badDimensionOnlyOrderBy: CountriesInput = {
  orderBy: [
    // @ts-expect-error - orderBy cannot reference arbitrary measure fields
    { field: 'revenue', direction: 'desc' },
  ],
};
void badDimensionOnlyOrderBy;

type CountriesRow = Api['dataset:countries']['output']['data'][number];
const countriesRow: CountriesRow = {};

// @ts-expect-error - dimensions are projection-dependent and omitted by default
void countriesRow.country;
// @ts-expect-error - no broad measure index should be present
void countriesRow.revenue;

export {};

// Trusted diagnostics is a server endpoint option, never a query input.
createAPI({
  datasets: { orders: { dataset: Orders, trustedDiagnostics: true } },
  queryBuilder: {} as Parameters<typeof createAPI>[0]['queryBuilder'],
});
// @ts-expect-error Query inputs cannot grant diagnostic access.
const requestDiagnostics: OrdersInput = { trustedDiagnostics: true };
void requestDiagnostics;

// --- Serve re-exports the dimension wire-value type from @hypequery/datasets ----
// Numeric dimensions may arrive as quoted Int64 strings, and any dimension may be null.
const wireAmount: DimensionResultValue<typeof Orders.dimensions.amount> = '18446744073709551615';
const wireCountry: DimensionResultValue<typeof Orders.dimensions.country> = null;
void [wireAmount, wireCountry];
// @ts-expect-error - a string dimension is never a number
const wireCountryAsNumber: DimensionResultValue<typeof Orders.dimensions.country> = 1;
void wireCountryAsNumber;
