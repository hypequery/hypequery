import type { MCPToolExecutor } from "@hypequery/mcp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";

const executorSupports = vi.hoisted(() =>
  vi.fn<(feature: string) => Promise<boolean>>(async () => true),
);
vi.mock("@/lib/execution/executor-capabilities", () => ({ executorSupports }));

import { createMcpGatewayExecutor } from "./discovery";

const SCHEMA = {
  name: "orders",
  measures: [{ name: "revenue" }, { name: "account.mrr" }],
};

function cached(): MCPToolExecutor {
  return {
    listTools: async () => ({ tools: [] }),
    listPrompts: async () => ({ prompts: [] }),
    getPrompt: async () => ({ messages: [] }),
    getManifestHash: () => "hash",
    callTool: async (name: string) =>
      name === "get_dataset_schema"
        ? { content: [{ type: "text", text: JSON.stringify(SCHEMA) }], structuredContent: SCHEMA }
        : {
            content: [{ type: "text", text: "{}" }],
            structuredContent: { datasets: [{ name: "orders", measureCount: 2 }], total: 1 },
          },
  } as unknown as MCPToolExecutor;
}

const SNAPSHOT = {
  activationRevision: "a".repeat(64),
  releaseIdentity: "b".repeat(64),
  deployment: { kind: "hypequery-deployment", version: 3, datasets: [] },
} as unknown as ActiveDeploymentContract;

// Every MCP surface (per-project, /mcp, the customer connector) resolves its
// executor here, so the gate applied here covers them all.
describe("createMcpGatewayExecutor and the executor's features", () => {
  beforeEach(() => executorSupports.mockReset());

  it("hides relationship measures while the executor doesn't run them", async () => {
    executorSupports.mockResolvedValue(false);
    const executor = createMcpGatewayExecutor(SNAPSHOT, { kind: "member" } as never, cached);
    const schema = await executor.callTool("get_dataset_schema", { dataset: "orders" });
    expect(schema.structuredContent).toEqual({ name: "orders", measures: [{ name: "revenue" }] });
    const listing = await executor.callTool("list_datasets", {});
    expect(listing.structuredContent).toMatchObject({ datasets: [{ measureCount: 1 }] });
    expect(executorSupports).toHaveBeenCalledWith("relationship-measures");
  });

  it("offers them once it does", async () => {
    executorSupports.mockResolvedValue(true);
    const executor = createMcpGatewayExecutor(SNAPSHOT, { kind: "member" } as never, cached);
    const schema = await executor.callTool("get_dataset_schema", { dataset: "orders" });
    expect(schema.structuredContent).toEqual(SCHEMA);
  });
});
