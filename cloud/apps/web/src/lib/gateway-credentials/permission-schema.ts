import { z } from "zod";

/** One role or scope a credential carries, as dataset access policies name them. */
const permissionSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9*._:-]+$/);

/** A credential's roles or scopes: deduplicated, sorted, at most 32. */
export const permissionListSchema = z
  .array(permissionSchema)
  .max(32)
  .default([])
  .transform((values) => Object.freeze([...new Set(values)].sort()));
