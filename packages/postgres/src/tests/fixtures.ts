/**
 * The datasets the Postgres corpora and live tests share. They mirror the
 * ClickHouse golden corpus (`packages/datasets/src/tests/golden-sql.test.ts`)
 * measure for measure, so the two corpora diff side by side.
 */
import {
  belongsTo,
  coalesce,
  dataset,
  dimension,
  divide,
  eq,
  floor,
  inList,
  measure,
  multiply,
  nullIfZero,
  round,
  subtract,
  add,
  ceil,
} from '@hypequery/datasets';

const NET = 'CASE WHEN orders.is_gift THEN 0 ELSE orders.amount_cents END';

/** The shared datasets over tables in `schema` (a ClickHouse database or Postgres schema). */
export function defineDatasets(schema: string) {
  const Customers = dataset('customers', {
    source: `${schema}.customers`,
    tenantKey: 'tenant_id',
    dimensions: {
      id: dimension.number({ column: 'customer_id' }),
      country: dimension.string({ column: 'country_code' }),
      tier: dimension.string(),
    },
    measures: { customers: measure.countDistinct('id') },
  });

  const Orders = dataset('orders', {
    source: `${schema}.orders`,
    tenantKey: 'tenant_id',
    timeKey: 'createdAt',
    dimensions: {
      createdAt: dimension.timestamp({ column: 'created_at' }),
      customerId: dimension.number({ column: 'customer_id' }),
      status: dimension.string(),
      // Qualified field SQL, which may run beside a joined table.
      ownRegion: dimension.string({ sql: 'upper(orders.region_code)', dependencies: ['region_code'] }),
      // A top-level OR must stay inside its own comparison, never beside the tenant predicate.
      giftOrPaid: dimension.boolean({ sql: "orders.status = 'paid' OR orders.is_gift", dependencies: ['is_gift', 'status'] }),
      region: dimension.string({ sql: 'upper(region_code)', dependencies: ['region_code'] }),
      isGift: dimension.boolean({ column: 'is_gift' }),
      amount: dimension.number({ column: 'amount_cents', groupable: false }),
      // Named like the hidden sort column a rendered period adds; must not clash with it.
      _hq_period_order: dimension.string({ column: 'status' }),
    },
    measures: {
      revenue: measure.sum('amount'),
      // RFC 0034 multi-stage measures.
      busiestRegionRevenue: measure.nested('revenue', { grain: ['region'], then: 'max' }),
      statusRevenue: measure.total('revenue', { keep: ['status'] }),
      averageBuyerSpend: measure.nested('revenue', { grain: ['customerId'], then: 'avg' }),
      // Filled time grains: empty days count as 0, per region and overall.
      averageDailyOrders: measure.nested('orders', { timeGrain: 'day', fillTimeGrain: true, then: 'avg' }),
      quietestRegionDay: measure.nested('revenue', { grain: ['region'], timeGrain: 'day', fillTimeGrain: true, then: 'min' }),
      busiestHourOrders: measure.nested('orders', { timeGrain: 'hour', then: 'max' }),
      netRevenue: measure.sum('amount', { sql: NET, dependencies: ['is_gift', 'amount_cents'] }),
      goldNetRevenue: measure.sum('amount', { sql: NET, dependencies: ['is_gift', 'amount_cents'], filters: [eq('customer.tier', 'gold')] }),
      runningGoldNetRevenue: measure.cumulative('goldNetRevenue'),
      giftOrPaidOrders: measure.count('customerId', { filters: [eq('giftOrPaid', true)] }),
      doubledRevenue: measure.derived({ uses: { revenue: 'revenue' }, formula: ({ revenue }) => add(multiply(revenue, 2), 1) }),
      orders: measure.count('status'),
      buyers: measure.countDistinct('customerId'),
      approxBuyers: measure.approxCountDistinct('customerId'),
      avgAmount: measure.avg('amount'),
      minAmount: measure.min('amount'),
      maxAmount: measure.max('amount'),
      p95: measure.percentile('amount', 0.95),
      topRegion: measure.argMax('region', 'amount'),
      bottomRegion: measure.argMin('region', 'amount'),
      spread: measure.stddev('amount'),
      variance: measure.variance('amount'),
      paidRevenue: measure.sum('amount', { filters: [eq('status', "paid's \\ quote")] }),
      giftOrders: measure.count('status', { filters: [eq('isGift', true)] }),
      regionalOrders: measure.count('status', { filters: [inList('region', ['EU', 'US'])] }),
      p95Paid: measure.percentile('amount', 0.95, { filters: [eq('status', 'paid')] }),
      averageOrderValue: measure.derived({
        uses: { revenue: 'revenue', orders: 'orders' },
        formula: ({ revenue, orders }) => round(divide(revenue, nullIfZero(orders)), 2),
      }),
      everyFormula: measure.derived({
        uses: { revenue: 'revenue', orders: 'orders', avg: 'avgAmount' },
        formula: ({ revenue, orders, avg }) => coalesce(
          floor(multiply(add(revenue, subtract(avg, orders)), ceil(divide(revenue, nullIfZero(avg))))),
          0,
        ),
      }),
      rolling: measure.trailing('revenue', { amount: 7, unit: 'day' }),
      rollingBuyers: measure.trailing('buyers', { amount: 14, unit: 'day' }),
      monthToDate: measure.toDate('revenue', 'month'),
      running: measure.cumulative('revenue'),
      runningOrders: measure.cumulative('orders'),
      priorYear: measure.shift('revenue', { amount: 1, unit: 'year' }),
      priorMonth: measure.shift('revenue', { amount: 1, unit: 'month' }),
      priorHour: measure.shift('revenue', { amount: 1, unit: 'hour' }),
      yearOverYear: measure.derived({
        uses: { current: 'revenue', prior: 'priorYear' },
        formula: ({ current, prior }) => divide(subtract(current, prior), nullIfZero(prior)),
      }),
      priorAov: measure.shift('averageOrderValue', { amount: 1, unit: 'month' }),
      rollingP95: measure.trailing('p95', { amount: 7, unit: 'day' }),
      rollingTop: measure.trailing('topRegion', { amount: 7, unit: 'day' }),
      runningAov: measure.derived({
        uses: { running: 'running', orders: 'orders' },
        formula: ({ running, orders }) => divide(running, nullIfZero(orders)),
      }),
      runningAovRounded: measure.derived({ uses: { value: 'runningAov' }, formula: ({ value }) => round(value, 2) }),
      monthToDateShare: measure.derived({
        uses: { mtd: 'monthToDate', revenue: 'revenue' },
        formula: ({ mtd, revenue }) => divide(revenue, nullIfZero(mtd)),
      }),
      monthToDateShareRounded: measure.derived({ uses: { value: 'monthToDateShare' }, formula: ({ value }) => round(value, 4) }),
      unguarded: measure.derived({
      uses: { revenue: 'revenue', gifts: 'giftOrders' },
      formula: ({ revenue, gifts }) => divide(revenue, gifts),
    }),
    rollingShare: measure.derived({
        uses: { rolling: 'rolling', running: 'running' },
        formula: ({ rolling, running }) => divide(rolling, nullIfZero(running)),
      }),
    },
    filters: {
      status: { __type: 'filter_definition', field: 'status', operators: ['eq', 'neq', 'in', 'notIn', 'like'] },
      createdAt: { __type: 'filter_definition', field: 'createdAt', operators: ['gt', 'gte', 'lt', 'lte', 'between'] },
    },
    segments: {
      paid: { filters: [{ field: 'status', operator: 'eq', value: 'paid' }] },
    },
    relationships: {
      customer: belongsTo(() => Customers, { from: 'customer_id', to: 'customer_id' }),
      // Names that are reserved (Postgres, ClickHouse) or fold (Postgres) unless quoted.
      order: belongsTo(() => Customers, { from: 'customer_id', to: 'customer_id' }),
      all: belongsTo(() => Customers, { from: 'customer_id', to: 'customer_id' }),
      Buyer: belongsTo(() => Customers, { from: 'customer_id', to: 'customer_id' }),
    },
  });

  return { Customers, Orders };
}

export const { Customers, Orders } = defineDatasets('analytics');

export const TENANT = { runtime: { tenant: { id: 'acme' } } } as const;
