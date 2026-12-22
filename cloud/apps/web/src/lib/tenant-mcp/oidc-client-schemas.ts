import { z } from "zod";

/** RFC 6749 §3.3 scope-token. */
const scopeToken = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\x21\x23-\x5B\x5D-\x7E]+$/);

/**
 * The member's input for OIDC sign-in. Endpoints are discovered from
 * the issuer, never typed. The secret is write-only: required to create,
 * optional when replacing (the stored one is kept), and never returned.
 */
export const embedOidcClientInputSchema = z
  .object({
    issuer: z
      .string()
      .trim()
      .min(1)
      .max(2_048)
      .refine((value) => {
        try {
          const url = new URL(value);
          return (
            url.protocol === "https:" && !url.username && !url.password && !url.hash && !url.search
          );
        } catch {
          return false;
        }
      }, "The issuer must be an https URL."),
    clientId: z.string().trim().min(1).max(512),
    clientSecret: z.string().min(1).max(4_096).optional(),
    /** Omitted: `openid profile email`, plus `offline_access` when offered. */
    scopes: z
      .array(scopeToken)
      .min(1)
      .max(16)
      .refine((scopes) => scopes.includes("openid"), "The scopes must include openid.")
      .optional(),
    expectedRevision: z.number().int().min(1).optional(),
  })
  .strict();

export type EmbedOidcClientInput = z.infer<typeof embedOidcClientInputSchema>;

/** The scopes asked of the provider when the member names none. */
export function defaultOidcScopes(offlineAccess: boolean): readonly string[] {
  return ["openid", "profile", "email", ...(offlineAccess ? ["offline_access"] : [])];
}
