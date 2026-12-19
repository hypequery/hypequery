-- sql
SELECT COALESCE(SUM(analytics.orders.amount_cents), 0) AS "revenue" FROM analytics.orders WHERE analytics.orders.tenant_id = $1 AND (CASE WHEN pg_typeof(analytics.orders.created_at) = 'date'::regtype THEN (analytics.orders.created_at)::timestamp ELSE (analytics.orders.created_at)::timestamptz AT TIME ZONE 'UTC' END) >= $2

-- parameters
["acme","2026-01-02 05:00:00"]
