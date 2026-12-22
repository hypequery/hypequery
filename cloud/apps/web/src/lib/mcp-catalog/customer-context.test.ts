import { buildProtocolDatasetContract, dataset, dimension, measure } from "@hypequery/datasets";
import type { MCPToolExecutor } from "@hypequery/mcp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { composeCustomerContext } from "@/lib/customer-context/prompt";
import { CUSTOMER_CONTEXT_FIELD, withCustomerContext } from "./customer-context";
import { createAuthorizedDiscoveryExecutor } from "./discovery";

const Orders = dataset("orders", {
  source: "analytics.orders",
  dimensions: { status: dimension.string() },
  measures: { revenue: measure.sum("status") },
});

function catalog(): MCPToolExecutor {
  const contract = {
    ...buildProtocolDatasetContract(
      Orders as never,
      {
        endpoint: {
          path: "/api/datasets/orders/query",
          access: { kind: "authenticated", roles: [], scopes: [] },
          tenant: { kind: "not-required" },
        },
      } as never,
    ),
  };
  delete (contract as { metrics?: unknown }).metrics;
  return createAuthorizedDiscoveryExecutor(
    {
      activationRevision: "a".repeat(64),
      releaseIdentity: "b".repeat(64),
      deployment: { kind: "hypequery-deployment", version: 2, datasets: [contract] } as never,
    },
    { principal: { subject: "end-user", roles: [], scopes: [] }, tenantId: "tenant-a" },
  );
}

const TEXT = composeCustomerContext({
  allCustomers: "Weeks start Monday.",
  customer: "FY ends June.",
});

afterEach(() => vi.restoreAllMocks());

describe("composeCustomerContext", () => {
  it("labels the layers widest first, as embedded chat's block does", () => {
    expect(TEXT).toBe("All customers:\nWeeks start Monday.\n\nThis customer:\nFY ends June.");
  });

  it("is undefined when neither layer has a note", () => {
    expect(composeCustomerContext(undefined)).toBeUndefined();
    expect(composeCustomerContext({ allCustomers: null, customer: "" })).toBeUndefined();
  });

  it("carries one layer alone, without the other's label", () => {
    expect(composeCustomerContext({ allCustomers: null, customer: "Only" })).toBe(
      "This customer:\nOnly",
    );
    expect(composeCustomerContext({ allCustomers: "Only", customer: null })).toBe(
      "All customers:\nOnly",
    );
  });
});

describe("withCustomerContext", () => {
  it("adds customerContext to list_datasets, in structured content and text alike", async () => {
    const result = await withCustomerContext(catalog(), async () => TEXT).callTool(
      "list_datasets",
      {},
    );

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      datasets: [{ name: "orders" }],
      total: 1,
      [CUSTOMER_CONTEXT_FIELD]: TEXT,
    });
    const content = result.content as { type: string; text: string }[];
    expect(JSON.parse(content[0]!.text)).toEqual(result.structuredContent);
  });

  it("returns the catalog's own result when there are no notes", async () => {
    const inner = catalog();
    const plain = await inner.callTool("list_datasets", {});
    const wrapped = await withCustomerContext(inner, async () => undefined).callTool(
      "list_datasets",
      {},
    );
    expect(wrapped).toEqual(plain);
    expect(wrapped.structuredContent).not.toHaveProperty(CUSTOMER_CONTEXT_FIELD);
  });

  it("reads the notes once per request, and only for list_datasets", async () => {
    const load = vi.fn(async () => TEXT);
    const executor = withCustomerContext(catalog(), load);

    await executor.callTool("get_dataset_schema", { dataset: "orders" });
    expect(load).not.toHaveBeenCalled();
    await executor.callTool("list_datasets", {});
    await executor.callTool("list_datasets", {});
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("serves the list without notes when they can't be read, and logs nothing of them", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await withCustomerContext(catalog(), async () => {
      throw new Error("connection refused reading note 'secret about B'");
    }).callTool("list_datasets", {});

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).not.toHaveProperty(CUSTOMER_CONTEXT_FIELD);
    expect(JSON.stringify(result)).not.toContain("secret about B");
    expect(JSON.stringify(logged.mock.calls)).not.toContain("secret about B");
    expect(logged).toHaveBeenCalledWith("MCP customer context unavailable.", {
      code: "HQ_CLOUD_MCP_CUSTOMER_CONTEXT_UNAVAILABLE",
      name: "Error",
    });
  });

  it("leaves an error result alone", async () => {
    const failing = {
      ...catalog(),
      callTool: async () => ({
        isError: true,
        content: [{ type: "text", text: "Error" }],
        structuredContent: { error: { code: "MCP_EXECUTION_FAILED" } },
      }),
    } as unknown as MCPToolExecutor;
    const load = vi.fn(async () => TEXT);
    const result = await withCustomerContext(failing, load).callTool("list_datasets", {});
    expect(JSON.stringify(result)).not.toContain("FY ends June");
    expect(load).not.toHaveBeenCalled();
  });

  it("adds customerContext to list_datasets' success schema only", async () => {
    const inner = catalog();
    const executor = withCustomerContext(inner, async () => TEXT);
    const { tools } = await executor.listTools();
    const before = (await inner.listTools()).tools;

    const branches = (name: string, list: typeof tools) =>
      (
        list.find((tool) => tool.name === name)!.outputSchema as unknown as {
          oneOf: Record<string, unknown>[];
        }
      ).oneOf;
    const [success, error] = branches("list_datasets", tools);
    expect(success).toMatchObject({
      additionalProperties: false,
      properties: { datasets: expect.anything(), customerContext: { type: "string" } },
    });
    expect(error).toEqual(branches("list_datasets", before)[1]);
    expect(tools.filter((tool) => tool.name !== "list_datasets")).toEqual(
      before.filter((tool) => tool.name !== "list_datasets"),
    );
    expect(executor.getManifestHash()).not.toBe(inner.getManifestHash());
  });
});
