import { z } from "zod";
import { permissionListSchema } from "@/lib/gateway-credentials/permission-schema";

/** Asymmetric only: a shared secret would be a credential we'd have to hold. */
export const EMBED_JWT_ALGORITHMS = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "EdDSA",
] as const;

const httpsUrl = z
  .string()
  .trim()
  .max(2_048)
  .url()
  .refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  }, "Must be an https URL without credentials or a fragment.");

/** Claims a token's own validation reads; mapping them would confuse identity with metadata. */
const REGISTERED_CLAIMS = new Set(["iss", "aud", "exp", "nbf", "iat", "jti"]);

/** Claim names may be namespaced URLs, as Auth0 requires for custom claims. */
const claimName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\x21-\x7e]+$/)
  .refine((name) => !REGISTERED_CLAIMS.has(name), "Registered JWT claims can't be mapped.");

/** The fields alone, for publishing as a schema; save with the refined schema below. */
export const embedJwtIssuerFieldsSchema = z
  .object({
    /**
     * A server API key the sign-ins act under. Omitted, the app keeps its own
     * credential for the issuer, with `roles` and `scopes` below.
     */
    credentialId: z.string().uuid().nullable().default(null),
    /** The roles and scopes signed-in users get, when the app manages the credential. */
    roles: permissionListSchema,
    scopes: permissionListSchema,
    issuer: z.string().trim().min(1).max(2_048),
    audience: z.string().trim().min(1).max(2_048),
    jwksUri: httpsUrl,
    algorithms: z
      .array(z.enum(EMBED_JWT_ALGORITHMS))
      .min(1)
      .max(EMBED_JWT_ALGORITHMS.length)
      .default(["RS256", "ES256"])
      .transform((values) => Object.freeze([...new Set(values)].sort())),
    subjectClaim: claimName.default("sub"),
    tenantClaim: claimName,
    permissionSetClaim: claimName.nullable().default(null),
    defaultPermissionSetId: z.string().uuid().nullable().default(null),
    constraintsClaim: claimName.nullable().default(null),
    maxTokenLifetimeSeconds: z.number().int().min(60).max(86_400).default(3_600),
    /** Present when replacing an existing configuration. */
    expectedRevision: z.number().int().min(1).optional(),
  })
  .strict();

export const embedJwtIssuerInputSchema = embedJwtIssuerFieldsSchema
  .refine(
    (input) => input.permissionSetClaim !== null || input.defaultPermissionSetId !== null,
    "Name a permission set claim, a default permission set, or both.",
  )
  .refine(
    (input) =>
      input.credentialId === null || (input.roles.length === 0 && input.scopes.length === 0),
    "Roles and scopes come from the API key when one is chosen.",
  );

export type EmbedJwtIssuerInput = z.infer<typeof embedJwtIssuerInputSchema>;
