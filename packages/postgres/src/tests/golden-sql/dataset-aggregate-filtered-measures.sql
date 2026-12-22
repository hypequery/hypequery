-- sql
SELECT upper(region_code) AS "region", COALESCE(SUM(CASE WHEN ("analytics"."orders"."status" = 'paid''s \ quote') THEN "analytics"."orders"."amount_cents" ELSE 0 END), 0) AS "paidRevenue", COUNT(CASE WHEN ("analytics"."orders"."is_gift" = TRUE) THEN "analytics"."orders"."status" ELSE NULL END) AS "giftOrders", COUNT(CASE WHEN (upper(region_code) IN ('EU', 'US')) THEN "analytics"."orders"."status" ELSE NULL END) AS "regionalOrders", percentile_cont(0.95) WITHIN GROUP (ORDER BY CASE WHEN ("analytics"."orders"."status" = 'paid') THEN "analytics"."orders"."amount_cents" ELSE NULL END) AS "p95Paid" FROM "analytics"."orders" WHERE "analytics"."orders"."tenant_id" = $1 GROUP BY upper(region_code)

-- parameters
["acme"]
