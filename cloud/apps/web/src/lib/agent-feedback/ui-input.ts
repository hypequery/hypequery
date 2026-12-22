import { z } from "zod";

import { feedbackReportInput } from "./input";

/** Browser fields accepted by the app form. Identity and project are never input. */
export const uiFeedbackInput = feedbackReportInput
  .pick({ kind: true, summary: true, details: true })
  .extend({
    blocked: z.boolean().default(false),
    context: z
      .strictObject({
        viewport: z.enum(["small", "medium", "large"]),
      })
      .optional(),
  })
  .strict();

export type UiFeedbackInput = z.output<typeof uiFeedbackInput>;
