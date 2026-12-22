import type { z } from "zod";

import { checkJwks } from "@/lib/embed-jwt/jwks";
import type { embedJwtIssuerInputSchema } from "@/lib/embed-jwt/schemas";
import { saveEmbedJwtIssuer } from "@/lib/embed-jwt/store";

/**
 * Customer access changes for every caller: the Customer access page and the
 * operation registry. It returns an outcome the caller turns into
 * its own response; the checks and side effects live here once.
 */

export type IssuerOutcome =
  | { readonly status: "saved"; readonly issuer: unknown }
  | { readonly status: "jwks-unreadable" }
  | { readonly status: "exists" }
  | { readonly status: "stale" }
  | { readonly status: "not-configured" };

/** Creates the JWT issuer, or replaces it when `expectedRevision` is sent; the key set must load. */
export async function saveJwtIssuer(
  projectId: string,
  input: z.output<typeof embedJwtIssuerInputSchema>,
  userId: string,
): Promise<IssuerOutcome> {
  try {
    await checkJwks(input.jwksUri);
  } catch {
    return { status: "jwks-unreadable" };
  }
  const saved = await saveEmbedJwtIssuer(projectId, input, userId);
  if (saved === "exists" || saved === "stale") return { status: saved };
  if (saved === null) return { status: "not-configured" };
  return { status: "saved", issuer: saved };
}
