-- sql
SELECT upper(orders.region_code) AS "ownRegion", CASE WHEN ("customer"._hq_match IS NOT NULL) THEN "customer"."country_code" ELSE NULL END AS "customer.country", COALESCE(SUM(CASE WHEN orders.is_gift THEN 0 ELSE orders.amount_cents END), 0) AS "netRevenue", COALESCE(SUM(CASE WHEN ((CASE WHEN ("customer"._hq_match IS NOT NULL) THEN "customer"."tier" ELSE NULL END) = 'gold') THEN CASE WHEN orders.is_gift THEN 0 ELSE orders.amount_cents END ELSE 0 END), 0) AS "goldNetRevenue" FROM "analytics"."orders" LEFT JOIN LATERAL (SELECT * FROM (SELECT "country_code", "customer_id", "tenant_id", "tier", 1 AS "_hq_match" FROM "analytics"."customers") AS "customer" WHERE "analytics"."orders"."customer_id" = "customer"."customer_id" AND "customer"."tenant_id" = $1 LIMIT 1) AS "customer" ON TRUE WHERE "analytics"."orders"."tenant_id" = $2 GROUP BY upper(orders.region_code), CASE WHEN ("customer"._hq_match IS NOT NULL) THEN "customer"."country_code" ELSE NULL END

-- parameters
["acme","acme"]
