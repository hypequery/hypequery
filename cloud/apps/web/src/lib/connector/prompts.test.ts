import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/assistant/tools", async (original) => ({
  ...(await original<typeof import("@/lib/assistant/tools")>()),
  runTool: vi.fn(),
}));

import { OPERATIONS } from "@/lib/operations/registry";
import { draftMcpTool, draftToolSpecs } from "./draft-tools";
import { CONNECTOR_INSTRUCTIONS } from "./instructions";
import { connectorPrompts, getConnectorPrompt } from "./prompts";
import { ALWAYS_LOAD_META, CORE_TOOLS, CONNECTOR_SCOPES, connectorTools } from "./tools";

const ALL_SCOPES = [...CONNECTOR_SCOPES];

const textOf = (name: string, args: Record<string, string> = {}) => {
  const content = getConnectorPrompt(ALL_SCOPES, name, args).messages[0]!.content;
  return content.type === "text" ? content.text : "";
};
const promptText = (args: Record<string, string> = {}) => textOf("onboard", args);
const names = (scopes: Parameters<typeof connectorPrompts>[0]) =>
  connectorPrompts(scopes).prompts.map((prompt) => prompt.name);

describe("connector prompts", () => {
  it("offers each prompt only to a grant whose scopes can carry it out", () => {
    expect(names(["manage:read", "manage:write"])).toEqual([]);
    expect(names(["data:read"])).toEqual(["ask", "explain"]);
    expect(names(["build"])).toEqual(["onboard"]);
    // Everyday first, setup last: the order a client lists its commands in.
    expect(names(ALL_SCOPES)).toEqual(["ask", "explain", "onboard"]);

    expect(() => getConnectorPrompt(["manage:write"], "onboard")).toThrow("Unknown prompt");
    expect(() => getConnectorPrompt(["build"], "ask")).toThrow("Unknown prompt");
    expect(() => getConnectorPrompt(ALL_SCOPES, "nope")).toThrow("Unknown prompt");
  });

  it("takes at most one argument, an optional project slug", () => {
    // Claude Code splits a command's arguments on whitespace and assigns them
    // by position, so free text would arrive as its first word.
    for (const prompt of connectorPrompts(ALL_SCOPES).prompts) {
      expect(prompt.arguments).toEqual([
        expect.objectContaining({ name: "project", required: false }),
      ]);
      expect(prompt.title).toBeTruthy();
      expect(prompt.description).toBeTruthy();
    }
  });

  it.each(["ask", "explain"])("%s uses a given project, and finds one otherwise", (name) => {
    expect(textOf(name, { project: "analytics" })).toContain("Use the project `analytics`.");
    expect(textOf(name, { project: "analytics" })).not.toContain("projects_list");
    expect(textOf(name)).toContain("Start with projects_list.");
  });

  it("ask reads the schema before it queries, and says where a number came from", () => {
    const text = textOf("ask");
    const order = ["list_datasets", "get_dataset_schema", "query_dataset"].map((tool) =>
      text.indexOf(tool),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).toContain("the dataset, the measures, the filters and the time range");
    expect(text).toContain("don't report the gap as zero");
  });

  it("explain describes the model without running queries", () => {
    const text = textOf("explain");
    expect(text).toContain("get_dataset_schema");
    expect(text).not.toContain("query_dataset");
    expect(text).toContain("Don't run queries unless I ask for numbers.");
  });
});

describe("onboard prompt", () => {
  it("uses the project it is given, and still honours a goal a client passes", () => {
    const text = promptText({ project: "analytics", goal: "revenue and churn" });
    expect(text).toContain("`analytics`");
    expect(text).toContain("revenue and churn");
    expect(text).not.toContain("projects_create");
    expect(promptText()).toContain("Ask me what I want to answer first.");
  });

  it("signs the CLI in to this instance, and never names plain `npx hypequery`", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://analytics.example.com");
    try {
      expect(promptText()).toContain("login --cloud-url https://analytics.example.com");
    } finally {
      vi.unstubAllEnvs();
    }
    expect(promptText() + CONNECTOR_INSTRUCTIONS).not.toMatch(/npx hypequery (?!is|`)\w/);
  });

  it("names only tools the connector offers", () => {
    const names = new Set(
      connectorTools(OPERATIONS, draftToolSpecs().map(draftMcpTool)).map((tool) => tool.tool.name),
    );
    const mentioned = [promptText(), textOf("ask"), textOf("explain"), CONNECTOR_INSTRUCTIONS]
      .join("\n")
      .match(/\b[a-z]+(?:_[a-z]+)+\b/g)!
      .filter((word) => !["read_only"].includes(word));
    expect(mentioned.filter((name) => !names.has(name))).toEqual([]);
  });
});

describe("tools loaded with the session", () => {
  const tools = connectorTools(OPERATIONS, draftToolSpecs().map(draftMcpTool));

  it("marks the tools a data question needs, and no others", () => {
    const upfront = tools
      .filter((entry) => entry.tool._meta?.["anthropic/alwaysLoad"] === true)
      .map((entry) => entry.tool.name);
    expect(upfront.sort()).toEqual([...CORE_TOOLS].sort());
    expect(ALWAYS_LOAD_META).toEqual({ "anthropic/alwaysLoad": true });
  });

  it("keeps each of their descriptions within what a client shows up front", () => {
    // Claude Code cuts a tool loaded up front at 4,096 characters.
    for (const entry of tools.filter((tool) =>
      (CORE_TOOLS as readonly string[]).includes(tool.tool.name),
    )) {
      expect(entry.tool.description!.length, entry.tool.name).toBeLessThanOrEqual(4096);
    }
  });
});

describe("database credentials", () => {
  it("never reach the connector", () => {
    const names = connectorTools(OPERATIONS).map((tool) => tool.tool.name);
    expect(names).not.toContain("connections_save");
    expect(names).toContain("connections_test");
  });
});
