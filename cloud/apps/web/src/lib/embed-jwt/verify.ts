import { errors as joseErrors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import type { AccessRefusalCode } from "@/lib/request-logs/access-refusals";
import { embedConstraintsSchema, type EmbedConstraint } from "@/lib/embed-tokens/constraints";
import { embedSubjectSchema, embedTenantSchema } from "@/lib/embed-tokens/token";
import { embedPermissionSetNameSchema } from "@/lib/embed-access/schemas";
import type { EmbedJwtIssuer } from "./store";

/** Recognises a compact JWS bearer: three base64url parts, header first. */
const JWT_PATTERN = /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LENGTH = 8_192;
const CLOCK_TOLERANCE_SECONDS = 30;

export function extractCustomerJwtBearer(value: string | null) {
  if (value === null || value.includes(",")) return null;
  const match = /^Bearer ([^\s]+)$/i.exec(value);
  const token = match?.[1];
  return token && token.length <= MAX_TOKEN_LENGTH && JWT_PATTERN.test(token) ? token : null;
}

export interface CustomerJwtClaims {
  readonly subject: string;
  readonly tenantId: string;
  /** The named set, or null to use the issuer's default. */
  readonly permissionSetName: string | null;
  readonly constraints: readonly EmbedConstraint[];
}

function claim(payload: JWTPayload, name: string): unknown {
  return Object.hasOwn(payload, name) ? payload[name] : undefined;
}

/**
 * Why a verified token's claims were refused, or null when the error
 * came before its signature verified. jose checks the signature before any
 * claim, so a claim error means the token was signed by a trusted key and can
 * be attributed to the project that holds it.
 */
export function signedTokenClaimRefusal(error: unknown): AccessRefusalCode | null {
  if (error instanceof joseErrors.JWTExpired) {
    // `iat` older than `maxTokenAge`: the token outlives the allowed lifetime.
    return error.claim === "iat"
      ? "HQ_CLOUD_ACCESS_TOKEN_LIFETIME_TOO_LONG"
      : "HQ_CLOUD_ACCESS_TOKEN_EXPIRED";
  }
  if (!(error instanceof joseErrors.JWTClaimValidationFailed)) return null;
  switch (error.claim) {
    case "exp":
      return "HQ_CLOUD_ACCESS_TOKEN_EXPIRY_MISSING";
    case "nbf":
    case "iat":
      return "HQ_CLOUD_ACCESS_TOKEN_NOT_YET_VALID";
    case "iss":
      return "HQ_CLOUD_ACCESS_TOKEN_ISSUER_MISMATCH";
    case "aud":
      return "HQ_CLOUD_ACCESS_TOKEN_AUDIENCE_MISMATCH";
    case "sub":
      return "HQ_CLOUD_ACCESS_TOKEN_SUBJECT_INVALID";
    default:
      return null;
  }
}

/**
 * The outcome of verifying a customer JWT. A refusal names its reason only
 * when the signature verified (`signed`); anything else is unattributable.
 */
export type CustomerJwtVerification =
  | { readonly ok: true; readonly claims: CustomerJwtClaims }
  | { readonly ok: false; readonly refusal: CustomerJwtRefusal | null };

export interface CustomerJwtRefusal {
  readonly code: AccessRefusalCode;
  /** Read from the verified payload for the log, when well formed. */
  readonly subject: string | null;
  readonly tenantId: string | null;
}

/**
 * Verifies a customer-issued end-user JWT against its project's issuer
 * configuration: signature from the published key set, an allowed
 * asymmetric algorithm, exact issuer and audience, `exp` required, and a
 * lifetime no longer than configured. Returns null for anything else.
 */
export async function verifyCustomerJwt(
  token: string,
  issuer: EmbedJwtIssuer,
  keys: JWTVerifyGetKey,
  now = new Date(),
): Promise<CustomerJwtClaims | null> {
  const verified = await verifyCustomerJwtWithReason(token, issuer, keys, now);
  return verified.ok ? verified.claims : null;
}

/** As `verifyCustomerJwt`, with the reason a signed token was refused. */
export async function verifyCustomerJwtWithReason(
  token: string,
  issuer: EmbedJwtIssuer,
  keys: JWTVerifyGetKey,
  now = new Date(),
): Promise<CustomerJwtVerification> {
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, keys, {
      algorithms: [...issuer.algorithms],
      issuer: issuer.issuer,
      audience: issuer.audience,
      requiredClaims: ["exp"],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      currentDate: now,
    }));
  } catch (error) {
    const code = signedTokenClaimRefusal(error);
    if (code === null) return { ok: false, refusal: null };
    const signedPayload = (error as { payload?: JWTPayload }).payload ?? {};
    return { ok: false, refusal: refusalOf(code, signedPayload, issuer) };
  }
  // Bounded by the current time, not just `iat`: a token claiming to be
  // issued in the future must not stretch its lifetime past the maximum.
  const nowSeconds = Math.floor(now.getTime() / 1_000);
  if (typeof payload.iat === "number" && payload.iat > nowSeconds + CLOCK_TOLERANCE_SECONDS) {
    return {
      ok: false,
      refusal: refusalOf("HQ_CLOUD_ACCESS_TOKEN_NOT_YET_VALID", payload, issuer),
    };
  }
  const issuedAt = Math.min(typeof payload.iat === "number" ? payload.iat : nowSeconds, nowSeconds);
  if ((payload.exp ?? 0) - issuedAt > issuer.maxTokenLifetimeSeconds) {
    return {
      ok: false,
      refusal: refusalOf("HQ_CLOUD_ACCESS_TOKEN_LIFETIME_TOO_LONG", payload, issuer),
    };
  }

  const claims = readCustomerClaimsWithReason(payload, issuer);
  return claims.ok
    ? { ok: true, claims: claims.claims }
    : { ok: false, refusal: refusalOf(claims.code, payload, issuer) };
}

