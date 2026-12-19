-- sql
SELECT analytics.orders.status AS "status", upper(region_code) AS "region", COALESCE(SUM(analytics.orders.amount_cents), 0) AS "revenue" FROM analytics.orders WHERE analytics.orders.tenant_id = $1 AND analytics.orders.status IN ($2, $3) AND analytics.orders.status LIKE $4 AND (CASE WHEN pg_typeof(analytics.orders.created_at) = 'date'::regtype THEN (analytics.orders.created_at)::timestamp ELSE (analytics.orders.created_at)::timestamptz AT TIME ZONE 'UTC' END) >= $5 GROUP BY analytics.orders.status, upper(region_code) ORDER BY "revenue" DESC NULLS LAST LIMIT 26 OFFSET 50

-- parameters
["acme","paid","shipped","%a%","2026-01-01"]
