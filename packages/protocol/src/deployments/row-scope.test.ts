import { describe, expect, it } from 'vitest';
import { analyzeProtocolSqlSource } from './sql-source-analysis.js';
import {
  checkProtocolDeploymentContract,
  validateProtocolDeploymentContract,
} from './validate.js';

const REPORTED_SQL = "if(product IN (SELECT product FROM analytics.orders GROUP BY product HAVING sum(amount) > 1000), 'high', 'low')";

function sqlDimension(name: string, sql: string, dependencies: string[]) {
  return {
    name, type: 'string', filterable: true, groupable: true,
    source: { kind: 'sql-expression', dialect: 'clickhouse', sql, output: { kind: 'string' }, dependencies },
  };
}

function contract(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'hypequery-deployment', version: 2,
    datasets: [{
      name: 'orders', source: 'analytics.orders', tenant: { kind: 'required', field: 'tenant_id' },
      dimensions: [sqlDimension('tier', "if(amount > 100, 'high', 'low')", ['amount'])],
      measures: [{ name: 'revenue', aggregation: 'sum', field: 'amount', filters: [] }],
      filters: [], relationships: [],
      ...overrides,
    }],
  };
}

const ACTIVITY = [
  "SELECT tenant_id, user_id, 'signup' AS step, created_at AS occurred_at FROM app.signups",
  'SELECT tenant_id, user_id, name AS step, `timestamp` AS occurred_at FROM app.events',
  "SELECT e.tenant_id AS tenant_id, user_id, 'paid', paid_at FROM app.invoices AS e FINAL WHERE is_deleted = 0",
].join(' UNION ALL ');
const ACTIVITY_TABLES = ['app.signups', 'app.events', 'app.invoices'];

function sqlSourceContract(sql: string, dependencies: string[], tenant: unknown = { kind: 'required', field: 'tenant_id' }) {
  return contract({
    source: {
      kind: 'sql', dialect: 'clickhouse', sql, alias: 'activity', dependencies,
      columns: [{ name: 'tenant_id', type: 'string' }, { name: 'user_id', type: 'string' }],
    },
    tenant,
    dimensions: [{ name: 'user_id', type: 'string', filterable: true, groupable: true, source: { kind: 'column', column: 'user_id' } }],
    measures: [{ name: 'users', aggregation: 'countDistinct', field: 'user_id', filters: [] }],
  });
}

describe('RFC 0033 field SQL in deployment contracts', () => {
  it('accepts row-level field SQL qualified with the dataset source', () => {
    expect(() => validateProtocolDeploymentContract(contract({
      dimensions: [
        sqlDimension('tier', "if(orders.amount > 100, 'high', 'low')", ['amount']),
        sqlDimension('band', "multiIf(analytics.orders.amount > 1000, 'a', 'b')", ['analytics.orders.amount']),
      ],
    }))).not.toThrow();
  });

  it('refuses the reported subquery in a dimension', () => {
    expect(() => validateProtocolDeploymentContract(contract({
      dimensions: [sqlDimension('tier', REPORTED_SQL, ['product'])],
    }))).toThrow(expect.objectContaining({
      code: 'HQ_QUERY_IMPLEMENTATION_INVALID_VALUE',
      path: '$.datasets[0].dimensions[0].source.sql',
    }));
  });

  it('refuses a scalar subquery in a measure and undeclared columns', () => {
    const measure = (sql: string, dependencies: string[]) => ({
      name: 'peek', aggregation: 'max', field: 'amount', filters: [],
      sql: { kind: 'sql-expression', dialect: 'clickhouse', sql, output: { kind: 'string' }, dependencies },
    });
    expect(() => validateProtocolDeploymentContract(contract({
      measures: [measure("toString((SELECT groupArray((tenant_id, amount)) FROM analytics.orders WHERE tenant_id != ''))", ['tenant_id', 'amount'])],
    }))).toThrow(expect.objectContaining({ code: 'HQ_QUERY_IMPLEMENTATION_INVALID_VALUE', path: '$.datasets[0].measures[0].sql.sql' }));
    expect(() => validateProtocolDeploymentContract(contract({
      measures: [measure('max(amount + secret)', ['amount'])],
    }))).toThrow(expect.objectContaining({ code: 'HQ_QUERY_IMPLEMENTATION_INVALID_REFERENCE', path: '$.datasets[0].measures[0].sql.dependencies' }));
  });

  it('refuses a qualifier that is not the dataset source', () => {
    expect(() => validateProtocolDeploymentContract(contract({
      dimensions: [sqlDimension('tier', 'upper(analytics.users.plan)', ['plan'])],
    }))).toThrow(expect.objectContaining({
      code: 'HQ_DEPLOYMENT_INVALID_REFERENCE',
      path: '$.datasets[0].dimensions[0].source.sql',
    }));
    const issues = checkProtocolDeploymentContract(contract({
      dimensions: [sqlDimension('tier', 'upper(users.plan)', ['plan']), sqlDimension('loud', 'upper(other.name)', ['name'])],
    }));
    expect(issues.ok).toBe(false);
    expect(!issues.ok && issues.errors.map(error => error.path)).toEqual([
      '$.datasets[0].dimensions[0].source.sql',
      '$.datasets[0].dimensions[1].source.sql',
    ]);
  });

  it('accepts the SQL source alias as a qualifier', () => {
    expect(() => validateProtocolDeploymentContract({
      ...sqlSourceContract(ACTIVITY, ACTIVITY_TABLES),
      datasets: [{
        ...sqlSourceContract(ACTIVITY, ACTIVITY_TABLES).datasets[0],
        dimensions: [sqlDimension('loud', 'upper(activity.user_id)', ['activity.user_id'])],
      }],
    })).not.toThrow();
  });
});

