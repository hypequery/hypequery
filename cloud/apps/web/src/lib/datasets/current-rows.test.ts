import { parseProtocolIdentifier } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import {
  currentRowsAnswerNotes,
  currentRowsExplanation,
  EVERY_CUSTOMER_NOTE,
} from "./current-rows";

describe("currentRowsExplanation", () => {
  it("says a replacing dataset reads the latest version of each record", () => {
    expect(
      currentRowsExplanation({
        source: "comment_topics",
        rowResolution: { kind: "final", engine: "replacing" },
      }),
    ).toBe(
      "comment_topics keeps every version of each record. This dataset reads only the latest version, so later corrections replace earlier ones.",
    );
  });

  it("mentions deleted records when the engine has a deleted column", () => {
    expect(
      currentRowsExplanation({
        source: "comment_topics",
        rowResolution: {
          kind: "final",
          engine: "replacing",
          deletedColumn: parseProtocolIdentifier("is_deleted"),
        },
      }),
    ).toMatch(/marked deleted are left out\.$/);
  });

  it.each(["collapsing", "versioned-collapsing"] as const)(
    "says a %s dataset reads what remains after cancellations",
    (engine) => {
      expect(
        currentRowsExplanation({
          source: "balances",
          rowResolution: { kind: "final", engine, signColumn: parseProtocolIdentifier("sign") },
        }),
      ).toMatch(/reads only the records that remain after cancellations\.$/);
    },
  );

  it("is null for datasets that read every stored row, and never names the product", () => {
    expect(currentRowsExplanation({ source: "orders" })).toBeNull();
    const plain = currentRowsExplanation({ source: "orders", rowResolution: { kind: "final" } });
    expect(plain).toContain("current rows");
    expect(plain).not.toMatch(/Cloud/);
  });
});

describe("currentRowsAnswerNotes", () => {
  it("keys a labelled line by dataset name, only for resolved datasets", () => {
    expect(
      currentRowsAnswerNotes([
        {
          name: "topics",
          source: "comment_topics",
          rowResolution: { kind: "final", engine: "replacing" },
        },
        { name: "orders", source: "orders" },
      ]),
    ).toEqual({
      topics:
        "Latest version of each row: comment_topics keeps every version of each record. This dataset reads only the latest version, so later corrections replace earlier ones.",
    });
  });

  it("says an answer over a dataset scoped by customer covers every customer (decision 0022)", () => {
    expect(
      currentRowsAnswerNotes([
        { name: "invoices", source: "invoices", tenant: { kind: "required" } },
        {
          name: "subscriptions",
          source: "subscriptions",
          rowResolution: { kind: "final", engine: "replacing" },
          endpoint: { tenant: { kind: "required" } },
        },
      ]),
    ).toEqual({
      invoices: EVERY_CUSTOMER_NOTE,
      subscriptions: expect.stringMatching(/^Latest version of each row: .* Every customer: /),
    });
  });
});
