import { z } from "zod";

import { fixSchema } from "./fix";
import { answerIdSchema } from "./access";

/** What the fix tray sends: which answer and step, and the fix the diagnosis proposed. */
export const fixRequestSchema = z
  .object({
    answerId: answerIdSchema,
    partId: z.string().max(200).optional(),
    fix: fixSchema,
    cause: z.string().max(60).optional(),
    /** The draft it goes into; a new one is created and named by the member first. */
    draftId: z.string().uuid(),
  })
  .strict();
export type FixRequest = z.infer<typeof fixRequestSchema>;

/** A preview runs the fix on Production before it goes anywhere: no draft yet. */
export const fixPreviewSchema = fixRequestSchema.omit({ draftId: true });

/** The answer an answer event describes, as the record stored it. */
export function answerOf(body: Readonly<Record<string, unknown>> | undefined) {
  if (!body || typeof body.dataset !== "string" || !body.query || typeof body.query !== "object")
    return null;
  return {
    dataset: body.dataset,
    title: typeof body.title === "string" ? body.title : undefined,
    query: body.query as {
      measures?: string[];
      dimensions?: string[];
      orderBy?: { field: string; direction: "asc" | "desc" }[];
    },
  };
}
