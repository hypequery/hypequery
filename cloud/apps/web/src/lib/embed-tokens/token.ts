import { randomUUID } from "node:crypto";
import {
  SignJWT,
  errors as joseErrors,
  jwtVerify,
  type JWTHeaderParameters,
  type JWTPayload,
} from "jose";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { z } from "zod";
import { protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { embedConstraintsSchema, type EmbedConstraint } from "./constraints";
import type { EmbedSigningKeys } from "@/lib/config/embed-signing-keys";
import type { AccessRefusalCode } from "@/lib/request-logs/access-refusals";
import { TENANT_ID } from "@/lib/id-patterns";

/**
 * The prefix marks a hypequery-minted embed token, so the gateway can tell it
 * from a gateway credential (`hqgw_v1_`) and, later, a customer's own JWT
 * without trying each verifier in turn. Secret scanners can match it.
 */
const TOKEN_PREFIX = "hqemb_v1_";
const TOKEN_PATTERN = /^hqemb_v1_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LENGTH = 4_096;
const ISSUER = "hypequery-cloud";
const TOKEN_TYPE = "hq-embed+jwt";

export const EMBED_TOKEN_MAX_TTL_SECONDS = 15 * 60;
export const EMBED_TOKEN_MIN_TTL_SECONDS = 60;
export const EMBED_TOKEN_DEFAULT_TTL_SECONDS = 10 * 60;
/** Allowed clock difference between gateway instances. */
const CLOCK_TOLERANCE_SECONDS = 30;

export const embedSubjectSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\x21-\x7e]+$/, "Must be printable ASCII without spaces.");

export const embedTenantSchema = z.string().min(1).max(128).regex(TENANT_ID);

/** Who the token speaks for. It never carries roles or scopes: those are read live. */
export type EmbedTokenClaims = {
  /** The server credential that minted it; its live state bounds the token. */
  readonly credentialId: string;
  /** The project's live gateway target (Core's protocol form, with its fixed token). */
  readonly target: ProtocolDeploymentReleaseTarget;
  /** The customer's identifier for its end user. */
  readonly subject: string;
  readonly tenantId: string;
  /** The permission set's id, read live on every request (decision 0015 §2). */
  readonly permissionSetId: string;
  readonly constraints: readonly EmbedConstraint[];
  readonly expiresAt: Date;
};

const hypequeryClaimsSchema = z
  .object({
    v: z.literal(1),
    cid: z.string().uuid(),
    tid: embedTenantSchema,
    ps: z.string().uuid(),
    cst: embedConstraintsSchema,
  })
  .strict();

/**
 * Binds a token to one project. The wire form predates projects-only
 * and keeps Core's fixed target token, so it reads `{protocolName}/production`.
 */
export function embedTokenAudience(target: EmbedTokenClaims["target"]) {
  const protocolName = protocolNameOfTarget(target);
  if (protocolName === null) throw new RangeError("Embed tokens are bound to a project target.");
  return `hypequery-embed:${protocolName}/${target.environment}`;
}

export function isEmbedToken(token: string) {
  return token.length <= MAX_TOKEN_LENGTH && TOKEN_PATTERN.test(token);
}

export function extractEmbedBearerToken(value: string | null) {
  if (value === null || value.includes(",")) return null;
  const match = /^Bearer ([^\s]+)$/i.exec(value);
  return match && isEmbedToken(match[1]!) ? match[1]! : null;
}

export async function signEmbedToken(
  claims: Omit<EmbedTokenClaims, "expiresAt">,
  keys: EmbedSigningKeys,
  { now = new Date(), ttlSeconds }: { readonly now?: Date; readonly ttlSeconds: number },
): Promise<{ readonly token: string; readonly expiresAt: Date }> {
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < EMBED_TOKEN_MIN_TTL_SECONDS ||
    ttlSeconds > EMBED_TOKEN_MAX_TTL_SECONDS
  ) {
    throw new RangeError("Embed token lifetime is out of range.");
  }
  const issuedAt = Math.floor(now.getTime() / 1_000);
  const expiresAt = issuedAt + ttlSeconds;
  const key = keys.keys.get(keys.currentKeyId);
  if (!key) throw new Error("The current embed signing key is missing.");

  const jwt = await new SignJWT({
    hq: {
      v: 1,
      cid: claims.credentialId,
      tid: claims.tenantId,
      ps: claims.permissionSetId,
      cst: claims.constraints,
    },
  })
    .setProtectedHeader({ alg: "HS256", typ: TOKEN_TYPE, kid: keys.currentKeyId })
    .setIssuer(ISSUER)
    .setAudience(embedTokenAudience(claims.target))
    .setSubject(claims.subject)
    .setJti(randomUUID())
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .sign(key);
  return { token: `${TOKEN_PREFIX}${jwt}`, expiresAt: new Date(expiresAt * 1_000) };
}

