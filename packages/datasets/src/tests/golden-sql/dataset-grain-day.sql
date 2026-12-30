-- sql
SELECT toDate(toStartOfDay(toDateTime64(analytics.orders.created_at, 9, 'UTC'))) AS `period`, analytics.orders.status AS `status`, SUM(analytics.orders.amount_cents) AS `revenue` FROM analytics.orders WHERE analytics.orders.tenant_id = ? GROUP BY toStartOfDay(toDateTime64(analytics.orders.created_at, 9, 'UTC')), `status` ORDER BY toStartOfDay(toDateTime64(analytics.orders.created_at, 9, 'UTC')) ASC

-- parameters
["acme"]
