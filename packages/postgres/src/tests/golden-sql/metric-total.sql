-- sql
SELECT "analytics"."orders"."status" AS "status", COALESCE(SUM("analytics"."orders"."amount_cents"), 0) AS "totalRevenue" FROM "analytics"."orders" WHERE "analytics"."orders"."tenant_id" = $1 GROUP BY "analytics"."orders"."status" LIMIT 5
