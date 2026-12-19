-- sql
SELECT (date_trunc('week', ((CASE WHEN pg_typeof(analytics.orders.created_at) = 'date'::regtype THEN (analytics.orders.created_at)::timestamp ELSE (analytics.orders.created_at)::timestamptz AT TIME ZONE 'UTC' END)) + INTERVAL '1 day') - INTERVAL '1 day')::date AS "period", analytics.orders.status AS "status", COALESCE(SUM(analytics.orders.amount_cents), 0) AS "revenue" FROM analytics.orders WHERE analytics.orders.tenant_id = $1 GROUP BY (date_trunc('week', ((CASE WHEN pg_typeof(analytics.orders.created_at) = 'date'::regtype THEN (analytics.orders.created_at)::timestamp ELSE (analytics.orders.created_at)::timestamptz AT TIME ZONE 'UTC' END)) + INTERVAL '1 day') - INTERVAL '1 day')::date, analytics.orders.status ORDER BY "period" ASC

-- parameters
["acme"]
