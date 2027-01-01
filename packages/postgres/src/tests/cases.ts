/**
 * Dataset queries shared by the Postgres golden corpus and the cross-engine
 * parity suite. Names and queries match the ClickHouse golden corpus.
 */
import type { DatasetQuery, TimeGrain } from '@hypequery/datasets';

const GRAINS: TimeGrain[] = ['minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];
const RANGE = [{ field: 'createdAt', operator: 'between' as const, value: ['2026-01-01', '2026-04-01'] }];
const HOUR_RANGE = [{ field: 'createdAt', operator: 'between' as const, value: ['2026-03-07 00:00:00', '2026-03-09 00:00:00'] }];

export const datasetCases: Record<string, DatasetQuery> = {
  'aggregate-every-measure': {
    dimensions: ['status'],
    measures: ['revenue', 'orders', 'buyers', 'approxBuyers', 'avgAmount', 'minAmount', 'maxAmount', 'p95', 'topRegion', 'bottomRegion', 'spread', 'variance'],
  },
  'aggregate-filtered-measures': { dimensions: ['region'], measures: ['paidRevenue', 'giftOrders', 'regionalOrders', 'p95Paid'] },
  'aggregate-filters-order-pagination': {
    dimensions: ['status', 'region'],
    measures: ['revenue'],
    filters: [
      { field: 'status', operator: 'in', value: ['paid', 'shipped'] },
      { field: 'status', operator: 'like', value: '%a%' },
      { field: 'createdAt', operator: 'gte', value: '2026-01-01' },
    ],
    orderBy: [{ field: 'revenue', direction: 'desc' }],
    limit: 25,
    offset: 50,
  },
  // Filter trees (`or`, `not`, nested `and`): a parenthesised OR group, an OR
  // of a multi-predicate alternative, and De Morgan under `not`.
  'filter-groups': {
    dimensions: ['status'],
    measures: ['revenue', 'orders'],
    filters: [
      { or: [{ field: 'status', operator: 'eq', value: 'paid' }, { and: [{ field: 'region', operator: 'eq', value: 'EU' }, { field: 'isGift', operator: 'eq', value: true }] }] },
      { not: { or: [{ field: 'status', operator: 'eq', value: 'refunded' }, { field: 'createdAt', operator: 'lt', value: '2026-01-15' }] } },
    ],
  },
  // `not` over `like` plans as `notLike`, which the builder must accept.
  'filter-not-like': { dimensions: ['status'], measures: ['orders'], filters: [{ not: { field: 'region', operator: 'like', value: 'E%' } }] },
  'aggregate-segment': { dimensions: ['region'], measures: ['revenue'], segments: ['paid'] },
  // Every alternative compares the bare time-key column, so its index applies to the whole OR.
  'filter-or-time-ranges': {
    dimensions: ['status'],
    measures: ['revenue'],
    filters: [{ or: [
      { field: 'createdAt', operator: 'between', value: ['2026-01-01', '2026-01-31'] },
      { field: 'createdAt', operator: 'between', value: ['2026-03-01', '2026-03-31'] },
    ] }],
  },
  'relationship-dimension-and-measure': { dimensions: ['customer.country'], measures: ['revenue', 'customer.customers'] },
  // Every use of the alias: select, GROUP BY, WHERE, ORDER BY, a related measure and the join itself.
  'relationship-reserved-name': {
    dimensions: ['order.country'], measures: ['revenue', 'order.customers'],
    filters: [{ field: 'order.tier', operator: 'eq', value: 'gold' }],
    orderBy: [{ field: 'order.country', direction: 'asc' }],
  },
  'relationship-qualified-sql': { dimensions: ['ownRegion', 'customer.country'], measures: ['netRevenue', 'goldNetRevenue'] },
  'sql-or-filter': { measures: ['orders', 'giftOrPaidOrders'], filters: [{ field: 'giftOrPaid', operator: 'eq', value: true }] },
  'sql-or-filter-beside-join': { dimensions: ['customer.country'], measures: ['orders'], filters: [{ field: 'giftOrPaid', operator: 'eq', value: true }] },
  'derived-measures': { dimensions: ['status'], measures: ['averageOrderValue', 'everyFormula'], orderBy: [{ field: 'averageOrderValue', direction: 'desc' }], limit: 10 },
  'derived-by-grain-with-offset': { by: 'month', measures: ['averageOrderValue'], offset: 20 },
  'having': {
    dimensions: ['customerId'],
    measures: ['revenue', 'averageOrderValue'],
    having: [
      { measure: 'revenue', operator: 'gt', value: 100 },
      { measure: 'averageOrderValue', operator: 'between', value: [10, 50] },
    ],
  },
  'timezone-new-york': { by: 'day', measures: ['revenue'], filters: [{ field: 'createdAt', operator: 'gte', value: '2026-01-02' }], timezone: 'America/New_York' },
  'window-trailing-and-to-date': { by: 'day', dimensions: ['status'], measures: ['revenue', 'rolling', 'rollingBuyers', 'monthToDate'], filters: RANGE },
  'window-cumulative': { by: 'week', measures: ['running', 'runningOrders'], filters: RANGE, timezone: 'Europe/Berlin' },
  'window-exclusive-bounds': {
    by: 'day', measures: ['rolling'],
    filters: [{ field: 'createdAt', operator: 'gt', value: '2026-01-01' }, { field: 'createdAt', operator: 'lt', value: '2026-04-01' }],
  },
  'shift-calendar-and-derived': { by: 'day', dimensions: ['region'], measures: ['revenue', 'priorYear', 'priorMonth', 'yearOverYear'], filters: RANGE },
  'shift-wall-time-guard': { by: 'hour', measures: ['priorHour', 'priorMonth'], filters: HOUR_RANGE, timezone: 'America/New_York' },
  'composite-shifted-formula': { by: 'month', dimensions: ['status'], measures: ['priorAov', 'averageOrderValue'], filters: RANGE },
  'composite-window-formula': { by: 'day', measures: ['rollingShare'], filters: RANGE },
  'composite-cumulative-nested-formula': { by: 'day', dimensions: ['status'], measures: ['runningAovRounded'], filters: RANGE },
  'composite-to-date-nested-formula': { by: 'day', measures: ['monthToDateShareRounded'], filters: RANGE, timezone: 'Asia/Tokyo' },
  'window-analytical-aggregates-with-limit': { by: 'day', measures: ['rollingP95', 'rollingTop'], filters: RANGE, limit: 500 },
  'instant-filter': { measures: ['revenue'], filters: [{ field: 'createdAt', operator: 'gte', value: '2026-01-02T05:00:00Z' }], timezone: 'America/New_York' },
};
for (const grain of GRAINS) {
  datasetCases[`grain-${grain}`] = { by: grain, dimensions: ['status'], measures: ['revenue'] };
}


const NY_SPRING = [{ field: 'createdAt', operator: 'between' as const, value: ['2026-03-07 00:00:00', '2026-03-09 00:00:00'] }];
const NY_FALL = [{ field: 'createdAt', operator: 'between' as const, value: ['2025-11-01 00:00:00', '2025-11-03 00:00:00'] }];

/** Edge cases run only by the cross-engine parity suite. */
export const parityOnlyCases: Record<string, DatasetQuery> = {
  // RFC 0026 query calculations, evaluated in the outer stage.
  'calc-rank-share-total': {
    dimensions: ['status', 'region'], measures: ['revenue', 'buyers'],
    calculations: [
      { name: 'revenueRank', rank: { measure: 'revenue', within: ['status'] } },
      { name: 'revenueShare', share: { measure: 'revenue', of: ['status'] } },
      { name: 'statusTotal', total: { measure: 'revenue', of: ['status'] } },
      { name: 'buyerShare', share: { measure: 'buyers', of: ['status'] } },
      { name: 'buyerTotal', total: { measure: 'buyers' } },
    ],
    orderBy: [{ field: 'status', direction: 'asc' }, { field: 'region', direction: 'asc' }],
  },
  'calc-compare-window-filter-formula': {
    by: 'month', measures: ['revenue', 'orders'], filters: RANGE,
    calculations: [
      { name: 'vsPrior', compare: { to: 'previousPeriod', measures: ['revenue'] } },
      { name: 'rolling3', window: { measure: 'revenue', trailing: { amount: 3, unit: 'month' } } },
      { name: 'paidOnly', filter: { measure: 'orders', where: [{ field: 'status', operator: 'eq', value: 'paid' }] } },
      { name: 'perOrder', formula: { op: 'divide', args: ['revenue', 'orders'] } },
    ],
  },
  'calc-nested': {
    dimensions: ['status'], measures: ['revenue'],
    calculations: [{ name: 'topRegion', nested: { measure: 'revenue', grain: ['region'], then: 'max' } }],
    orderBy: [{ field: 'status', direction: 'asc' }],
  },
  'calc-limit-by': {
    dimensions: ['status', 'region'], measures: ['revenue'],
    orderBy: [{ field: 'revenue', direction: 'desc' }, { field: 'status', direction: 'asc' }, { field: 'region', direction: 'asc' }],
    limitBy: { n: 2, by: ['status'] },
  },
  // A calculation may carry the rank column's own name.
  'calc-limit-by-rank-name': {
    dimensions: ['status', 'region'], measures: ['revenue'],
    calculations: [{ name: '_hq_limit_by_rank', rank: { measure: 'revenue', within: ['status'] } }],
    orderBy: [{ field: 'revenue', direction: 'desc' }, { field: 'status', direction: 'asc' }, { field: 'region', direction: 'asc' }],
    limitBy: { n: 2, by: ['status'] },
  },
  'calc-other-bucket': {
    dimensions: ['region'], measures: ['revenue', 'orders'],
    other: { dimension: 'region', n: 2, measure: 'revenue' },
    orderBy: [{ field: 'region', direction: 'asc' }],
  },
  'fill-day-series': { by: 'day', measures: ['revenue', 'orders'], fill: true, filters: [{ field: 'createdAt', operator: 'between', value: ['2026-01-01', '2026-01-20'] }] },
  'fill-with-total': {
    by: 'week', measures: ['orders'], fill: true, filters: RANGE,
    calculations: [{ name: 'allOrders', total: { measure: 'orders' } }],
  },
  'multi-stage-nested-total': {
    dimensions: ['status'], measures: ['revenue', 'busiestRegionRevenue', 'statusRevenue', 'averageBuyerSpend'],
    orderBy: [{ field: 'status', direction: 'asc' }],
  },
  'multi-stage-filled-time-grain': {
    dimensions: ['status'], measures: ['averageDailyOrders', 'quietestRegionDay'],
    filters: [{ field: 'createdAt', operator: 'between', value: ['2026-01-01', '2026-01-20'] }],
    orderBy: [{ field: 'status', direction: 'asc' }],
  },
  'hour-grain-dst-spring': { by: 'hour', measures: ['revenue', 'orders'], filters: NY_SPRING, timezone: 'America/New_York' },
  'hour-grain-dst-fall': { by: 'hour', measures: ['revenue', 'orders'], filters: NY_FALL, timezone: 'America/New_York' },
  'hour-trailing-dst-spring': { by: 'hour', measures: ['revenue', 'rolling'], filters: NY_SPRING, timezone: 'America/New_York' },
  'hour-trailing-dst-fall': { by: 'hour', measures: ['revenue', 'rolling'], filters: NY_FALL, timezone: 'America/New_York' },
  'hour-shift-dst-fall': { by: 'hour', measures: ['priorHour'], filters: NY_FALL, timezone: 'America/New_York' },
  // The repeated 01:00 hour is two hours: 05:30Z alone, then 06:30Z and 06:45Z.
  'multi-stage-hour-dst-fall': { by: 'day', measures: ['busiestHourOrders'], filters: NY_FALL, timezone: 'America/New_York' },
  // limitBy re-sorts after row_number: the repeated 01:00 hour keeps its instant order.
  'calc-limit-by-hour-dst-fall': {
    by: 'hour', measures: ['orders'], filters: NY_FALL, timezone: 'America/New_York',
    orderBy: [{ field: 'period', direction: 'desc' }], limitBy: { n: 1, by: ['period'] },
  },
  // Calculations join and partition on period: the repeated 01:00 hour must stay two keys.
  'calc-hour-dst-fall': {
    by: 'hour', dimensions: ['status'], measures: ['buyers', 'orders'], filters: NY_FALL, timezone: 'America/New_York',
    calculations: [
      { name: 'hourBuyers', total: { measure: 'buyers', of: ['period'] } },
      { name: 'hourOrderShare', share: { measure: 'orders', of: ['period'] } },
    ],
  },
  // Minute buckets across the fall-back sort by instant, not by wall clock, then page.
  'minute-dst-fall-page': { by: 'minute', measures: ['orders'], filters: NY_FALL, timezone: 'America/New_York', limit: 4, offset: 1 },
  'minute-derived-dst-fall-page': { by: 'minute', measures: ['averageOrderValue'], filters: NY_FALL, timezone: 'America/New_York', limit: 4, offset: 1 },
  'multi-stage-hidden-name-dst-fall': {
    by: 'minute', dimensions: ['_hq_period_order'], measures: ['busiestRegionRevenue'], filters: NY_FALL, timezone: 'America/New_York',
    orderBy: [{ field: 'period', direction: 'desc' }, { field: '_hq_period_order', direction: 'asc' }],
  },
  'multi-stage-minute-dst-fall-page': {
    by: 'minute', measures: ['busiestRegionRevenue'], filters: NY_FALL, timezone: 'America/New_York', limit: 4, offset: 1,
  },
  'minute-cumulative-dst-fall': {
    by: 'minute', measures: ['orders', 'runningOrders'],
    filters: [{ field: 'createdAt', operator: 'between', value: ['2025-11-02 01:55:00', '2025-11-02 02:05:00'] }],
    timezone: 'America/New_York',
  },
  'minute-hidden-name-dst-fall': {
    by: 'minute', dimensions: ['_hq_period_order'], measures: ['orders', 'runningOrders'],
    filters: [{ field: 'createdAt', operator: 'between', value: ['2025-11-02 01:55:00', '2025-11-02 02:05:00'] }],
    timezone: 'America/New_York', orderBy: [{ field: 'period', direction: 'desc' }, { field: '_hq_period_order', direction: 'asc' }],
  },
  'relationship-names-needing-quotes': { dimensions: ['all.country', 'Buyer.tier'], measures: ['revenue', 'all.customers'] },
  'relationship-reserved-name-time-measures': { by: 'week', dimensions: ['order.tier'], measures: ['revenue', 'running'], filters: RANGE },
  'relationship-measure-filter-over-sql': { measures: ['netRevenue', 'goldNetRevenue'] },
  'relationship-measure-filter-over-sql-time-measures': { by: 'month', measures: ['goldNetRevenue', 'runningGoldNetRevenue'], filters: RANGE },
  'derived-number-operands': { dimensions: ['status'], measures: ['doubledRevenue'] },
  'relationship-dimension-time-measures': {
    by: 'month', dimensions: ['customer.country'], measures: ['revenue', 'running', 'priorMonth'],
    filters: [{ field: 'createdAt', operator: 'between', value: ['2025-06-01', '2026-04-01'] }],
  },
  'cumulative-by-dimension-kathmandu': {
    by: 'day', dimensions: ['status'], measures: ['running', 'runningOrders'],
    filters: [{ field: 'createdAt', operator: 'between', value: ['2026-02-01', '2026-03-01'] }], timezone: 'Asia/Kathmandu',
  },
  'week-shift-prior-year': { by: 'week', measures: ['revenue', 'priorYear', 'yearOverYear'], filters: RANGE },
  'quarter-shift-prior-year': { by: 'quarter', dimensions: ['region'], measures: ['revenue', 'priorYear'], filters: RANGE },
  'instant-bounds-sub-second': {
    by: 'day', measures: ['revenue', 'rolling', 'monthToDate'],
    filters: [{ field: 'createdAt', operator: 'between', value: ['2026-01-01T00:00:00.500Z', '2026-02-01T05:00:00Z'] }],
    timezone: 'America/Los_Angeles',
  },
  'exclusive-instant-bounds-to-date': {
    by: 'day', measures: ['monthToDate', 'priorMonth'],
    filters: [{ field: 'createdAt', operator: 'gt', value: '2026-02-10T12:00:00Z' }, { field: 'createdAt', operator: 'lt', value: '2026-03-05T00:00:00Z' }],
  },
  'unguarded-division': { dimensions: ['region'], measures: ['unguarded'] },
  // Offset-free bounds inside a DST repeat (01:30 on 2025-11-02 happens twice
  // in New York) or gap (02:30 on 2026-03-08 never happens) read as one
  // instant, the one with the daylight offset, on both engines.
  'local-bound-dst-repeat-point': {
    measures: ['orders'], timezone: 'America/New_York',
    filters: [{ field: 'createdAt', operator: 'between', value: ['2025-11-02 01:30:00', '2025-11-02 01:30:00'] }],
  },
  'local-bound-dst-repeat-range': {
    measures: ['orders'], timezone: 'America/New_York',
    filters: [{ field: 'createdAt', operator: 'gte', value: '2025-11-02 01:20:00' }, { field: 'createdAt', operator: 'lt', value: '2025-11-02 02:30:00' }],
  },
  'local-bound-dst-gap-range': {
    measures: ['orders'], timezone: 'America/New_York',
    filters: [{ field: 'createdAt', operator: 'gte', value: '2026-03-08 02:30:00' }, { field: 'createdAt', operator: 'lt', value: '2026-03-08 04:00:00' }],
  },
  'composite-tokyo-utc-control': { by: 'day', measures: ['monthToDateShareRounded', 'rollingShare'], filters: RANGE },
  'filtered-measures-under-windows': {
    by: 'week', dimensions: ['region'], measures: ['paidRevenue', 'giftOrders'],
    filters: RANGE,
  },
  'guard-window-fanout': { by: 'minute', measures: ['rolling'], filters: [{ field: 'createdAt', operator: 'between', value: ['2026-01-01 00:00:00', '2026-01-01 01:00:00'] }] },
  'guard-result-limit': { by: 'day', measures: ['rolling'], filters: RANGE, limit: 10 },
  'guard-local-result-limit': {
    by: 'hour', measures: ['rolling'], filters: [{ field: 'createdAt', operator: 'between', value: ['2026-01-01 00:00:00', '2026-01-03 00:00:00'] }],
    timezone: 'America/New_York', limit: 48,
  },
};
