/**
 * Generated stand-ins for the analytics tables, with the physical column names
 * the oracles read. `--check-sql` runs every oracle over them so a broken
 * oracle fails before a live run, on any ClickHouse and without real data.
 * Values are synthetic; only the SQL is being checked.
 */
export const STAND_INS = {
  events:
    "(SELECT toString(number) AS event_id, toString(number % 97) AS user_id, toString(number % 13) AS tenant_id, toString(number % 300) AS session_id, toString(number % 150) AS anonymous_id, number % 1000 AS duration_ms, toDateTime('2024-10-01') + number * 3600 AS event_time, ['dashboard_viewed', 'export_csv', 'login'][number % 3 + 1] AS event_name, concat('/p', toString(number % 7)) AS page_path, ['US', 'GB', 'DE', 'FR'][number % 4 + 1] AS country, ['mobile', 'desktop', 'tablet'][intDiv(number, 5) % 3 + 1] AS `device.type`, ['chrome', 'safari', 'firefox', 'edge'][intDiv(number, 7) % 4 + 1] AS `device.browser` FROM numbers(20000))",
  subscriptions:
    "(SELECT toString(number) AS subscription_id, toDecimal64(number % 50 + 10, 2) AS mrr, ['active', 'past_due', 'canceled'][number % 3 + 1] AS status, ['starter', 'growth', 'pro'][intDiv(number, 3) % 3 + 1] AS plan, ['USD', 'EUR'][intDiv(number, 9) % 2 + 1] AS currency, toString(number % 13) AS tenant_id FROM numbers(500))",
  invoices:
    "(SELECT toString(number) AS invoice_id, toDecimal64(number % 900 + 100, 2) AS total, toDecimal64(number % 800 + 90, 2) AS subtotal, ['paid', 'open', 'void'][number % 3 + 1] AS status, ['USD', 'EUR'][intDiv(number, 3) % 2 + 1] AS currency, toString(number % 13) AS tenant_id, toDateTime('2024-10-01') + number * 7200 AS issued_at FROM numbers(10000))",
  tenants: "(SELECT toString(number) AS tenant_id FROM numbers(13))",
  users: "(SELECT toString(number) AS user_id FROM numbers(97))",
};

/** `FINAL` can't follow a subquery; the stand-ins hold one version per row anyway. */
export function forStandIns(sql) {
  return sql.replaceAll(" FINAL", "");
}
