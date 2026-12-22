import { z } from "zod";

/** Customer statements, never measured evidence. Kept with the named working draft. */
export const setupAnswersSchema = z
  .object({
    description: z.string().max(8000),
    audiences: z.array(z.enum(["dashboards", "agents", "internal", "customers"])).max(4),
    tables: z.array(z.string().min(1).max(200)).max(300),
    priorityMetrics: z.string().max(2000),
    anchor: z
      .object({
        metric: z.string().max(200),
        value: z.string().max(200),
        period: z.string().max(200),
        source: z.string().max(500),
      })
      .strict(),
  })
  .strict();
export type SetupAnswers = z.infer<typeof setupAnswersSchema>;
