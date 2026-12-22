import { z } from "zod";

// The same text limits as the other tool inputs (tools/tool-inputs).
const text = z.string().trim().min(1).max(4_096);
const texts = z.array(text).max(100);

/** update_business_profile's input: the model's, so untrusted. */
export const businessProfileInput = z
  .object({
    summary: text.optional(),
    industry: text.optional(),
    business_model: text.optional(),
    customers: text.optional(),
    audience: text.optional(),
    goals: texts.optional(),
    kpis: z
      .array(z.object({ name: text, definition: text }).strict())
      .max(100)
      .optional(),
    glossary: z
      .array(z.object({ term: text, meaning: text }).strict())
      .max(100)
      .optional(),
    conventions: text.optional(),
    caveats: texts.optional(),
  })
  .strict();
export type BusinessProfileInput = z.infer<typeof businessProfileInput>;

/**
 * What the assistant learned about the business. Not part of the contract:
 * kept in the app next to the draft. Validated as update_business_profile's
 * input (`businessProfileInput`), which names `businessModel` in snake case.
 */
export type BusinessProfile = Omit<BusinessProfileInput, "business_model"> & {
  businessModel?: string;
};
