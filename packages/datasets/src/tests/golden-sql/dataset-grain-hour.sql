-- sql
SELECT replaceRegexpOne(formatDateTime(toStartOfHour(toDateTime64(analytics.orders.created_at, 9, 'UTC')), '%FT%T%z'), '(T.{11})', '\\1:') AS `period`, analytics.orders.status AS `status`, SUM(analytics.orders.amount_cents) AS `revenue` FROM analytics.orders WHERE analytics.orders.tenant_id = ? GROUP BY toStartOfHour(toDateTime64(analytics.orders.created_at, 9, 'UTC')), `status` ORDER BY toStartOfHour(toDateTime64(analytics.orders.created_at, 9, 'UTC')) ASC

-- parameters
["acme"]
