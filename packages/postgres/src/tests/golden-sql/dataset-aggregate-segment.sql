-- sql
SELECT upper(region_code) AS "region", COALESCE(SUM("analytics"."orders"."amount_cents"), 0) AS "revenue" FROM "analytics"."orders" WHERE "analytics"."orders"."tenant_id" = $1 AND "analytics"."orders"."status" = $2 GROUP BY upper(region_code)

-- parameters
["acme","paid"]
