import { describe, expect, it } from "vitest";
import { SEMANTIC_DRAFT_TOOLS } from "./tool-schemas";
import { TOOL_INPUTS, type SemanticDraftToolName } from "./tool-inputs";

/*
 * The draft tools' JSON schemas are model-facing and re-exposed to external
 * MCP clients: any byte change (a description, a key's order) is a contract
 * change, not a refactor.
 */
describe("SEMANTIC_DRAFT_TOOLS", () => {
  it("is byte-identical", async () => {
    await expect(`${JSON.stringify(SEMANTIC_DRAFT_TOOLS)}\n`).toMatchFileSnapshot(
      "./__fixtures__/semantic-draft-tools.json",
    );
  });
});

/** Inputs the model may send that its schema doesn't show: filters are named after their dimension. */
const HIDDEN: Record<string, readonly string[]> = {
  upsert_filter: ["name"],
  "upsert_dataset.filters": ["name"],
};
type Shaped = { shape: Record<string, unknown> };
type JsonObject = { properties: Record<string, { items?: JsonObject }> };
const keys = (value: object) => Object.keys(value).sort();
const zodKeys = (schema: Shaped, hidden: readonly string[] = []) =>
  keys(schema.shape).filter((key) => !hidden.includes(key));

describe("tool schemas and inputs", () => {
  it("name the same fields, apart from the hidden ones", () => {
    // diff_production takes no input and is answered by the chat runner, not applyTool.
    const validated = SEMANTIC_DRAFT_TOOLS.filter((tool) => tool.name !== "diff_production");
    expect(keys(TOOL_INPUTS)).toEqual(validated.map((tool) => tool.name).sort());
    for (const tool of validated) {
      const input = TOOL_INPUTS[tool.name as SemanticDraftToolName] as unknown as Shaped;
      const json = tool.input_schema as unknown as JsonObject;
      expect([tool.name, keys(json.properties)]).toEqual([
        tool.name,
        zodKeys(input, HIDDEN[tool.name]),
      ]);
    }
    const dataset = SEMANTIC_DRAFT_TOOLS.find((tool) => tool.name === "upsert_dataset")!
      .input_schema as unknown as JsonObject;
    for (const list of ["dimensions", "measures", "filters"]) {
      const items = (
        TOOL_INPUTS.upsert_dataset.shape[list as "filters"] as unknown as {
          element: Shaped;
        }
      ).element;
      expect([list, keys(dataset.properties[list]!.items!.properties)]).toEqual([
        list,
        zodKeys(items, HIDDEN[`upsert_dataset.${list}`]),
      ]);
    }
  });
});
