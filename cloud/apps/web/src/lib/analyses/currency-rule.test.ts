import { describe, expect, it, vi } from "vitest";
vi.mock("@/auth", () => ({ auth: {} }));
vi.mock("@/db", () => ({ db: {}, databaseDriver: "node-postgres" }));
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { embedChatSystemPrompt } from "@/lib/embed-chat/loop";
import { chatSetup } from "@/lib/assistant/prompts";
import type { ChatMode } from "@/lib/assistant/chat-types";
import { datasetShape } from "./run-query";

const deployment = (measures: object[]) =>
  ({
    kind: "hypequery-deployment",
    version: 2,
    datasets: [{ name: "invoices", source: "invoices", dimensions: [], measures }],
  }) as unknown as ProtocolDeploymentContract;

describe("currencies in answers (C1)", () => {
  it("formats a measure with a recorded currency as money, format or not", () => {
    const shape = datasetShape(
      deployment([
        { name: "revenue", aggregation: "sum", currency: "EUR" },
        { name: "mrr", aggregation: "sum", currency: "USD", format: "currency" },
        { name: "churn", aggregation: "avg", currency: "USD", format: "percent" },
        { name: "orders", aggregation: "count" },
      ]),
      "invoices",
    );
    expect(shape?.formats).toEqual({
      revenue: { kind: "currency", currency: "EUR" },
      mrr: { kind: "currency", currency: "USD" },
      churn: { kind: "percent" },
    });
  });

  it("tells every chat that runs queries to split and label mixed currencies", () => {
    const rule = "mixed currencies, not converted";
    expect(embedChatSystemPrompt({ datasets: [] })).toContain(rule);
    const published = chatSetup({
      kind: "published",
      contract: deployment([]),
      ledger: [],
    } as unknown as ChatMode);
    expect(published.system[0]!.text).toContain(rule);
  });
});
