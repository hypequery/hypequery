-- sql
SELECT "analytics"."orders"."status" AS "status", COUNT("analytics"."orders"."status") AS "orders" FROM "analytics"."orders" WHERE "analytics"."orders"."tenant_id" = $1 AND upper(region_code) NOT LIKE $2 GROUP BY "analytics"."orders"."status"

-- parameters
["acme","E%"]
