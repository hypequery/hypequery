-- sql
SELECT CAST((((date_trunc('week', ((CASE WHEN pg_typeof("analytics"."orders"."created_at") = 'date'::regtype THEN ("analytics"."orders"."created_at")::timestamp AT TIME ZONE 'UTC' ELSE ("analytics"."orders"."created_at")::timestamptz END) AT TIME ZONE 'UTC') + INTERVAL '1 day') - INTERVAL '1 day') AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS date) AS "period", "analytics"."orders"."status" AS "status", COALESCE(SUM("analytics"."orders"."amount_cents"), 0) AS "revenue" FROM "analytics"."orders" WHERE "analytics"."orders"."tenant_id" = $1 GROUP BY ((date_trunc('week', ((CASE WHEN pg_typeof("analytics"."orders"."created_at") = 'date'::regtype THEN ("analytics"."orders"."created_at")::timestamp AT TIME ZONE 'UTC' ELSE ("analytics"."orders"."created_at")::timestamptz END) AT TIME ZONE 'UTC') + INTERVAL '1 day') - INTERVAL '1 day') AT TIME ZONE 'UTC'), "analytics"."orders"."status" ORDER BY "period" ASC

-- parameters
["acme"]
