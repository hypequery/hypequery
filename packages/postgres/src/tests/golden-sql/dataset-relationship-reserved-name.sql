-- sql
SELECT CASE WHEN ("order"._hq_match IS NOT NULL) THEN "order"."country_code" ELSE NULL END AS "order.country", COALESCE(SUM("analytics"."orders"."amount_cents"), 0) AS "revenue", COUNT(DISTINCT CASE WHEN ("order"._hq_match IS NOT NULL) THEN "order"."customer_id" ELSE NULL END) AS "order.customers" FROM "analytics"."orders" LEFT JOIN LATERAL (SELECT * FROM (SELECT "country_code", "customer_id", "tenant_id", "tier", 1 AS "_hq_match" FROM "analytics"."customers") AS "order" WHERE "analytics"."orders"."customer_id" = "order"."customer_id" AND "order"."tenant_id" = $1 LIMIT 1) AS "order" ON TRUE WHERE "analytics"."orders"."tenant_id" = $2 AND (CASE WHEN ("order"._hq_match IS NOT NULL) THEN "order"."tier" ELSE NULL END) = $3 GROUP BY CASE WHEN ("order"._hq_match IS NOT NULL) THEN "order"."country_code" ELSE NULL END ORDER BY CASE WHEN ("order"._hq_match IS NOT NULL) THEN "order"."country_code" ELSE NULL END ASC

-- parameters
["acme","acme","gold"]
