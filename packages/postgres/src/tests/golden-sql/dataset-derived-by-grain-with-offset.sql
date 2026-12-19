-- sql
WITH base AS (SELECT CAST((date_trunc('month', (CASE WHEN pg_typeof("analytics"."orders"."created_at") = 'date'::regtype THEN ("analytics"."orders"."created_at")::timestamp AT TIME ZONE 'UTC' ELSE ("analytics"."orders"."created_at")::timestamptz END), 'UTC') AT TIME ZONE 'UTC') AS date) AS "period", SUM("analytics"."orders"."amount_cents") AS "revenue", COUNT("analytics"."orders"."status") AS "orders" FROM "analytics"."orders" WHERE "analytics"."orders"."tenant_id" = $1 GROUP BY date_trunc('month', (CASE WHEN pg_typeof("analytics"."orders"."created_at") = 'date'::regtype THEN ("analytics"."orders"."created_at")::timestamp AT TIME ZONE 'UTC' ELSE ("analytics"."orders"."created_at")::timestamptz END), 'UTC')) SELECT "period", (ROUND(CAST((CAST("revenue" AS double precision) / NULLIF(NULLIF("orders", 0), 0)) AS double precision) * CAST(1e2 AS double precision)) / CAST(1e2 AS double precision)) AS "averageOrderValue" FROM base ORDER BY "period" ASC OFFSET 20

-- parameters
["acme"]
