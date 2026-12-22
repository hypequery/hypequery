import { describe, expect, it } from "vitest";
import { ANALYSIS_TOOLS, OPEN_ANALYSIS_TOOL } from "./tools";
import {
  interpretationSchema,
  PUBLISHED_RUN_QUERY_TOOL,
  RUN_QUERY_TOOL,
  runQueryInputSchema,
} from "./run-query";

/**
 * The model reads these schemas as they are written: they are hand-written,
 * not generated from zod, so any change to them is deliberate. The byte
 * snapshot catches a change; the key checks catch zod and JSON drifting apart.
 */
describe("model-facing tool schemas", () => {
  it("stay byte for byte as the model reads them", () => {
    expect(JSON.stringify(ANALYSIS_TOOLS)).toMatchSnapshot();
    expect(JSON.stringify(RUN_QUERY_TOOL)).toMatchSnapshot();
    expect(JSON.stringify(OPEN_ANALYSIS_TOOL)).toMatchSnapshot();
    expect(JSON.stringify(PUBLISHED_RUN_QUERY_TOOL)).toMatchSnapshot();
  });

  it("name the inputs their zod schemas take", () => {
    const keys = (schema: unknown) =>
      Object.keys((schema as { properties: Record<string, unknown> }).properties).sort();
    // Production's tool names every input; the plain one all but the interpretation.
    expect(keys(PUBLISHED_RUN_QUERY_TOOL.input_schema)).toEqual(
      Object.keys(runQueryInputSchema.shape).sort(),
    );
    expect(keys(RUN_QUERY_TOOL.input_schema)).toEqual(
      Object.keys(runQueryInputSchema.shape)
        .filter((key) => key !== "interpretation")
        .sort(),
    );
    expect(
      keys(
        (PUBLISHED_RUN_QUERY_TOOL.input_schema.properties as Record<string, unknown>)
          .interpretation,
      ),
    ).toEqual(Object.keys(interpretationSchema.shape).sort());
    const byName = Object.fromEntries(ANALYSIS_TOOLS.map((tool) => [tool.name, tool]));
    expect(keys(byName.get_analysis!.input_schema)).toEqual(["analysisId"]);
    expect(keys(OPEN_ANALYSIS_TOOL.input_schema)).toEqual(["analysisId"]);
    expect(keys(byName.create_analysis!.input_schema)).toEqual([
      "dateRange",
      "filters",
      "tiles",
      "title",
    ]);
    expect(keys(byName.update_analysis!.input_schema)).toEqual([
      "analysisId",
      "operations",
      "revision",
    ]);
  });
});
