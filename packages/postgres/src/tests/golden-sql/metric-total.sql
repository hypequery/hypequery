-- sql
SELECT "analytics"."orders"."status" AS "status", SUM("analytics"."orders"."amount_cents") AS "totalRevenue" FROM "analytics"."orders" WHERE "analytics"."orders"."tenant_id" = $1 GROUP BY "analytics"."orders"."status" LIMIT 5
