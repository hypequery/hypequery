import { describe, expect, it } from "vitest";

import {
  GET_BUSINESS_CONTEXT_TOOL,
  coreBusinessContextTool,
} from "@/lib/mcp-catalog/business-context";
import { DATA_TOOL_TITLES } from "@/lib/mcp/tool-annotations";
import {
  BUSINESS_CONTEXT_DESCRIPTION,
  BUSINESS_CONTEXT_TOOL,
  DATA_TOOLS,
  PROJECT_NOTE,
  connectorTools,
} from "./tools";

describe("the member connector's get_business_context", () => {
  const listed = () =>
    connectorTools([]).find((entry) => entry.tool.name === BUSINESS_CONTEXT_TOOL)!;

  it("is listed, as a data tool that takes a project", () => {
    const entry = listed();
    expect(entry).toMatchObject({ kind: "data", dataTool: BUSINESS_CONTEXT_TOOL });
    expect(entry.tool.inputSchema).toMatchObject({
      properties: { project: expect.any(Object) },
      required: ["project"],
    });
  });

  it("is Core's tool, with the project argument every connector data tool has", async () => {
    const core = await coreBusinessContextTool();
    expect(BUSINESS_CONTEXT_TOOL).toBe(GET_BUSINESS_CONTEXT_TOOL);
    expect(BUSINESS_CONTEXT_DESCRIPTION).toBe(core.description);
    expect(listed().tool.description).toBe(`${core.description}${PROJECT_NOTE}`);
    expect(DATA_TOOL_TITLES[BUSINESS_CONTEXT_TOOL]).toBe(core.title);
    expect(listed().tool.annotations).toMatchObject({
      readOnlyHint: core.annotations?.readOnlyHint,
      destructiveHint: core.annotations?.destructiveHint,
      idempotentHint: core.annotations?.idempotentHint,
    });
  });

  it("is not among the data tools a customer's connector lists (decision 0024 §1)", () => {
    expect(DATA_TOOLS).not.toContain(BUSINESS_CONTEXT_TOOL);
  });
});