describe('RFC 0033 tenant-scoped SQL sources', () => {
  it('accepts a UNION ALL that passes the tenant through in every branch', () => {
    expect(analyzeProtocolSqlSource(ACTIVITY, ACTIVITY_TABLES, { scopedColumns: ['tenant_id'] })).toMatchObject({ ok: true });
    expect(() => validateProtocolDeploymentContract(sqlSourceContract(ACTIVITY, ACTIVITY_TABLES))).not.toThrow();
  });

  it.each([
    ['aggregates grouped by the tenant', 'SELECT tenant_id, user_id, count(*) AS n FROM app.events GROUP BY tenant_id, user_id', ['app.events']],
    ['a renamed tenant column', 'SELECT org_id AS tenant_id, user_id FROM app.events', ['app.events']],
    ['ARRAY JOIN, which stays within the row', 'SELECT tenant_id, tag AS user_id FROM app.events ARRAY JOIN tags AS tag', ['app.events']],
    ['EXTRACT … FROM', 'SELECT tenant_id, toString(EXTRACT(YEAR FROM ts)) AS user_id FROM app.events', ['app.events']],
    ['UNION DISTINCT', 'SELECT tenant_id, user_id FROM a UNION DISTINCT SELECT tenant_id, user_id FROM b', ['a', 'b']],
    ['the IN operator over literals', "SELECT tenant_id, user_id FROM app.events WHERE user_id NOT IN ('a', 'b') AND kind IN ('x')", ['app.events']],
    ['multiplication and count(*)', 'SELECT tenant_id, user_id, count(*) * 2 AS n FROM app.events GROUP BY tenant_id, user_id', ['app.events']],
  ])('accepts %s', (_name, sql, tables) => {
    expect(analyzeProtocolSqlSource(sql, tables, { scopedColumns: ['tenant_id'] })).toMatchObject({ ok: true });
  });

  it.each([
    ['a scalar subquery in the projection', 'SELECT tenant_id, amount, (SELECT sum(amount) FROM analytics.orders) AS all_total FROM analytics.orders', ['analytics.orders'], 'scoped-subquery'],
    ['an IN subquery', 'SELECT tenant_id, user_id FROM app.events WHERE user_id NOT IN (SELECT user_id FROM app.blocked)', ['app.events', 'app.blocked'], 'scoped-subquery'],
    ['a CTE', 'WITH r AS (SELECT * FROM app.events) SELECT tenant_id, user_id FROM r', ['app.events'], 'scoped-subquery'],
    ['a derived table', 'SELECT tenant_id, user_id FROM (SELECT tenant_id, user_id FROM app.events)', ['app.events'], 'scoped-subquery'],
    ['a join', 'SELECT a.tenant_id, b.user_id FROM a JOIN b ON a.x = b.x', ['a', 'b'], 'scoped-join'],
    ['a comma join', 'SELECT a.tenant_id, b.user_id FROM a, b', ['a', 'b'], 'scoped-join'],
    ['IN a table', 'SELECT tenant_id, user_id FROM app.events WHERE user_id IN app.blocked', ['app.events', 'app.blocked'], 'scoped-join'],
    ['IN a parenthesized table', 'SELECT tenant_id, user_id FROM app.events WHERE user_id IN (app.blocked)', ['app.events', 'app.blocked'], 'scoped-join'],
    ['a window over every tenant', 'SELECT tenant_id, sum(amount) OVER () AS user_id FROM app.events', ['app.events'], 'scoped-cross-row'],
    ['a global LIMIT', 'SELECT tenant_id, user_id FROM app.events ORDER BY amount DESC LIMIT 10', ['app.events'], 'scoped-cross-row'],
    ['WITH TOTALS', 'SELECT tenant_id, count() AS user_id FROM app.events GROUP BY tenant_id WITH TOTALS', ['app.events'], 'scoped-cross-row'],
    ['neighbor()', 'SELECT tenant_id, neighbor(user_id, 1) AS user_id FROM app.events', ['app.events'], 'scoped-cross-row'],
    ['a quoted neighbor()', 'SELECT tenant_id, `neighbor`(user_id, 1) AS user_id FROM app.events', ['app.events'], 'scoped-cross-row'],
    ['notIn() naming a table', 'SELECT tenant_id, notIn(user_id, app.blocked) AS user_id FROM app.events', ['app.events'], 'scoped-join'],
    ['in() naming a table', 'SELECT tenant_id, user_id FROM app.events WHERE in(user_id, app.blocked)', ['app.events'], 'scoped-join'],
    ['a quoted globalIn()', 'SELECT tenant_id, `globalIn`(user_id, app.blocked) AS user_id FROM app.events', ['app.events'], 'scoped-join'],
    ['* next to the tenant column', 'SELECT *, tenant_id FROM a UNION ALL SELECT *, tenant_id FROM b', ['a', 'b'], 'scoped-projection'],
    ['a qualified star', 'SELECT tenant_id, e.* FROM app.events AS e', ['app.events'], 'scoped-projection'],
    ['a constant tenant', "SELECT 'tenant-A' AS tenant_id, user_id FROM app.events", ['app.events'], 'scoped-projection'],
    ['an implicit alias claiming the tenant', "SELECT 'tenant-A' tenant_id, user_id FROM app.events", ['app.events'], 'scoped-projection'],
    ['an alias shadowing the tenant column', "SELECT 'tenant-A' AS tenant_id, tenant_id AS t2, user_id FROM app.events", ['app.events'], 'scoped-projection'],
    ['a pass-through of an alias', "SELECT 'tenant-A' AS x, x AS tenant_id, user_id FROM app.events", ['app.events'], 'scoped-projection'],
    ['a branch that relabels by position', "SELECT tenant_id, user_id FROM a UNION ALL SELECT 'tenant-A', user_id FROM b", ['a', 'b'], 'scoped-projection'],
    ['a branch with the tenant elsewhere', 'SELECT tenant_id, user_id FROM a UNION ALL SELECT user_id, tenant_id FROM b', ['a', 'b'], 'scoped-projection'],
    ['REPLACE over *', "SELECT *, * REPLACE ('A' AS tenant_id) FROM a", ['a'], 'scoped-projection'],
    ['no tenant column', 'SELECT user_id FROM a', ['a'], 'scoped-projection'],
  ])('refuses %s', (_name, sql, tables, reason) => {
    expect(analyzeProtocolSqlSource(sql, tables)).toMatchObject({ ok: true });
    expect(analyzeProtocolSqlSource(sql, tables, { scopedColumns: ['tenant_id'] })).toMatchObject({ ok: false, reason });
  });

  it('refuses an unscoped SQL source only when the dataset is tenant-scoped', () => {
    const sql = 'SELECT tenant_id, user_id FROM app.events WHERE user_id NOT IN (SELECT user_id FROM app.blocked)';
    const tables = ['app.events', 'app.blocked'];
    expect(() => validateProtocolDeploymentContract(sqlSourceContract(sql, tables)))
      .toThrow(expect.objectContaining({ code: 'HQ_DEPLOYMENT_INVALID_VALUE', path: '$.datasets[0].source.sql' }));
    expect(() => validateProtocolDeploymentContract(sqlSourceContract(sql, tables, { kind: 'not-required' }))).not.toThrow();
  });

  it('treats IN (table) as a table reference for coverage', () => {
    expect(analyzeProtocolSqlSource('SELECT a FROM t WHERE a IN (system.users)', ['t']))
      .toEqual({ ok: false, reason: 'system-table', detail: 'system.users' });
    expect(analyzeProtocolSqlSource('SELECT a FROM t WHERE a IN (u)', ['t']))
      .toEqual({ ok: false, reason: 'undeclared-dependency', detail: 'u' });
    expect(analyzeProtocolSqlSource("SELECT a FROM t WHERE a IN ('x', b)", ['t'])).toMatchObject({ ok: true });
    expect(analyzeProtocolSqlSource('SELECT a FROM t WHERE a IN (NULL)', ['t'])).toMatchObject({ ok: true });
    expect(analyzeProtocolSqlSource('SELECT a FROM t WHERE a IN (TRUE, FALSE)', ['t'])).toMatchObject({ ok: true });
    expect(analyzeProtocolSqlSource('SELECT tenant_id, a FROM t WHERE a IN (NULL)', ['t'], { scopedColumns: ['tenant_id'] }))
      .toMatchObject({ ok: true });
    expect(analyzeProtocolSqlSource('SELECT a FROM t WHERE a IN (`NULL`)', ['t']))
      .toEqual({ ok: false, reason: 'undeclared-dependency', detail: 'NULL' });
  });
});
