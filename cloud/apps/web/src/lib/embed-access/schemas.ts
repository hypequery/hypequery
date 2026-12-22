import { z } from "zod";
import type {
  EmbedLimits,
  EmbedPermissionSetDatasets,
  EmbedStoredPermissionDatasets,
} from "./types";
import { TENANT_ID } from "@/lib/id-patterns";

/** Portable identifiers (RFC 0002): what dataset and field names may be. */
const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);

const visibleFields = z.union([
  z.literal("*"),
  z
    .array(identifier)
    .max(1_024)
    .refine((names) => new Set(names).size === names.length, "Names must be unique.")
    .transform((names) => Object.freeze([...names].sort())),
]);

export const embedTenantKeySchema = z.string().regex(TENANT_ID);

export const embedTenantInputSchema = z
  .object({
    tenantKey: embedTenantKeySchema,
    displayName: z.string().trim().min(1).max(120),
    enabled: z.boolean().default(true),
  })
  .strict();

export const embedTenantPatchSchema = z
  .object({
    displayName: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, "Change at least one field.");

export const MAX_TENANTS_PER_SYNC = 1_000;

/** A customer backend's tenant list; upserted by key. */
export const embedTenantSyncSchema = z
  .object({
    tenants: z
      .array(
        z
          .object({
            id: embedTenantKeySchema,
            name: z.string().trim().min(1).max(120),
            /** Omitted: new tenants start enabled, existing ones keep their state. */
            enabled: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_TENANTS_PER_SYNC)
      .refine(
        (tenants) => new Set(tenants.map((tenant) => tenant.id)).size === tenants.length,
        "Each tenant may appear once.",
      ),
  })
  .strict();

export const embedPermissionSetNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);

const listedDatasetsSchema = z
  .record(identifier, z.object({ dimensions: visibleFields, measures: visibleFields }).strict())
  .refine((datasets) => Object.keys(datasets).length <= 256, "At most 256 datasets.")
  .transform((datasets) => Object.freeze(datasets) as EmbedPermissionSetDatasets);

/** Listed datasets, or `"*"` for every published dataset. */
const datasetsSchema = z.union([z.literal("*"), listedDatasetsSchema]) satisfies z.ZodType<
  EmbedStoredPermissionDatasets,
  unknown
>;

const limitsSchema = z
  .object({
    messagesPerUserPerDay: z.number().int().min(0).max(100_000),
    messagesPerTenantPerDay: z.number().int().min(0).max(10_000_000),
  })
  .strict() satisfies z.ZodType<EmbedLimits>;

export const DEFAULT_EMBED_LIMITS: EmbedLimits = Object.freeze({
  messagesPerUserPerDay: 50,
  messagesPerTenantPerDay: 1_000,
});

/** A permission set's limits with the defaults for anything it doesn't set. */
export function resolveEmbedLimits(limits: Partial<EmbedLimits>): Required<EmbedLimits> {
  return {
    messagesPerUserPerDay:
      limits.messagesPerUserPerDay ?? DEFAULT_EMBED_LIMITS.messagesPerUserPerDay,
    messagesPerTenantPerDay:
      limits.messagesPerTenantPerDay ?? DEFAULT_EMBED_LIMITS.messagesPerTenantPerDay,
  };
}

export const embedPermissionSetInputSchema = z
  .object({
    name: embedPermissionSetNameSchema,
    label: z.string().trim().min(1).max(120),
    datasets: datasetsSchema,
    starterPrompts: z.array(z.string().trim().min(1).max(200)).max(6).default([]),
    allowExport: z.boolean().default(false),
    showQuery: z.boolean().default(true),
    modelTier: z.enum(["standard", "premium"]).default("standard"),
    limits: limitsSchema.default(DEFAULT_EMBED_LIMITS),
  })
  .strict();

/** A full replacement, guarded by the revision it was edited from. */
export const embedPermissionSetUpdateSchema = embedPermissionSetInputSchema
  .omit({ name: true })
  .extend({ expectedRevision: z.number().int().min(1) })
  .strict();

export type EmbedTenantInput = z.infer<typeof embedTenantInputSchema>;
export type EmbedPermissionSetInput = z.infer<typeof embedPermissionSetInputSchema>;
export type EmbedPermissionSetUpdate = z.infer<typeof embedPermissionSetUpdateSchema>;
