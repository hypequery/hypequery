/**
 * Unit tests for dataset-guide prompt
 */

import { describe, it, expect } from 'vitest';
import { datasetGuidePrompt } from './dataset-guide.js';
import { dataset, dimension, divide, measure, nullIfZero } from '@hypequery/datasets';

describe('datasetGuidePrompt', () => {
  it('lists executable measures from a unified dataset registry', () => {
    const orders = dataset('orders', {
      source: 'orders', timeKey: 'createdAt',
      dimensions: { createdAt: dimension.timestamp() },
      measures: {
        revenue: measure.sum('amount'),
        runningRevenue: measure.cumulative('revenue'),
        revenueRatio: measure.derived({
          uses: { current: 'revenue' },
          formula: ({ current }) => divide(current, nullIfZero(current)),
        }),
        growth: measure.derived({
          uses: { running: 'runningRevenue', current: 'revenue' },
          formula: ({ running, current }) => divide(current, nullIfZero(running)),
        }),
      },
    });
    const text = datasetGuidePrompt({ orders }, 'orders').messages[0].content.text;
    expect(text).toContain('- revenue\n');
    expect(text).toContain('- revenueRatio\n');
    expect(text).toContain('- runningRevenue (requires grain and a bounded ISO time range on createdAt)');
    expect(text).toContain('- growth (requires grain and a bounded ISO time range on createdAt)');
  });

  it('lists shifted measures and their bounded time-axis requirement', () => {
    const orders = dataset('orders', { source: 'orders', timeKey: 'createdAt', dimensions: { createdAt: dimension.timestamp() },
      measures: { revenue: measure.sum('amount'), priorRevenue: measure.shift('revenue', { amount: 1, unit: 'year' }) },
    });
    const text = datasetGuidePrompt({ orders }, 'orders').messages[0].content.text;
    expect(text).toContain('- priorRevenue (requires grain and a bounded ISO time range on createdAt)');
    expect(text).toContain('[grains: minute, hour, day, week, month, quarter, year]');
  });

  it('should throw error when specific dataset not found', () => {
    expect(() => datasetGuidePrompt({}, 'nonexistent')).toThrow(
      'Dataset not found: nonexistent'
    );
  });

  it('should generate general guide when no dataset specified', () => {
    const datasets = {
      orders: {},
      customers: {},
      products: {},
    };

    const result = datasetGuidePrompt(datasets);

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].role).toBe('user');
    expect(result.messages[0].content.type).toBe('text');

    const text = result.messages[0].content.text;
    expect(text).toContain('# Hypequery Semantic Layer Guide');
    expect(text).toContain('## Available Datasets');
    expect(text).toContain('- orders');
    expect(text).toContain('- customers');
    expect(text).toContain('- products');
    expect(text).toContain('## How to Query');
    expect(text).toContain('list_datasets');
    expect(text).toContain('get_dataset_schema');
    expect(text).toContain('query_dataset');
    expect(text).toContain('## Filter Operators');
    expect(text).toContain('## Time Grains');
  });

  it('should generate dataset-specific guide', () => {
    const datasets = {
      orders: {
        dimensions: {
          customerId: {},
          region: {},
          status: {},
        },
        measures: {
          revenue: {},
          count: {},
          avgOrderValue: {},
        },
      },
    };

    const result = datasetGuidePrompt(datasets, 'orders');

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].role).toBe('user');

    const text = result.messages[0].content.text;
    expect(text).toContain('# Querying the orders dataset');
    expect(text).toContain('## Available Dimensions');
    expect(text).toContain('- customerId');
    expect(text).toContain('- region');
    expect(text).toContain('- status');
    expect(text).toContain('## Available Measures');
    expect(text).toContain('- revenue');
    expect(text).toContain('- count');
    expect(text).toContain('- avgOrderValue');
    expect(text).toContain('## Example Queries');
    expect(text).toContain('## Tips');
  });

  it('should handle dataset with no dimensions or measures', () => {
    const datasets = {
      empty: {},
    };

    const result = datasetGuidePrompt(datasets, 'empty');
    const text = result.messages[0].content.text;

    expect(text).toContain('# Querying the empty dataset');
    expect(text).toContain('## Available Dimensions');
    expect(text).toContain('## Available Measures');
  });

  it('should handle dataset with only dimensions', () => {
    const datasets = {
      customers: {
        dimensions: {
          id: {},
          name: {},
          email: {},
        },
      },
    };

    const result = datasetGuidePrompt(datasets, 'customers');
    const text = result.messages[0].content.text;

    expect(text).toContain('- id');
    expect(text).toContain('- name');
    expect(text).toContain('- email');
    expect(text).toContain('## Available Measures');
  });

  it('should handle dataset with only measures', () => {
    const datasets = {
      analytics: {
        measures: {
          totalUsers: {},
          activeUsers: {},
          churnRate: {},
        },
      },
    };

    const result = datasetGuidePrompt(datasets, 'analytics');
    const text = result.messages[0].content.text;

    expect(text).toContain('## Available Dimensions');
    expect(text).toContain('## Available Measures');
    expect(text).toContain('- totalUsers');
    expect(text).toContain('- activeUsers');
    expect(text).toContain('- churnRate');
  });

  it('should include example queries using actual dimension and measure names', () => {
    const datasets = {
      sales: {
        dimensions: {
          territory: {},
          product: {},
        },
        measures: {
          totalSales: {},
          unitsSold: {},
        },
      },
    };

    const result = datasetGuidePrompt(datasets, 'sales');
    const text = result.messages[0].content.text;

    expect(text).toContain('### One measure');
    expect(text).toContain('"totalSales"');
    expect(text).toContain('### Grouped by dimension');
    expect(text).toContain('"territory"');
    expect(text).toContain('### With filters');
    expect(text).toContain('where product =');
  });

  it('should use fallback names when dimensions or measures are empty', () => {
    const datasets = {
      minimal: {
        dimensions: {},
        measures: {},
      },
    };

    const result = datasetGuidePrompt(datasets, 'minimal');
    const text = result.messages[0].content.text;

    // Should use fallback examples like 'revenue', 'region', 'status'
    expect(text).toContain('revenue');
    expect(text).toContain('region');
  });

  it('should list all available datasets in general guide', () => {
    const datasets = {
      orders: {},
      customers: {},
      products: {},
      shipments: {},
      returns: {},
    };

    const result = datasetGuidePrompt(datasets);
    const text = result.messages[0].content.text;

    expect(text).toContain('- orders');
    expect(text).toContain('- customers');
    expect(text).toContain('- products');
    expect(text).toContain('- shipments');
    expect(text).toContain('- returns');
  });

  it('should include all filter operators in general guide', () => {
    const datasets = { test: {} };

    const result = datasetGuidePrompt(datasets);
    const text = result.messages[0].content.text;

    expect(text).toContain('`eq`: Equal to');
    expect(text).toContain('`neq`: Not equal to');
    expect(text).toContain('`gt`: Greater than');
    expect(text).toContain('`gte`: Greater than or equal to');
    expect(text).toContain('`lt`: Less than');
    expect(text).toContain('`lte`: Less than or equal to');
    expect(text).toContain('`in`: In list');
    expect(text).toContain('`notIn`: Not in list');
    expect(text).toContain('`between`: Between two values');
    expect(text).toContain('`like`: Pattern match');
    expect(text).toContain('`isNull` / `isNotNull`: Field is (not) NULL; omit `value`');
  });

  it('should include all time grains in general guide', () => {
    const datasets = { test: {} };

    const result = datasetGuidePrompt(datasets);
    const text = result.messages[0].content.text;

    expect(text).toContain('`day`: Daily aggregation');
    expect(text).toContain('`week`: Weekly aggregation');
    expect(text).toContain('`month`: Monthly aggregation');
    expect(text).toContain('`quarter`: Quarterly aggregation');
    expect(text).toContain('`year`: Yearly aggregation');
  });

  it('should include example workflow in general guide', () => {
    const datasets = { orders: {} };

    const result = datasetGuidePrompt(datasets);
    const text = result.messages[0].content.text;

    expect(text).toContain('## Example Workflow');
    expect(text).toContain('list_datasets()');
    expect(text).toContain('get_dataset_schema({ dataset: "orders" })');
  });

  it('should format prompt message structure correctly', () => {
    const datasets = { test: {} };

    const result = datasetGuidePrompt(datasets);

    expect(result).toHaveProperty('messages');
    expect(Array.isArray(result.messages)).toBe(true);
    expect(result.messages[0]).toMatchObject({
      role: 'user',
      content: {
        type: 'text',
        text: expect.any(String),
      },
    });
  });
});
