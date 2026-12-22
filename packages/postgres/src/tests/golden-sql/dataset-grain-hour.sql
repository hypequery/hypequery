-- sql
SELECT (date_trunc('hour', (CASE WHEN pg_typeof("analytics"."orders"."created_at") = 'date'::regtype THEN ("analytics"."orders"."created_at")::timestamp AT TIME ZONE 'UTC' ELSE ("analytics"."orders"."created_at")::timestamptz END), 'UTC') AT TIME ZONE 'UTC') AS "period", "analytics"."orders"."status" AS "status", COALESCE(SUM("analytics"."orders"."amount_cents"), 0) AS "revenue" FROM "analytics"."orders" WHERE "analytics"."orders"."tenant_id" = $1 GROUP BY date_trunc('hour', (CASE WHEN pg_typeof("analytics"."orders"."created_at") = 'date'::regtype THEN ("analytics"."orders"."created_at")::timestamp AT TIME ZONE 'UTC' ELSE ("analytics"."orders"."created_at")::timestamptz END), 'UTC'), "analytics"."orders"."status" ORDER BY date_trunc('hour', (CASE WHEN pg_typeof("analytics"."orders"."created_at") = 'date'::regtype THEN ("analytics"."orders"."created_at")::timestamp AT TIME ZONE 'UTC' ELSE ("analytics"."orders"."created_at")::timestamptz END), 'UTC') ASC

-- parameters
["acme"]
