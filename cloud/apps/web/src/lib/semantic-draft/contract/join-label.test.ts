import { expect, it } from "vitest";
import { joinLabel } from "./join-label";

// Part of the join ledger's claims, whose hashes are entry ids.
it("writes a join as child → parent", () => {
  expect(
    joinLabel({
      child: { table: "orders", column: "customer_id" },
      parent: { table: "analytics.customers", column: "id" },
    }),
  ).toBe("orders.customer_id → analytics.customers.id");
});
