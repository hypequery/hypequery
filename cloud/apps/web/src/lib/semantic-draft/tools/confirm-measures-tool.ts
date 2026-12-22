import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

/**
 * confirm_measures: the member's own confirmation, asked for in the chat ("accept
 * them all"), recorded exactly as the review buttons record it. The server keeps
 * the rules: a measure held for a reason a confirmation can't clear is refused.
 */
export const CONFIRM_MEASURES_TOOL: Anthropic.Tool = {
  name: "confirm_measures",
  description:
    "Record the user's confirmation of measures, as their Accept / Looks right buttons do: it lets measures hypequery couldn't verify publish, and marks measures hypequery is less sure of as reviewed. Call it only when the user has asked in this conversation to accept, confirm or approve measures, never on your own judgement. Measures held for a reason a confirmation can't clear (a check found a difference, or didn't finish) are refused; say which and why.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      all: {
        type: "boolean",
        description: "True when the user asked to accept every measure in the draft.",
      },
      measures: {
        type: "array",
        description: "The measures the user named; empty when all is true.",
        items: {
          type: "object",
          properties: { dataset: { type: "string" }, measure: { type: "string" } },
          required: ["dataset", "measure"],
          additionalProperties: false,
        },
      },
    },
    required: ["all", "measures"],
    additionalProperties: false,
  },
};

export const confirmMeasuresInput = z
  .object({
    all: z.boolean(),
    measures: z
      .array(z.object({ dataset: z.string().min(1), measure: z.string().min(1) }).strict())
      .max(200),
  })
  .strict();
