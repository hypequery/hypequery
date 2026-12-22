import type { TenantResolution } from "@/lib/gateway-credentials/tenant-authority";
import type { RequestLogOutcomeCategory } from "./outcome";

/**
 * Why the app refused a customer's request before it reached a dataset,
 * as only the customer sees it.
 *
 * The caller's response stays deliberately uniform: an expired token, a
 * disabled customer, a customer this project never registered and one that
 * exists only in another organisation all get the same status, code and
 * message they did before. What tells them apart is this code, recorded in
 * the owning project's request history and shown on its Logs page. A refusal
 * is only recorded when the request proved which project it belongs to (a key
 * that authenticated, or a token whose signature verified against that
 * project's keys), so nobody can write into another customer's history.
 *
 * Codes are stable: they are stored in `gateway_request_log.failure_code`
 * and documented in `docs/tenant-failure-modes.md`. Copy is derived here so it
 * can change without rewriting history.
 */
export const ACCESS_REFUSAL_CODES = [
  "HQ_CLOUD_ACCESS_TOKEN_EXPIRED",
  "HQ_CLOUD_ACCESS_TOKEN_NOT_YET_VALID",
  "HQ_CLOUD_ACCESS_TOKEN_EXPIRY_MISSING",
  "HQ_CLOUD_ACCESS_TOKEN_LIFETIME_TOO_LONG",
  "HQ_CLOUD_ACCESS_TOKEN_ISSUER_MISMATCH",
  "HQ_CLOUD_ACCESS_TOKEN_AUDIENCE_MISMATCH",
  "HQ_CLOUD_ACCESS_TOKEN_SUBJECT_INVALID",
  "HQ_CLOUD_ACCESS_TOKEN_TENANT_CLAIM_INVALID",
  "HQ_CLOUD_ACCESS_TOKEN_PERMISSION_SET_CLAIM_INVALID",
  "HQ_CLOUD_ACCESS_TOKEN_CONSTRAINTS_INVALID",
  "HQ_CLOUD_ACCESS_CREDENTIAL_REVOKED",
  "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING",
  "HQ_CLOUD_ACCESS_TENANT_HEADER_MISMATCH",
  "HQ_CLOUD_ACCESS_TENANT_ID_INVALID",
  "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED",
  "HQ_CLOUD_ACCESS_TENANT_REQUIRED",
  "HQ_CLOUD_ACCESS_TENANT_POLICY_INVALID",
  "HQ_CLOUD_ACCESS_TENANT_NOT_REGISTERED",
  "HQ_CLOUD_ACCESS_TENANT_DISABLED",
  "HQ_CLOUD_ACCESS_TENANT_LIMIT_REACHED",
] as const;

export type AccessRefusalCode = (typeof ACCESS_REFUSAL_CODES)[number];

/**
 * One refused request, attributed to the project that proved it is theirs.
 * `subject` is the end user's own identifier from a verified token: it is
 * only ever hashed into the log's pseudonym, never stored.
 */
export interface AccessRefusal {
  readonly code: AccessRefusalCode;
  readonly projectId: string;
  /** The key the request authenticated with, or the key an end-user token acts under. */
  readonly credentialId: string;
  /** Only a well-formed key the caller's own credential or verified token named. */
  readonly tenantId?: string | null;
  readonly subject?: string | null;
  /** The tenant MCP grant the token belongs to, if any. */
  readonly tenantMcpGrantId?: string | null;
}

/** The codes for limiter refusals, which callers already see by name. */
export const LIMIT_REFUSAL_CODES = [
  "HQ_CLOUD_GATEWAY_RATE_LIMITED",
  "HQ_CLOUD_USER_RATE_LIMITED",
  "HQ_CLOUD_USER_DAILY_QUOTA_EXCEEDED",
  "HQ_CLOUD_TENANT_RATE_LIMITED",
  "HQ_CLOUD_TENANT_DAILY_QUOTA_EXCEEDED",
  "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
] as const;

export type LimitRefusalCode = (typeof LIMIT_REFUSAL_CODES)[number];

