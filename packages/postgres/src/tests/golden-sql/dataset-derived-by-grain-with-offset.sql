-- sql
WITH base AS (SELECT date_trunc('month', (CASE WHEN pg_typeof(analytics.orders.created_at) = 'date'::regtype THEN (analytics.orders.created_at)::timestamp ELSE (analytics.orders.created_at)::timestamptz AT TIME ZONE 'UTC' END))::date AS "period", COALESCE(SUM(analytics.orders.amount_cents), 0) AS "revenue", COUNT(analytics.orders.status) AS "orders" FROM analytics.orders WHERE analytics.orders.tenant_id = $1 GROUP BY date_trunc('month', (CASE WHEN pg_typeof(analytics.orders.created_at) = 'date'::regtype THEN (analytics.orders.created_at)::timestamp ELSE (analytics.orders.created_at)::timestamptz AT TIME ZONE 'UTC' END))::date) SELECT "period", CAST(ROUND(CAST((CAST("revenue" AS double precision) / NULLIF("orders", 0)) AS numeric), 2) AS double precision) AS "averageOrderValue" FROM base ORDER BY "period" ASC OFFSET 20

-- parameters
["acme"]
