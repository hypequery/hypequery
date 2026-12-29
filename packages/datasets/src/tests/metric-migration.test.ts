/**
 * The replacements in "Move to dataset measures" (docs/datasets/metrics) must
 * return what the standalone metric returned. Same SQL means same rows.
 */
import { describe, expect, it } from 'vitest';
import { createQueryBuilder } from '../../../clickhouse/src/index.js';
import { createDatasetClient } from '../executor.js';
import { dataset } from '../dataset.js';
import { dimension } from '../field.js';
import { divide, nullIfZero } from '../formulas.js';
import { eq } from '../query-helpers.js';
import { measure } from '../measure.js';

const Orders = dataset('orders', {
  source: 'orders',
  timeKey: 'createdAt',
  dimensions: {
    country: dimension.string(),
    status: dimension.string(),
    amount: dimension.number(),
    createdAt: dimension.timestamp({ column: 'created_at' }),
  },
  measures: {
    revenue: measure.sum('amount'),
    orderCount: measure.count('amount'),
    averageOrderValue: measure.derived({
      uses: { revenue: 'revenue', orderCount: 'orderCount' },
      formula: ({ revenue, orderCount }) => divide(revenue, nullIfZero(orderCount)),
    }),
  },
});

const revenue = Orders.metric('revenue', { measure: 'revenue' });
const orderCount = Orders.metric('orderCount', { measure: 'orderCount' });
const averageOrderValue = Orders.metric('averageOrderValue', {
  uses: { revenue, orderCount },
  formula: inputs => divide(inputs.revenue, nullIfZero(inputs.orderCount)),
});

const db = createQueryBuilder({ adapter: { name: 'test', query: async () => [] } });
const client = createDatasetClient({ queryBuilder: db });
const query = {
  dimensions: ['country' as const],
  filters: [eq('status', 'completed')],
  limit: 10,
};

describe('replacing a standalone metric with a dataset measure', () => {
  it('sends the same SQL for a base metric', () => {
    expect(client.toSQL(Orders, { ...query, measures: ['revenue'], orderBy: [{ field: 'revenue', direction: 'desc' }] }))
      .toBe(client.toSQL(revenue, { ...query, orderBy: [{ field: 'revenue', direction: 'desc' }] }));
  });

  it('sends the same SQL for a derived metric', () => {
    expect(client.toSQL(Orders, { ...query, measures: ['averageOrderValue'] }))
      .toBe(client.toSQL(averageOrderValue, query));
  });

  it('sends the same SQL for metric.by(grain) as for by: grain', () => {
    expect(client.toSQL(Orders, { ...query, measures: ['revenue'], by: 'month' }))
      .toBe(client.toSQL(revenue.by('month'), query));
  });
});
