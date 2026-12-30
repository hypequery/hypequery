# Testing @hypequery/datasets

Complete user-facing guide to testing datasets, measures, and semantic queries.

## Table of Contents

1. [Quick Start](#quick-start)
2. [Create the client](#create-the-client)
3. [Testing Datasets](#testing-datasets)
4. [Testing Measures](#testing-measures)
5. [Testing Derived Measures](#testing-derived-measures)
6. [Testing with Filters](#testing-with-filters)
7. [Testing Time Graining](#testing-time-graining)
8. [Testing Tenant Isolation](#testing-tenant-isolation)
9. [Troubleshooting](#troubleshooting)

---

## Quick Start

```bash
# Install dependencies
npm install @hypequery/datasets @hypequery/clickhouse

# For ClickHouse backend
npm install @clickhouse/client
```

---

## Create the client

This is the **recommended pattern** for most use cases. The dataset client reuses the same query builder you use for hand-written queries, sharing one connection.

### Setup

```typescript
import { createDatasetClient } from '@hypequery/datasets';
import { createQueryBuilder } from '@hypequery/clickhouse';

const queryBuilder = createQueryBuilder({
  url: 'http://localhost:8123',
  username: 'default',
  password: '',
  database: 'analytics',
});

const analytics = createDatasetClient({ queryBuilder });
```

### Test 1: Execute a Simple Dataset Query

```typescript
import { dataset, dimension, divide, measure, nullIfZero } from '@hypequery/datasets';

const Orders = dataset('orders', {
  source: 'orders',
  dimensions: {
    country: dimension.string(),
    status: dimension.string(),
  },
  measures: {
    revenue: measure.sum('amount'),
    count: measure.count('id'),
    avgOrderValue: measure.derived({
      uses: { revenue: 'revenue', count: 'count' },
      formula: ({ revenue, count }) => divide(revenue, nullIfZero(count)),
      label: 'Average Order Value',
    }),
  },
});

// Execute dataset query
const result = await analytics.execute(Orders, {
  dimensions: ['country'],
  measures: ['revenue', 'count'],
});

console.log('Dataset query result:', result);
// Expected output:
// {
//   data: [
//     { country: 'US', revenue: 50000, count: 120 },
//     { country: 'UK', revenue: 30000, count: 85 }
//   ]
// }
```

---

## Testing Datasets

### Test: Query with Multiple Dimensions

```typescript
const result = await analytics.execute(Orders, {
  dimensions: ['country', 'status'],
  measures: ['revenue', 'count'],
});

console.log('Multi-dimension result:', result);
// Expected:
// {
//   data: [
//     { country: 'US', status: 'completed', revenue: 45000, count: 100 },
//     { country: 'US', status: 'pending', revenue: 5000, count: 20 },
//     { country: 'UK', status: 'completed', revenue: 28000, count: 80 }
//   ]
// }
```

### Test: Query with Order and Limit

```typescript
const result = await analytics.execute(Orders, {
  dimensions: ['country'],
  measures: ['revenue'],
  orderBy: [{ field: 'revenue', direction: 'desc' }],
  limit: 10,
});

console.log('Top 10 countries by revenue:', result.data);
```

### Test: Generate SQL without Executing

```typescript
const sql = analytics.toSQL(Orders, {
  dimensions: ['country'],
  measures: ['revenue'],
});

console.log('Generated SQL:', sql);
// Expected:
// SELECT country, SUM(amount) AS revenue
// FROM orders
// GROUP BY country
```

---

## Testing Measures

### Test: One Total

```typescript
const result = await analytics.execute(Orders, { measures: ['count'] });

console.log('Total order count:', result.data);
// Expected:
// [{ count: 205 }]
```

### Test: Measure with Filters

```typescript
const result = await analytics.execute(Orders, {
  dimensions: ['country'],
  measures: ['revenue'],
  filters: [
    { field: 'status', operator: 'eq', value: 'completed' }
  ],
});

console.log('Completed orders revenue:', result.data);
```

---

## Testing Derived Measures

A derived measure combines other measures of its dataset with a formula, like `avgOrderValue` in the setup above.

```typescript
const result = await analytics.execute(Orders, {
  dimensions: ['country'],
  measures: ['avgOrderValue'],
});

console.log('Average order value by country:', result.data);
// Expected:
// [
//   { country: 'US', avgOrderValue: 416.67 },
//   { country: 'UK', avgOrderValue: 352.94 }
// ]
```

### Test: Inspect Generated SQL for Derived Measures

```typescript
const sql = analytics.toSQL(Orders, {
  dimensions: ['country'],
  measures: ['avgOrderValue'],
});

console.log('Derived measure SQL:', sql);
// Expected: a WITH clause computes the inputs, and the outer SELECT applies the formula
```

---

## Testing with Filters

### Test: Filter Validation

Datasets can define which operators are allowed for each filter:

```typescript
const OrdersWithFilters = dataset('orders', {
  source: 'orders',
  dimensions: {
    country: dimension.string(),
    status: dimension.string(),
    amount: dimension.number(),
  },
  measures: {
    revenue: measure.sum('amount'),
  },
  filters: {
    status: {
      __type: 'filter_definition',
      field: 'status',
      operators: ['eq', 'in'],  // Only allow eq and in
    },
    country: {
      __type: 'filter_definition',
      field: 'country',
      operators: ['eq'],  // Only allow eq
    },
  },
});

// This will work
const validResult = await analytics.execute(OrdersWithFilters, {
  measures: ['revenue'],
  filters: [
    { field: 'status', operator: 'eq', value: 'completed' }
  ],
});

// This will throw an error (operator not allowed)
try {
  await analytics.execute(OrdersWithFilters, {
    measures: ['revenue'],
    filters: [
      { field: 'status', operator: 'like', value: '%complete%' }
    ],
  });
} catch (error) {
  console.error('Expected error:', error.message);
  // Error: Filter "status" does not allow operator "like"
}
```

### Test: Multiple Filters

```typescript
const result = await analytics.execute(Orders, {
  measures: ['revenue'],
  dimensions: ['country'],
  filters: [
    { field: 'status', operator: 'eq', value: 'completed' },
    { field: 'amount', operator: 'gte', value: 100 }
  ],
});

console.log('Filtered revenue:', result.data);
```

---

## Testing Time Graining

Time graining allows you to aggregate measures by time periods.

### Test: Dataset with Time Key

```typescript
const OrdersWithTime = dataset('orders', {
  source: 'orders',
  timeKey: 'created_at',
  dimensions: {
    country: dimension.string(),
  },
  measures: {
    revenue: measure.sum('amount'),
  },
});

// Daily revenue
const dailyResult = await analytics.execute(OrdersWithTime, {
  measures: ['revenue'],
  by: 'day',
  orderBy: [{ field: 'period', direction: 'asc' }],
});

console.log('Daily revenue:', dailyResult.data);
// Expected:
// {
//   data: [
//     { period: '2024-01-01', revenue: 5000 },
//     { period: '2024-01-02', revenue: 7500 },
//     { period: '2024-01-03', revenue: 6200 }
//   ]
// }

// Monthly revenue
const monthlyResult = await analytics.execute(OrdersWithTime, {
  measures: ['revenue'],
  by: 'month',
});

console.log('Monthly revenue:', monthlyResult.data);
// Expected:
// {
//   data: [
//     { period: '2024-01-01', revenue: 150000 },
//     { period: '2024-02-01', revenue: 180000 }
//   ]
// }
```

---

## Testing Tenant Isolation

Multi-tenant applications need to isolate data by tenant.

### Test: Dataset with Tenant Key

```typescript
const TenantOrders = dataset('tenant_orders', {
  source: 'orders',
  tenantKey: 'tenant_id',
  dimensions: {
    country: dimension.string(),
  },
  measures: {
    revenue: measure.sum('amount'),
  },
});

// Execute with tenant context
const result = await analytics.execute(TenantOrders, {
  measures: ['revenue'],
  dimensions: ['country'],
}, {
  tenantId: 'tenant-123',  // ← Runtime tenant isolation
});

console.log('Tenant-scoped revenue:', result.data);

// Check the generated SQL includes tenant filter
const sql = analytics.toSQL(TenantOrders, {
  measures: ['revenue'],
  dimensions: ['country'],
}, {
  tenantId: 'tenant-123',
});

console.log('SQL with tenant filter:', sql);
// Expected to contain: WHERE tenant_id = 'tenant-123'
```

### Test: Validate Tenant Requirements

```typescript
// This will throw an error if dataset has tenantKey but no tenantId provided
try {
  await analytics.execute(TenantOrders, {
  measures: ['revenue'],
    dimensions: ['country'],
  });  // ← Missing tenantId in context
} catch (error) {
  console.error('Expected error:', error.message);
  // Error: Dataset "tenant_orders" requires tenantId in execution context
}
```

### Test: Prevent Manual Tenant Filters

```typescript
const TenantOrdersWithFilter = dataset('tenant_orders', {
  source: 'orders',
  tenantKey: 'tenant_id',
  dimensions: {
    tenantId: dimension.string({ column: 'tenant_id' }),
    country: dimension.string(),
  },
  measures: {
    revenue: measure.sum('amount'),
  },
  filters: {
    tenantId: {
      __type: 'filter_definition',
      field: 'tenantId',
      operators: ['eq'],
    },
  },
});

// When runtime tenant isolation is active, manual tenant filters are rejected
try {
  await analytics.execute(TenantOrders, {
  measures: ['revenue'],
    filters: [
      { field: 'tenantId', operator: 'eq', value: 'tenant-456' }
    ],
  }, {
    tenantId: 'tenant-123',
  });
} catch (error) {
  console.error('Expected error:', error.message);
  // Error: Cannot filter on tenant field "tenantId" when runtime tenant isolation is active
}
```

---

## Troubleshooting

### Issue: "Unknown dimension"

**Problem:**
```
Error: Unknown dimension "country_code". Available: country, status
```

**Solution:** Check that the dimension name matches your dataset definition exactly:
```typescript
const Orders = dataset('orders', {
  dimensions: {
    country: dimension.string(),  // ← Use 'country' in queries
    // NOT country_code
  },
});
```

### Issue: "Cannot filter on tenant field"

**Problem:**
```
Error: Cannot filter on tenant field "tenantId" when runtime tenant isolation is active
```

**Solution:** Don't include tenant field in filters when passing `tenantId` in execution context:
```typescript
// ✗ Wrong
await analytics.execute(Orders, {
  measures: ['revenue'],
  filters: [{ field: 'tenantId', operator: 'eq', value: 'tenant-123' }]
}, { tenantId: 'tenant-123' });

// ✓ Correct
await analytics.execute(Orders, {
  measures: ['revenue'],
  filters: []  // No tenant filter needed
}, { tenantId: 'tenant-123' });  // Tenant injected automatically
```

### Issue: "Filter does not allow operator"

**Problem:**
```
Error: Filter "status" does not allow operator "like"
```

**Solution:** Check your dataset's filter definitions and use only allowed operators:
```typescript
filters: {
  status: {
    __type: 'filter_definition',
    field: 'status',
    operators: ['eq', 'in'],  // ← Only these are allowed
  },
}
```

### Issue: "createDatasetClient requires a queryBuilder"

Pass the query builder the rest of your application uses:

```typescript
const analytics = createDatasetClient({
  queryBuilder: createQueryBuilder({ ... })
});
```

---

## Running Full Test Suite

Create a test file `datasets.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { createDatasetClient } from '@hypequery/datasets';
import { createQueryBuilder } from '@hypequery/clickhouse';
import { dataset, dimension, measure, divide, nullIfZero } from '@hypequery/datasets';

const analytics = createDatasetClient({
  queryBuilder: createQueryBuilder({
    url: process.env.CLICKHOUSE_URL || 'http://localhost:8123',
    username: process.env.CLICKHOUSE_USER || 'default',
    password: process.env.CLICKHOUSE_PASSWORD || '',
    database: process.env.CLICKHOUSE_DATABASE || 'default',
  }),
});

const Orders = dataset('orders', {
  source: 'orders',
  timeKey: 'created_at',
  dimensions: {
    country: dimension.string(),
    status: dimension.string(),
  },
  measures: {
    revenue: measure.sum('amount'),
    count: measure.count('id'),
    avgOrderValue: measure.derived({
      uses: { revenue: 'revenue', count: 'count' },
      formula: ({ revenue, count }) => divide(revenue, nullIfZero(count)),
      label: 'Average Order Value',
    }),
  },
});

describe('Datasets Integration Tests', () => {
  it('executes dataset query', async () => {
    const result = await analytics.execute(Orders, {
      dimensions: ['country'],
      measures: ['revenue'],
      limit: 10,
    });

    expect(result.data).toBeDefined();
    expect(Array.isArray(result.data)).toBe(true);
  });

  it('executes a filtered measure', async () => {
    const result = await analytics.execute(Orders, {
      measures: ['revenue'],
      dimensions: ['country'],
    });

    expect(result.data).toBeDefined();
    expect(result.data.length).toBeGreaterThan(0);
  });

  it('executes a derived measure', async () => {
    const result = await analytics.execute(Orders, {
      dimensions: ['country'],
      measures: ['avgOrderValue'],
    });

    expect(result.data).toBeDefined();
  });

  it('validates filters', () => {
    const validation = analytics.validate(Orders, {
      measures: ['revenue'],
      filters: [
        { field: 'unknown_field', operator: 'eq', value: 'test' }
      ],
    });

    expect(validation.valid).toBe(false);
    expect(validation.errors.length).toBeGreaterThan(0);
  });

  it('generates SQL', () => {
    const sql = analytics.toSQL(Orders, {
      measures: ['revenue'],
      dimensions: ['country'],
    });

    expect(sql).toContain('SELECT');
    expect(sql).toContain('country');
  });
});
```

Run the tests:
```bash
npx vitest run datasets.test.ts
```

---

## Next Steps

1. **Test with real data**: Connect to your ClickHouse instance
2. **Add more datasets**: Define your business entities
3. **Add derived measures**: Build your KPI library
4. **Expose via API**: Use `@hypequery/serve` to create HTTP endpoints
5. **Connect to MCP**: Use `@hypequery/mcp` to expose to AI agents

For HTTP API integration, see `@hypequery/serve` documentation.
For MCP integration, see `@hypequery/mcp` documentation.
