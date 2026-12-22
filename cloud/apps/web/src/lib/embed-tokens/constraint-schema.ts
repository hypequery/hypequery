import { z } from "zod";

export const MAX_EMBED_CONSTRAINTS = 8;
export const MAX_EMBED_CONSTRAINT_VALUES = 100;

const scalar = z.union([
  z.string().min(1).max(256),
  z.number().int().refine(Number.isSafeInteger, "Must be a safe integer."),
  z.boolean(),
]);

/**
 * A filter the token's minter enforces on every query the end user makes
 * (decision 0015 §4). It names one of the dataset's declared filters, so it is
 * checked against the same allowlist as a caller's own filters.
 */
export const embedConstraintSchema = z.discriminatedUnion("operator", [
  z
    .object({
      filter: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/),
      operator: z.literal("eq"),
      value: scalar,
    })
    .strict(),
  z
    .object({
      filter: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/),
      operator: z.literal("in"),
      value: z.array(scalar).min(1).max(MAX_EMBED_CONSTRAINT_VALUES),
    })
    .strict(),
]);

export type EmbedConstraint = z.infer<typeof embedConstraintSchema>;
