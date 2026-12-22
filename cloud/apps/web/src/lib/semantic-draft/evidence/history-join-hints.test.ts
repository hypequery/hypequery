import { beforeEach, expect, it, vi } from "vitest";
import type { SemanticDraft } from "@/lib/semantic-draft/draft/draft-record";
const context = vi.hoisted(() => vi.fn());
vi.mock("@/lib/semantic-draft/evidence/query-history", () => ({
  authorizedHistoryContext: context,
}));
import { authorizedHistoryJoinHints } from "./history-join-hints";
const draft = {
  schema: {
    tables: [
      {
        name: "orders",
        columns: [
          { name: "customer_id", supported: true },
          { name: "hidden", supported: false },
        ],
      },
      { name: "customers", columns: [{ name: "id", supported: true }] },
    ],
  },
} as unknown as SemanticDraft;
beforeEach(() => context.mockReset());
it("returns no candidates without currently authorized history", async () => {
  context.mockResolvedValue(undefined);
  expect(await authorizedHistoryJoinHints("org", draft)).toEqual([]);
  expect(context).toHaveBeenCalledWith("org", draft);
});
it("deduplicates observed joins and proposes both directions without granting acceptance", async () => {
  const join = { left: "orders.customer_id", right: "customers.id" };
  context.mockResolvedValue({ patterns: [{ joins: [join, join] }] });
  const hints = await authorizedHistoryJoinHints("org", draft);
  expect(hints).toEqual([
    {
      child: { table: "orders", column: "customer_id" },
      parent: { table: "customers", column: "id" },
      source: "query-history",
    },
    {
      child: { table: "customers", column: "id" },
      parent: { table: "orders", column: "customer_id" },
      source: "query-history",
    },
  ]);
});
it("discards unknown, unsupported and same-table references", async () => {
  context.mockResolvedValue({
    patterns: [
      {
        joins: [
          { left: "orders.hidden", right: "customers.id" },
          { left: "other.id", right: "customers.id" },
          { left: "orders.customer_id", right: "orders.customer_id" },
        ],
      },
    ],
  });
  expect(await authorizedHistoryJoinHints("org", draft)).toEqual([]);
});