/** What the caller received for a refusal: the same for every reason in a group. */
export type CallerResponse =
  | "unauthenticated"
  | "tenant-forbidden"
  | "tenant-invalid"
  | "rate-limited"
  | "quota-exceeded"
  | "plan-exhausted";

export interface RefusalReason {
  /** A short name for the Logs list and filter. */
  readonly title: string;
  /** What went wrong, in one or two sentences. */
  readonly explanation: string;
  /** Where to fix it. */
  readonly fix: string;
  readonly outcomeCategory: RequestLogOutcomeCategory;
  readonly callerResponse: CallerResponse;
}

export const ACCESS_REFUSAL_DOCS_BASE = "https://hypequery.com/docs/errors";

export function refusalDocsUrl(code: AccessRefusalCode | LimitRefusalCode): string {
  return `${ACCESS_REFUSAL_DOCS_BASE}/${code
    .replace(/^HQ_CLOUD_/, "")
    .toLowerCase()
    .replaceAll("_", "-")}`;
}

/**
 * How the caller's response reads for each group, quoted on the Logs page and
 * in the docs, so a customer's engineer can match what their app logged.
 */
export const CALLER_RESPONSES: Record<CallerResponse, string> = {
  unauthenticated: "401 HQ_CLOUD_GATEWAY_UNAUTHENTICATED (MCP: 401, invalid_token)",
  "tenant-forbidden": "403 HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN (MCP: 403)",
  "tenant-invalid": "400 HQ_CLOUD_GATEWAY_TENANT_INVALID (MCP: 403)",
  "rate-limited": "429 with the code shown, and Retry-After",
  "quota-exceeded": "429 with the code shown; resets at 00:00 UTC",
  "plan-exhausted": "402 with the code shown (MCP: a tool error that isn't retryable)",
};

const unauthenticated = {
  outcomeCategory: "unauthenticated",
  callerResponse: "unauthenticated",
} as const satisfies Partial<RefusalReason>;
const forbidden = {
  outcomeCategory: "forbidden",
  callerResponse: "tenant-forbidden",
} as const satisfies Partial<RefusalReason>;