/** The subject and tenant a signed payload names, only where well formed. */
function refusalOf(
  code: AccessRefusalCode,
  payload: JWTPayload,
  mapping: Pick<EmbedJwtIssuer, "subjectClaim" | "tenantClaim">,
): CustomerJwtRefusal {
  const subject = embedSubjectSchema.safeParse(claim(payload, mapping.subjectClaim));
  const tenant = embedTenantSchema.safeParse(claim(payload, mapping.tenantClaim));
  return {
    code,
    subject: subject.success ? subject.data : null,
    tenantId: tenant.success ? tenant.data : null,
  };
}

/** How an issuer's claims map to the end user, tenant, permission set and constraints. */
export type CustomerClaimMapping = Pick<
  EmbedJwtIssuer,
  | "subjectClaim"
  | "tenantClaim"
  | "permissionSetClaim"
  | "defaultPermissionSetId"
  | "constraintsClaim"
>;

/**
 * Reads the end user from a verified payload with the issuer's claim mapping.
 * Shared by customer JWTs and tenant sign-in ID tokens, so both name
 * the same subject, tenant, permission set and constraints. Null when a
 * mapped claim is missing or malformed: nothing is guessed.
 */
export function readCustomerClaims(
  payload: JWTPayload,
  mapping: CustomerClaimMapping,
): CustomerJwtClaims | null {
  const read = readCustomerClaimsWithReason(payload, mapping);
  return read.ok ? read.claims : null;
}

/** As `readCustomerClaims`, naming the claim that was refused. */
export function readCustomerClaimsWithReason(
  payload: JWTPayload,
  mapping: CustomerClaimMapping,
):
  | { readonly ok: true; readonly claims: CustomerJwtClaims }
  | { readonly ok: false; readonly code: AccessRefusalCode } {
  const subject = embedSubjectSchema.safeParse(claim(payload, mapping.subjectClaim));
  if (!subject.success) return { ok: false, code: "HQ_CLOUD_ACCESS_TOKEN_SUBJECT_INVALID" };
  const tenant = embedTenantSchema.safeParse(claim(payload, mapping.tenantClaim));
  if (!tenant.success) return { ok: false, code: "HQ_CLOUD_ACCESS_TOKEN_TENANT_CLAIM_INVALID" };

  let permissionSetName: string | null = null;
  if (mapping.permissionSetClaim !== null) {
    const raw = claim(payload, mapping.permissionSetClaim);
    if (raw !== undefined) {
      const parsed = embedPermissionSetNameSchema.safeParse(raw);
      if (!parsed.success) {
        return { ok: false, code: "HQ_CLOUD_ACCESS_TOKEN_PERMISSION_SET_CLAIM_INVALID" };
      }
      permissionSetName = parsed.data;
    }
  }
  if (permissionSetName === null && mapping.defaultPermissionSetId === null) {
    return { ok: false, code: "HQ_CLOUD_ACCESS_TOKEN_PERMISSION_SET_CLAIM_INVALID" };
  }

  let constraints: readonly EmbedConstraint[] = [];
  if (mapping.constraintsClaim !== null) {
    const raw = claim(payload, mapping.constraintsClaim);
    if (raw !== undefined) {
      const parsed = embedConstraintsSchema.safeParse(raw);
      // A constraints claim that doesn't parse would otherwise widen access.
      if (!parsed.success) return { ok: false, code: "HQ_CLOUD_ACCESS_TOKEN_CONSTRAINTS_INVALID" };
      constraints = parsed.data;
    }
  }
  return {
    ok: true,
    claims: { subject: subject.data, tenantId: tenant.data, permissionSetName, constraints },
  };
}
