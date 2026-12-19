-- sql
WITH base AS (SELECT "analytics"."orders"."customer_id" AS "customerId", COALESCE(SUM("analytics"."orders"."amount_cents"), 0) AS "revenue", COUNT("analytics"."orders"."status") AS "orders" FROM "analytics"."orders" WHERE "analytics"."orders"."tenant_id" = $1 GROUP BY "analytics"."orders"."customer_id") SELECT "customerId", "revenue", (ROUND(CAST((CAST("revenue" AS double precision) / NULLIF(NULLIF("orders", 0), 0)) AS double precision) * CAST(1e2 AS double precision)) / CAST(1e2 AS double precision)) AS "averageOrderValue" FROM base WHERE "revenue" > $2 AND ((ROUND(CAST((CAST("revenue" AS double precision) / NULLIF(NULLIF("orders", 0), 0)) AS double precision) * CAST(1e2 AS double precision)) / CAST(1e2 AS double precision))) BETWEEN $3 AND $4

-- parameters
["acme",100,10,50]