export const REFUSAL_REASONS: Record<AccessRefusalCode | LimitRefusalCode, RefusalReason> = {
  HQ_CLOUD_ACCESS_TOKEN_EXPIRED: {
    ...unauthenticated,
    title: "Token expired",
    explanation: "The end-user token was signed by your keys, but its exp time has passed.",
    fix: "Mint or request a fresh token before the old one expires; refresh on a 401.",
  },
  HQ_CLOUD_ACCESS_TOKEN_NOT_YET_VALID: {
    ...unauthenticated,
    title: "Token not yet valid",
    explanation:
      "The token's nbf or iat is in the future by more than 30 seconds, which usually means the issuing server's clock is ahead.",
    fix: "Sync the issuing server's clock (NTP), or stop setting nbf in the future.",
  },
  HQ_CLOUD_ACCESS_TOKEN_EXPIRY_MISSING: {
    ...unauthenticated,
    title: "Token has no expiry",
    explanation: "The token has no exp claim, and hypequery only accepts tokens that expire.",
    fix: "Configure your identity provider to set exp.",
  },
  HQ_CLOUD_ACCESS_TOKEN_LIFETIME_TOO_LONG: {
    ...unauthenticated,
    title: "Token lifetime too long",
    explanation:
      "The token lives longer than the maximum lifetime configured for this project's identity provider.",
    fix: "Shorten the token lifetime in your provider, or raise the maximum in Settings › Customer access › Setup.",
  },
  HQ_CLOUD_ACCESS_TOKEN_ISSUER_MISMATCH: {
    ...unauthenticated,
    title: "Issuer doesn't match",
    explanation:
      "The token's iss claim is not the issuer configured in Settings › Customer access › Setup.",
    fix: "Fix the issuer in Settings › Customer access › Setup to match exactly, trailing slash included.",
  },
  HQ_CLOUD_ACCESS_TOKEN_AUDIENCE_MISMATCH: {
    ...unauthenticated,
    title: "Audience doesn't match",
    explanation:
      "The token's aud claim doesn't include the audience configured in Settings › Customer access › Setup.",
    fix: "Request the token for the configured audience, or change the audience in Settings › Customer access › Setup.",
  },
  HQ_CLOUD_ACCESS_TOKEN_SUBJECT_INVALID: {
    ...unauthenticated,
    title: "Subject claim missing or invalid",
    explanation: "The claim mapped to the end user is missing, empty or longer than allowed.",
    fix: "Send a token with the subject claim, or change the subject claim in Settings › Customer access › Setup.",
  },
  HQ_CLOUD_ACCESS_TOKEN_TENANT_CLAIM_INVALID: {
    ...unauthenticated,
    title: "Tenant claim missing or invalid",
    explanation:
      "The claim mapped to the customer is missing or isn't a valid tenant key, so hypequery can't tell which customer the user belongs to.",
    fix: "Add the tenant claim in your identity provider, or change the tenant claim in Settings › Customer access › Setup.",
  },
  HQ_CLOUD_ACCESS_TOKEN_PERMISSION_SET_CLAIM_INVALID: {
    ...unauthenticated,
    title: "Permission set claim invalid",
    explanation:
      "The permission set claim is malformed, or it is absent and no default permission set is configured.",
    fix: "Send a valid permission set name, or choose a default permission set in Settings › Customer access › Permission sets.",
  },
  HQ_CLOUD_ACCESS_TOKEN_CONSTRAINTS_INVALID: {
    ...unauthenticated,
    title: "Constraints claim invalid",
    explanation:
      "The constraints claim doesn't parse. hypequery refuses the token rather than run without constraints.",
    fix: "Fix the constraints your backend puts in the token; see docs/tenant-authority.md for the format.",
  },
  HQ_CLOUD_ACCESS_CREDENTIAL_REVOKED: {
    ...unauthenticated,
    title: "Server key revoked or expired",
    explanation:
      "The token is valid, but the server key it acts under has been revoked, has expired or was deleted.",
    fix: "Create a new server key in Settings › Keys and point Settings › Customer access › Setup (or your minting backend) at it.",
  },
  HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING: {
    ...forbidden,
    title: "Permission set not found",
    explanation:
      "The permission set the token names, or the one it was minted with, doesn't exist in this project any more.",
    fix: "Create the permission set again, or send a name that exists in Settings › Customer access › Permission sets.",
  },
  HQ_CLOUD_ACCESS_TENANT_HEADER_MISMATCH: {
    ...forbidden,
    title: "Tenant header doesn't match token",
    explanation:
      "The x-hypequery-tenant-id header names a different customer than the token's tenant claim.",
    fix: "Drop the header, or send the same tenant the token was issued for.",
  },
  HQ_CLOUD_ACCESS_TENANT_ID_INVALID: {
    ...forbidden,
    callerResponse: "tenant-invalid",
    title: "Tenant key malformed",
    explanation: "The tenant key isn't 1–128 letters, digits, dots, colons, dashes or underscores.",
    fix: "Send the customer's tenant key exactly as registered.",
  },
  HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED: {
    ...forbidden,
    title: "Key can't serve this customer",
    explanation:
      "The API key (or the key a token acts under) is bound to other customers, or is internal only, so it can't name this one.",
    fix: "Use a key bound to this customer, or a trusted-backend key, from Settings › Keys.",
  },
  HQ_CLOUD_ACCESS_TENANT_REQUIRED: {
    ...forbidden,
    outcomeCategory: "tenant-required",
    title: "No customer selected",
    explanation:
      "The API key is bound to several customers and the request didn't say which one with x-hypequery-tenant-id.",
    fix: "Send x-hypequery-tenant-id with one of the key's customers.",
  },
  HQ_CLOUD_ACCESS_TENANT_POLICY_INVALID: {
    ...forbidden,
    outcomeCategory: "configuration-invalid",
    title: "Key's customer list is invalid",
    explanation:
      "The API key's stored customer binding is empty or malformed, so it serves no one.",
    fix: "Revoke the key and create a new one with the customers it should serve.",
  },
  HQ_CLOUD_ACCESS_TENANT_NOT_REGISTERED: {
    ...forbidden,
    title: "Customer not registered",
    explanation:
      "This project doesn't have this tenant key in its customers, and it only accepts registered customers (or the token's sign-in no longer matches one).",
    fix: "Add the customer in Settings › Customer access › Customers, or let new customers register on first use.",
  },
  HQ_CLOUD_ACCESS_TENANT_DISABLED: {
    ...forbidden,
    title: "Customer disabled",
    explanation:
      "The customer is disabled or was removed, so its users, API keys and MCP connections are all refused, whatever their tokens say.",
    fix: "Enable the customer in Settings › Customer access › Customers if it should have access.",
  },
  HQ_CLOUD_ACCESS_TENANT_LIMIT_REACHED: {
    ...forbidden,
    title: "First-use customer limit reached",
    explanation:
      "The customer isn't registered yet, and this project already holds the most customers registered on first use.",
    fix: "Register the customer explicitly in Settings › Customer access › Customers, or remove customers you no longer serve.",
  },
  HQ_CLOUD_GATEWAY_RATE_LIMITED: {
    outcomeCategory: "gateway-capacity",
    callerResponse: "rate-limited",
    title: "Project rate limit",
    explanation: "Too many requests for this key or project in a short window.",
    fix: "Back off and retry after Retry-After; spread bursts out.",
  },
  HQ_CLOUD_USER_RATE_LIMITED: {
    outcomeCategory: "gateway-capacity",
    callerResponse: "rate-limited",
    title: "User rate limit",
    explanation: "One signed-in user made too many MCP calls in a short window.",
    fix: "Back off and retry after Retry-After.",
  },
  HQ_CLOUD_USER_DAILY_QUOTA_EXCEEDED: {
    outcomeCategory: "gateway-capacity",
    callerResponse: "quota-exceeded",
    title: "User daily quota",
    explanation: "One signed-in user reached today's query allowance.",
    fix: "Wait for the reset at 00:00 UTC, or raise the per-user allowance.",
  },
  HQ_CLOUD_TENANT_RATE_LIMITED: {
    outcomeCategory: "gateway-capacity",
    callerResponse: "rate-limited",
    title: "Customer rate limit",
    explanation: "This customer's requests exceeded its per-minute rate.",
    fix: "Back off and retry after Retry-After, or raise the customer's rate in Settings › Customer access › Limits.",
  },
  HQ_CLOUD_TENANT_DAILY_QUOTA_EXCEEDED: {
    outcomeCategory: "gateway-capacity",
    callerResponse: "quota-exceeded",
    title: "Customer daily quota",
    explanation: "This customer reached today's query allowance.",
    fix: "Wait for the reset at 00:00 UTC, or raise the customer's daily quota in Settings › Customer access › Limits.",
  },
  HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED: {
    outcomeCategory: "gateway-capacity",
    callerResponse: "plan-exhausted",
    title: "Plan executions used up",
    explanation:
      "The organisation used the executions its plan includes: the trial's 100,000 in total, or a paid plan's month.",
    fix: "Upgrade the plan, or book a call to extend the trial; a paid plan's allowance also renews on the 1st (UTC).",
  },
};

/** The refusal code for a tenant the credential's policy can't resolve. */
export function tenantResolutionRefusal(
  reason: Extract<TenantResolution, { ok: false }>["reason"],
): AccessRefusalCode {
  switch (reason) {
    case "missing":
      return "HQ_CLOUD_ACCESS_TENANT_REQUIRED";
    case "forbidden":
      return "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED";
    case "invalid-policy":
      return "HQ_CLOUD_ACCESS_TENANT_POLICY_INVALID";
  }
}

export function isAccessRefusalCode(value: unknown): value is AccessRefusalCode {
  return (ACCESS_REFUSAL_CODES as readonly unknown[]).includes(value);
}

/** The explanation for a stored failure code, when it is one of these. */
export function refusalReasonFor(
  failureCode: string | null | undefined,
): (RefusalReason & { readonly code: AccessRefusalCode | LimitRefusalCode }) | null {
  if (!failureCode || !Object.hasOwn(REFUSAL_REASONS, failureCode)) return null;
  const code = failureCode as AccessRefusalCode | LimitRefusalCode;
  return { ...REFUSAL_REASONS[code], code };
}
