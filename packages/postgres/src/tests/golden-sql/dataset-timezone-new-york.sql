-- sql
SELECT date_trunc('day', (CASE WHEN pg_typeof(analytics.orders.created_at) = 'date'::regtype THEN (analytics.orders.created_at)::timestamp ELSE (analytics.orders.created_at)::timestamptz AT TIME ZONE 'America/New_York' END)) AS "period", COALESCE(SUM(analytics.orders.amount_cents), 0) AS "revenue" FROM analytics.orders WHERE analytics.orders.tenant_id = $1 AND (CASE WHEN pg_typeof(analytics.orders.created_at) = 'date'::regtype THEN (analytics.orders.created_at)::timestamp ELSE (analytics.orders.created_at)::timestamptz AT TIME ZONE 'America/New_York' END) >= $2 GROUP BY date_trunc('day', (CASE WHEN pg_typeof(analytics.orders.created_at) = 'date'::regtype THEN (analytics.orders.created_at)::timestamp ELSE (analytics.orders.created_at)::timestamptz AT TIME ZONE 'America/New_York' END)) ORDER BY "period" ASC

-- parameters
["acme","2026-01-02"]
