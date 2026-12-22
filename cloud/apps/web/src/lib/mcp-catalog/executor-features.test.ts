import type { MCPToolExecutor } from "@hypequery/mcp";
import { describe, expect, it, vi } from "vitest";
import { withExecutorFeatures, withoutRelationshipMeasures } from "./executor-features";

const SCHEMA = {
  name: "orders",
  measures: [
    { name: "revenue" },
    { name: "account.account_count", label: "Accounts (account)" },
    { name: "account.mrr" },
  ],
  glossary: [
    { term: "Revenue", meanings: [], alsoCalled: [], fields: ["revenue", "account.mrr"] },
    { term: "Accounts", meanings: [], alsoCalled: [], fields: ["account.account_count"] },
  ],
};

function inner(schema: Record<string, unknown> = SCHEMA): MCPToolExecutor {
  return {
    listTools: vi.fn(async () => ({ tools: [] })),
    listPrompts: vi.fn(async () => ({ prompts: [] })),
    getPrompt: vi.fn(),
    getManifestHash: () => "inner-hash",
    callTool: vi.fn(async (name: string) =>
      name === "get_dataset_schema"
        ? { content: [{ type: "text", text: JSON.stringify(schema) }], structuredContent: schema }
        : {
            content: [{ type: "text", text: "{}" }],
            structuredContent: {
              datasets: [
                { name: "orders", measureCount: 3 },
                { name: "plain", measureCount: 2 },
              ],
              total: 2,
            },
          },
    ),
  } as unknown as MCPToolExecutor;
}

describe("withoutRelationshipMeasures", () => {
  it("drops relationship measures and the glossary fields and terms that name only them", () => {
    expect(withoutRelationshipMeasures(SCHEMA)).toEqual({
      name: "orders",
      measures: [{ name: "revenue" }],
      glossary: [{ term: "Revenue", meanings: [], alsoCalled: [], fields: ["revenue"] }],
    });
  });

  it("drops the glossary when no term is left", () => {
    const schema = {
      measures: [{ name: "account.mrr" }],
      glossary: [{ term: "MRR", fields: ["account.mrr"] }],
    };
    expect(withoutRelationshipMeasures(schema)).toEqual({ measures: [] });
  });

  it("returns a schema without relationship measures unchanged", () => {
    const schema = { measures: [{ name: "revenue" }], glossary: [{ fields: ["revenue"] }] };
    expect(withoutRelationshipMeasures(schema)).toBe(schema);
  });
});

describe("withExecutorFeatures", () => {
  it("leaves the schema alone while the executor runs relationship measures", async () => {
    const executor = withExecutorFeatures(inner(), async () => true);
    const result = await executor.callTool("get_dataset_schema", { dataset: "orders" });
    expect(result.structuredContent).toEqual(SCHEMA);
  });

  it("hides relationship measures, in the text content too, when it doesn't", async () => {
    const executor = withExecutorFeatures(inner(), async () => false);
    const result = await executor.callTool("get_dataset_schema", { dataset: "orders" });
    const expected = withoutRelationshipMeasures(SCHEMA);
    expect(result.structuredContent).toEqual(expected);
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(expected) }]);
  });

  it("never gates query_dataset, and keeps the manifest hash", async () => {
    const supports = vi.fn(async () => false);
    const executor = withExecutorFeatures(inner(), supports);
    await executor.callTool("query_dataset", { dataset: "orders", measures: ["account.mrr"] });
    expect(supports).not.toHaveBeenCalled();
    expect(executor.getManifestHash()).toBe("inner-hash");
  });

  it("counts list_datasets measures the way the gated schema lists them", async () => {
    const schemas: Record<string, Record<string, unknown>> = {
      orders: SCHEMA,
      plain: { name: "plain", measures: [{ name: "a" }, { name: "b" }] },
    };
    const base = inner();
    const callTool = base.callTool as ReturnType<typeof vi.fn>;
    callTool.mockImplementation(async (name: string, args: { dataset?: string }) => {
      if (name !== "get_dataset_schema") return inner().callTool(name, args);
      const schema = schemas[args.dataset ?? ""]!;
      return {
        content: [{ type: "text", text: JSON.stringify(schema) }],
        structuredContent: schema,
      };
    });
    const hidden = await withExecutorFeatures(base, async () => false).callTool(
      "list_datasets",
      {},
    );
    expect(hidden.structuredContent).toEqual({
      datasets: [
        { name: "orders", measureCount: 1 },
        { name: "plain", measureCount: 2 },
      ],
      total: 2,
    });
    expect(hidden.content).toEqual([
      { type: "text", text: JSON.stringify(hidden.structuredContent) },
    ]);
    const shown = await withExecutorFeatures(base, async () => true).callTool("list_datasets", {});
    expect(shown.structuredContent).toMatchObject({
      datasets: [{ measureCount: 3 }, { measureCount: 2 }],
    });
  });
});
