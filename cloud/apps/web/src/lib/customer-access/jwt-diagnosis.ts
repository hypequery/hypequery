import { decodeJwt, decodeProtectedHeader, type JWTPayload } from "jose";
import { embedSubjectSchema, embedTenantSchema } from "@/lib/embed-tokens/token";
import type { ProveFailure } from "./prove-failures";

/** Matches the gateway's verifier, so a token this passes isn't refused for clock skew. */
const CLOCK_TOLERANCE_SECONDS = 30;

export interface IssuerExpectations {
  readonly issuer: string;
  readonly audience: string;
  readonly algorithms: readonly string[];
  readonly subjectClaim: string;
  readonly tenantClaim: string;
  readonly maxTokenLifetimeSeconds: number;
}

const claim = (payload: JWTPayload, name: string): unknown =>
  Object.hasOwn(payload, name) ? payload[name] : undefined;

/**
 * Reads a member's sample token without trusting it, and names the first
 * thing the gateway would refuse it for: the checks the verifier makes, in the
 * order a member can fix them. The signature is checked afterwards, against
 * the real key set; this only explains why a token would fail.
 */
export function diagnoseCustomerJwt(
  token: string,
  expected: IssuerExpectations,
  now = new Date(),
):
  | { readonly ok: true; readonly tenantId: string }
  | { readonly ok: false; readonly failure: ProveFailure } {
  let payload: JWTPayload;
  let algorithm: string | null;
  try {
    payload = decodeJwt(token);
    algorithm = decodeProtectedHeader(token).alg ?? null;
  } catch {
    return { ok: false, failure: { code: "token-unreadable" } };
  }
  if (algorithm === null || !expected.algorithms.includes(algorithm)) {
    return { ok: false, failure: { code: "algorithm-not-allowed", algorithm } };
  }
  if (payload.iss !== expected.issuer) {
    return {
      ok: false,
      failure: {
        code: "issuer-mismatch",
        expected: expected.issuer,
        actual: typeof payload.iss === "string" ? payload.iss : null,
      },
    };
  }
  const audiences =
    typeof payload.aud === "string"
      ? [payload.aud]
      : Array.isArray(payload.aud)
        ? payload.aud.filter((value): value is string => typeof value === "string")
        : [];
  if (!audiences.includes(expected.audience)) {
    return {
      ok: false,
      failure: { code: "audience-mismatch", expected: expected.audience, actual: audiences },
    };
  }
  const nowSeconds = Math.floor(now.getTime() / 1_000);
  if (typeof payload.exp !== "number" || payload.exp + CLOCK_TOLERANCE_SECONDS <= nowSeconds) {
    return { ok: false, failure: { code: "token-expired" } };
  }
  const issuedAt = Math.min(typeof payload.iat === "number" ? payload.iat : nowSeconds, nowSeconds);
  if (payload.exp - issuedAt > expected.maxTokenLifetimeSeconds) {
    return {
      ok: false,
      failure: { code: "token-lifetime-too-long", maxSeconds: expected.maxTokenLifetimeSeconds },
    };
  }
  if (!embedSubjectSchema.safeParse(claim(payload, expected.subjectClaim)).success) {
    return { ok: false, failure: { code: "subject-claim-missing", claim: expected.subjectClaim } };
  }
  const tenant = claim(payload, expected.tenantClaim);
  if (tenant === undefined || tenant === null || tenant === "") {
    return { ok: false, failure: { code: "tenant-claim-missing", claim: expected.tenantClaim } };
  }
  const parsed = embedTenantSchema.safeParse(tenant);
  if (!parsed.success) {
    return { ok: false, failure: { code: "tenant-invalid", tenantId: String(tenant) } };
  }
  return { ok: true, tenantId: parsed.data };
}
