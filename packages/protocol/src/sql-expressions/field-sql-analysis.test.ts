import { describe, expect, it } from 'vitest';
import { analyzeProtocolFieldSql, protocolFieldSqlQualifiers } from './field-sql-analysis.js';
import { validateProtocolSqlExpression } from './validate.js';

const ORDERS = protocolFieldSqlQualifiers('analytics.orders');

describe('RFC 0033 field SQL', () => {
  // Field SQL drawn from the repository's tests, docs, examples and fixtures.
  it.each([
    ['upper(country_code)', ['country_code']],
    ['amount - discount', ['amount', 'discount']],
    ['amount * 1.2', ['orders.amount']],
    ['sum(amount_cents) / 100', ['amount_cents']],
    ['quantity * unit_price', ['quantity', 'unit_price']],
    ["tupleElement(geo, 'city')", ['geo']],
    ["formatDateTime(issued_at, '%Y-%m')", ['issued_at']],
    ["concat(first_name, ' ', last_name)", ['first_name', 'last_name']],
    ["if(billing_interval = 'year', amount / 12, amount)", ['billing_interval', 'amount']],
    ["multiIf(score > 90, 'a', score > 50, 'b', 'c')", ['score']],
    ['toStartOfMonth(created_at)', ['created_at']],
    ['coalesce(discount, 0)', ['discount']],
    ["ifNull(ended_at, toDate('2100-01-01'))", ['ended_at']],
    ["dateDiff('hour', created_at, shipped_at)", ['created_at', 'shipped_at']],
    ["platform IN ('ios', 'android')", ['platform']],
    ["platform NOT IN ('ios', 'android')", ['platform']],
    ['status IS NOT NULL AND NOT is_deleted', ['status', 'is_deleted']],
    ['arrayMap(x -> x * 2, arr)', ['arr']],
    ['arrayFilter((x, y) -> x > y, a, b)', ['a', 'b']],
    ['arrayMap(t -> t.1, pairs)', ['pairs']],
    ['arraySum(arrayMap(x -> x, arr)) + x', ['arr', 'x']],
    ['arrayMap(x -> arrayFilter(y -> y > x, x), nested)', ['nested']],
    ['quantileExact(0.95)(trip_distance)', ['trip_distance']],
    ['uniqMerge(users)', ['users']],
    ['CAST(amount AS Nullable(Decimal(18, 2)))', ['amount']],
    ["amount::Decimal(10, 2) + toDecimal32('1.5', 2)", ['amount']],
    ['EXTRACT(DAY FROM created_at)', ['created_at']],
    ["trim(BOTH ' ' FROM name)", ['name']],
    ["CASE WHEN status = 'paid' THEN amount ELSE 0 END", ['status', 'amount']],
    ['toStartOfInterval(created_at, INTERVAL 15 MINUTE)', ['created_at']],
    ["created_at >= DATE '2026-01-01'", ['created_at']],
    ['sum(amount) OVER (PARTITION BY region ORDER BY created_at DESC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)', ['amount', 'region', 'created_at']],
    ['count(DISTINCT user_id)', ['user_id']],
    ['geo.1', ['geo']],
    ['`orders`.amount', ['amount']],
    ['analytics.orders.amount + orders.tax', ['analytics.orders.amount', 'orders.tax']],
    ['"amount" * 2', ['orders.amount']],
    ["format('{} {}', a, b)", ['a', 'b']],
    ["replaceAll(note, '--', '')", ['note']],
    ['(amount - discount) * 2', ['amount', 'discount']],
  ])('accepts %s', (sql, dependencies) => {
    const analysis = analyzeProtocolFieldSql(sql, { dependencies, qualifiers: ORDERS });
    expect(analysis).toMatchObject({ ok: true });
    expect(validateProtocolSqlExpression({
      kind: 'sql-expression', dialect: 'clickhouse', sql, output: { kind: 'number' }, dependencies,
    }).sql).toBe(sql);
  });

  it.each([
    // The reported cross-tenant read, and the other ways to reach other rows.
    ["if(product IN (SELECT product FROM analytics.orders GROUP BY product HAVING sum(amount) > 1000), 'high', 'low')", ['product'], 'forbidden-keyword', 'SELECT'],
    ["toString((SELECT groupArray((tenant_id, amount)) FROM analytics.orders WHERE tenant_id != ''))", ['tenant_id', 'amount'], 'forbidden-keyword', 'SELECT'],
    ['(WITH 1 AS x SELECT x)', [], 'forbidden-keyword', 'WITH'],
    ['(FROM analytics.orders SELECT sum(amount))', ['amount'], 'forbidden-keyword', 'FROM'],
    ['amount UNION ALL amount', ['amount'], 'forbidden-keyword', 'UNION'],
    ['product IN analytics.orders', ['product'], 'table-reference', 'IN'],
    ['product IN (orders)', ['product', 'orders'], 'table-reference', 'orders'],
    ['product IN ((analytics.orders))', ['product'], 'table-reference', 'analytics'],
    ['position(name IN other)', ['name', 'other'], 'table-reference', 'IN'],
    ["in(product, 'x')", ['product'], 'forbidden-function', 'in'],
    ["dictGet('tenants', 'plan', tenant_id)", ['tenant_id'], 'forbidden-function', 'dictGet'],
    ["`dictGet`('tenants', 'plan', tenant_id)", ['tenant_id'], 'forbidden-function', 'dictGet'],
    ["joinGet('j', 'v', id)", ['id'], 'forbidden-function', 'joinGet'],
    ['arrayJoin(tags)', ['tags'], 'forbidden-function', 'arrayJoin'],
    ['neighbor(amount, -1)', ['amount'], 'forbidden-function', 'neighbor'],
    ["COLUMNS('.*')", [], 'forbidden-function', 'COLUMNS'],
    ['other.amount', ['amount'], 'foreign-qualifier', 'other'],
    ['analytics.users.amount', ['amount'], 'foreign-qualifier', 'analytics.users'],
    ['amount + secret', ['amount'], 'undeclared-column', 'secret'],
    // A lambda parameter is local to its lambda; the same name outside it is a column.
    ['arraySum(arrayMap(secret -> secret, arr)) + secret', ['arr'], 'undeclared-column', 'secret'],
    ['arrayMap((secret, y) -> y, arr, arr2)[1] + secret', ['arr', 'arr2'], 'undeclared-column', 'secret'],
    ['arrayFilter(x -> x > 0, arr) = arrayFilter(y -> x, arr)', ['arr'], 'undeclared-column', 'x'],
    ['orders.*', [], 'undeclared-column', 'orders.*'],
    ["('tenant-A' AS tenant_id)", ['tenant_id'], 'alias', 'AS'],
    ["'tenant-A' tenant_id", ['tenant_id'], 'alias', 'tenant_id'],
    // A leading parenthesis must not switch the alias, coverage or qualifier checks off.
    ["('tenant-A' tenant_id)", ['tenant_id'], 'alias', 'tenant_id'],
    ['(amount + secret)', ['amount'], 'undeclared-column', 'secret'],
    ['(other.amount)', ['amount'], 'foreign-qualifier', 'other'],
    ['((upper(secret)))', ['name'], 'undeclared-column', 'secret'],
    ['if(amount = ?, 1, 0)', ['amount'], 'placeholder', '?'],
    ['amount -- comment', ['amount'], 'comment', undefined],
    ['amount # comment', ['amount'], 'comment', undefined],
    ['1..FROM', [], 'forbidden-keyword', 'FROM'],
    ['1FROM', [], 'invalid-character', undefined],
    ['sum(amount', ['amount'], 'unbalanced-parentheses', undefined],
    ['amount SETTINGS max_threads = 1', ['amount'], 'forbidden-keyword', 'SETTINGS'],
    ['orders.dictGet(1)', [], 'forbidden-function', 'orders.dictGet'],
  ])('refuses %s', (sql, dependencies, reason, detail) => {
    const analysis = analyzeProtocolFieldSql(sql, { dependencies, qualifiers: ORDERS });
    expect(analysis).toMatchObject({ ok: false, reason });
    if (detail !== undefined) expect(analysis).toMatchObject({ detail });
  });

  it('skips coverage without dependencies and the qualifier check without qualifiers', () => {
    expect(analyzeProtocolFieldSql('upper(other.secret)')).toEqual({ ok: true, columns: ['secret'], qualifiers: ['other'], unqualified: [] });
  });

  it.each([
    ['orders.subtotal - orders.discount', []],
    ["CASE WHEN orders.status = 'paid' AND NOT orders.is_gift THEN orders.amount ELSE NULL END", []],
    ["CASE orders.status WHEN 'paid' THEN 1 WHEN 'late' THEN 2 ELSE 0 END", []],
    ["orders.status IS NOT NULL OR orders.note NOT LIKE '%x%'", []],
    ['orders.amount NOT BETWEEN 1 AND 2', []],
    ["orders.status NOT IN ('a', 'b')", []],
    ['toStartOfInterval(orders.created_at, INTERVAL 15 MINUTE)', []],
    ['orders.created_at + INTERVAL 1 DAY > orders.shipped_at AND orders.amount > 0', []],
    ['EXTRACT(DAY FROM orders.created_at)', []],
    ["trim(BOTH ' ' FROM orders.name)", []],
    ["trim(leading 'x' FROM orders.name)", []],
    ['trim(both)', ['both']],
    ['CAST(orders.amount AS Nullable(Int64)) + orders.tax::Int64', []],
    ['arraySum(arrayMap(x -> x * orders.rate, orders.amounts))', []],
    ['count(DISTINCT orders.user_id)', []],
    ['1', []],
    ['orders.subtotal - discount', ['discount']],
    ['`discount` + "tax" + discount', ['discount', 'tax']],
    // Keywords ClickHouse also reads as bare columns.
    ['hour * 2', ['hour']],
    ['orders.amount + hour', ['hour']],
    ['sum(end)', ['end']],
    ['max(interval)', ['interval']],
    ["interval NOT IN ('a')", ['interval']],
    ['max(case)', ['case']],
    ['orders.amount * row', ['row']],
    ['inf', ['inf']],
  ])('lists the unqualified names of %s', (sql, unqualified) => {
    expect(analyzeProtocolFieldSql(sql)).toMatchObject({ ok: true, unqualified });
  });

  it('names the qualifiers of a table and of a SQL source', () => {
    expect(protocolFieldSqlQualifiers('orders')).toEqual(['orders']);
    expect(protocolFieldSqlQualifiers('analytics.orders')).toEqual(['analytics.orders', 'orders']);
    expect(protocolFieldSqlQualifiers({ alias: 'activity' })).toEqual(['activity']);
  });

  it('reports envelope refusals with the RFC 0005 codes', () => {
    const envelope = (sql: string, dependencies: string[]) => () => validateProtocolSqlExpression({
      kind: 'sql-expression', dialect: 'clickhouse', sql, output: { kind: 'string' }, dependencies,
    });
    expect(envelope("if(product IN (SELECT product FROM analytics.orders), 'a', 'b')", ['product']))
      .toThrow(expect.objectContaining({ code: 'HQ_QUERY_IMPLEMENTATION_INVALID_VALUE', path: '$.sql' }));
    expect(envelope('upper(secret)', ['name']))
      .toThrow(expect.objectContaining({ code: 'HQ_QUERY_IMPLEMENTATION_INVALID_REFERENCE', path: '$.dependencies' }));
  });
});