/**
 * Verifies an embed token for one target. Returns null for anything that is
 * not a valid, unexpired token signed by a configured key for this exact
 * project; the caller treats every such case as 401.
 */
export async function verifyEmbedToken(
  token: string,
  target: EmbedTokenClaims["target"],
  keys: EmbedSigningKeys,
  now = new Date(),
): Promise<EmbedTokenClaims | null> {
  const verified = await verifyEmbedTokenWithReason(token, target, keys, now);
  return verified.ok ? verified.claims : null;
}

/** A minted token refused after its signature verified, attributable to this target. */
export interface EmbedTokenRefusal {
  readonly code: AccessRefusalCode;
  readonly credentialId: string;
  readonly subject: string | null;
  readonly tenantId: string;
}

/**
 * As `verifyEmbedToken`, naming why a token the app signed for this exact target
 * was refused. jose checks the signature, type, issuer and audience
 * before the times, so an expiry error means the token is genuine and was
 * minted for this project. Any other failure is unattributable: null.
 */
export async function verifyEmbedTokenWithReason(
  token: string,
  target: EmbedTokenClaims["target"],
  keys: EmbedSigningKeys,
  now = new Date(),
): Promise<
  | { readonly ok: true; readonly claims: EmbedTokenClaims }
  | { readonly ok: false; readonly refusal: EmbedTokenRefusal | null }
> {
  if (!isEmbedToken(token)) return { ok: false, refusal: null };
  try {
    const claims = await verifiedEmbedClaims(token, target, keys, now);
    return claims ? { ok: true, claims } : { ok: false, refusal: null };
  } catch (error) {
    if (!(error instanceof joseErrors.JWTExpired)) return { ok: false, refusal: null };
    const payload: JWTPayload = error.payload;
    const hq = hypequeryClaimsSchema.safeParse(payload.hq);
    if (!hq.success) return { ok: false, refusal: null };
    const subject = embedSubjectSchema.safeParse(payload.sub);
    return {
      ok: false,
      refusal: {
        code:
          error.claim === "iat"
            ? "HQ_CLOUD_ACCESS_TOKEN_LIFETIME_TOO_LONG"
            : "HQ_CLOUD_ACCESS_TOKEN_EXPIRED",
        credentialId: hq.data.cid,
        subject: subject.success ? subject.data : null,
        tenantId: hq.data.tid,
      },
    };
  }
}

/** Throws jose's error for a token that fails a check; null for malformed claims. */
async function verifiedEmbedClaims(
  token: string,
  target: EmbedTokenClaims["target"],
  keys: EmbedSigningKeys,
  now: Date,
): Promise<EmbedTokenClaims | null> {
  const { payload } = await jwtVerify(
    token.slice(TOKEN_PREFIX.length),
    (header: JWTHeaderParameters) => {
      const key = header.kid === undefined ? undefined : keys.keys.get(header.kid);
      if (!key) throw new joseErrors.JWKSNoMatchingKey();
      return key;
    },
    {
      algorithms: ["HS256"],
      typ: TOKEN_TYPE,
      issuer: ISSUER,
      audience: embedTokenAudience(target),
      requiredClaims: ["sub", "exp", "iat", "jti"],
      // Bounds a token whatever `exp` it claims, should a key ever sign one
      // that outlives the documented maximum.
      maxTokenAge: EMBED_TOKEN_MAX_TTL_SECONDS,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      currentDate: now,
    },
  );
  const subject = embedSubjectSchema.safeParse(payload.sub);
  const hq = hypequeryClaimsSchema.safeParse(payload.hq);
  if (!subject.success || !hq.success || typeof payload.exp !== "number") return null;
  return {
    credentialId: hq.data.cid,
    target,
    subject: subject.data,
    tenantId: hq.data.tid,
    permissionSetId: hq.data.ps,
    constraints: hq.data.cst,
    expiresAt: new Date(payload.exp * 1_000),
  };
}
