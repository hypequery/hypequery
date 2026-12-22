import { allowedOrigins } from "@/lib/embed-settings/allowed-origins";
import { normalizeAllowedOrigins } from "@/lib/embed-settings/origins";
import { saveAllowedOrigins } from "@/lib/embed-settings/store";

/**
 * Customer access changes for every caller: the Customer access page and the
 * operation registry. It returns an outcome the caller turns into
 * its own response; the checks and side effects live here once.
 */

export type OriginsOutcome =
  | { readonly status: "saved"; readonly settings: unknown }
  | { readonly status: "invalid"; readonly invalid: readonly string[] }
  | { readonly status: "stale" };

/** Replaces the allowed origins; other instances catch up within the cache lifetime. */
export async function setAllowedOrigins(input: {
  readonly projectId: string;
  readonly allowedOrigins: readonly string[];
  readonly expectedRevision: number;
  readonly tenantRegistration?: "automatic" | "listed";
}): Promise<OriginsOutcome> {
  const origins = normalizeAllowedOrigins([...input.allowedOrigins]);
  if (!origins.ok) return { status: "invalid", invalid: origins.invalid };
  const saved = await saveAllowedOrigins(
    input.projectId,
    origins.origins,
    input.expectedRevision,
    input.tenantRegistration,
  );
  if (saved === "stale") return { status: "stale" };
  allowedOrigins.clear();
  return { status: "saved", settings: saved };
}
