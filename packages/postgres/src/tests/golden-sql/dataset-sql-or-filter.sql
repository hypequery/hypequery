-- sql
SELECT COUNT("analytics"."orders"."status") AS "orders", COUNT(CASE WHEN ((orders.status = 'paid' OR orders.is_gift) = TRUE) THEN "analytics"."orders"."customer_id" ELSE NULL END) AS "giftOrPaidOrders" FROM "analytics"."orders" WHERE "analytics"."orders"."tenant_id" = $1 AND (orders.status = 'paid' OR orders.is_gift) = $2

-- parameters
["acme",true]
