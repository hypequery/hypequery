-- sql
SELECT "analytics"."orders"."status" AS "status", COALESCE(SUM("analytics"."orders"."amount_cents"), 0) AS "revenue", COUNT("analytics"."orders"."status") AS "orders" FROM "analytics"."orders" WHERE "analytics"."orders"."tenant_id" = $1 AND ("analytics"."orders"."status" = $2 OR (upper(region_code) = $3 AND "analytics"."orders"."is_gift" = $4)) AND "analytics"."orders"."status" <> $5 AND "analytics"."orders"."created_at" >= (CASE WHEN pg_typeof((SELECT "analytics"."orders"."created_at" FROM "analytics"."orders" LIMIT 0)) = 'date'::regtype THEN CAST($6 AS timestamp) AT TIME ZONE 'UTC' ELSE CAST($6 AS timestamp) AT TIME ZONE 'UTC' END) GROUP BY "analytics"."orders"."status"

-- parameters
["acme","paid","EU",true,"refunded","2026-01-15"]
