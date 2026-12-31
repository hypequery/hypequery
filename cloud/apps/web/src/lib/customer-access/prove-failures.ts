/**
 * Why a Customer access check failed, each named for the member in one
 * sentence, rather than the gateway's deliberately vague 401 or 403.
 * The gateway stays vague to end users; these are only shown in the app.
 */
export type ProveFailure =
  | { readonly code: "access-not-chosen" }
  | { readonly code: "no-release" }
  | { readonly code: "no-scoped-dataset" }
  | { readonly code: "issuer-missing" }
  | { readonly code: "jwks-unreachable"; readonly jwksUri: string }
  | { readonly code: "token-unreadable" }
  | { readonly code: "issuer-mismatch"; readonly expected: string; readonly actual: string | null }
  | {
      readonly code: "audience-mismatch";
      readonly expected: string;
      readonly actual: readonly string[];
    }
  | { readonly code: "algorithm-not-allowed"; readonly algorithm: string | null }
  | { readonly code: "token-expired" }
  | { readonly code: "token-lifetime-too-long"; readonly maxSeconds: number }
  | { readonly code: "signature-invalid" }
  | { readonly code: "tenant-claim-missing"; readonly claim: string }
  | { readonly code: "subject-claim-missing"; readonly claim: string }
  | { readonly code: "tenant-invalid"; readonly tenantId: string }
  | { readonly code: "tenant-not-registered"; readonly tenantId: string }
  | { readonly code: "tenant-disabled"; readonly tenantId: string }
  | { readonly code: "tenant-not-allowed-by-key"; readonly tenantId: string }
  | { readonly code: "origin-not-listed"; readonly origin: string }
  | { readonly code: "permission-set-missing" }
  | { readonly code: "permission-set-unknown"; readonly name: string }
  | { readonly code: "dataset-not-in-permission-set"; readonly dataset: string }
  | { readonly code: "server-key-missing" }
  | { readonly code: "server-key-revoked" }
  | { readonly code: "signing-not-configured" }
  | { readonly code: "token-rejected" }
  | { readonly code: "tenant-forbidden"; readonly tenantId: string }
  | { readonly code: "query-failed"; readonly status: number; readonly message: string }
  | { readonly code: "no-tenant-answered"; readonly dataset: string }
  | {
      readonly code: "no-tenant-unverified";
      readonly dataset: string;
      readonly status: number;
      readonly message: string;
    };

export type ProveFailureCode = ProveFailure["code"];

/** The sentence a member reads: what went wrong, and where to fix it. */
export function describeProveFailure(failure: ProveFailure): string {
  switch (failure.code) {
    case "access-not-chosen":
      return "Choose how your app knows who's signed in before testing it.";
    case "no-release":
      return "Nothing is published yet. Deploy a release, then prove it.";
    case "no-scoped-dataset":
      return "No published dataset is scoped by customer, so there is no customer filter to prove. Add tenantKey to a dataset and deploy again.";
    case "issuer-missing":
      return "No identity provider is saved yet. Save it under How your app knows who's signed in first.";
    case "jwks-unreachable":
      return `hypequery couldn't fetch your key set at ${failure.jwksUri}. Check the JWKS URL is public https and returns a JSON keys array.`;
    case "token-unreadable":
      return "That isn't a signed JWT. Paste the token your app sends, three base64url parts separated by dots.";
    case "issuer-mismatch":
      return `The token was issued by ${failure.actual ?? "nobody (no iss claim)"}, but Settings › Customer access › Setup expects ${failure.expected}. Fix the issuer under How your app knows who's signed in.`;
    case "audience-mismatch":
      return `The token's audience is ${failure.actual.length ? failure.actual.join(", ") : "missing"}, but Settings › Customer access › Setup expects ${failure.expected}. Change the audience under How your app knows who's signed in, or request a token for that audience.`;
    case "algorithm-not-allowed":
      return `The token is signed with ${failure.algorithm ?? "no algorithm"}, which this issuer doesn't allow. Use an asymmetric key (RS, PS, ES or EdDSA) and list it under How your app knows who's signed in.`;
    case "token-expired":
      return "The token has expired. Paste a fresh one from your app.";
    case "token-lifetime-too-long":
      return `The token lives longer than the ${failure.maxSeconds} seconds allowed. Shorten it in your provider, or raise the maximum lifetime under How your app knows who's signed in.`;
    case "signature-invalid":
      return "The token's signature doesn't match any key in your key set. Check the JWKS URL belongs to the provider that issued it.";
    case "tenant-claim-missing":
      return `The token has no ${failure.claim} claim, so hypequery can't tell which customer the user belongs to. Add it in your identity provider, or change the tenant claim under How your app knows who's signed in.`;
    case "subject-claim-missing":
      return `The token has no usable ${failure.claim} claim, so hypequery can't tell which user is signed in. Use a token with one, or change the subject claim.`;
    case "tenant-invalid":
      return `"${failure.tenantId}" isn't a valid customer ID. Use letters, digits, dots, colons, dashes and underscores, at most 128 characters.`;
    case "tenant-not-registered":
      return `"${failure.tenantId}" isn't registered, and this project only accepts registered customers. Add it to your customers, or let new customers register on first use.`;
    case "tenant-disabled":
      return `"${failure.tenantId}" is disabled, so its users are refused. Enable it in your customers first.`;
    case "tenant-not-allowed-by-key":
      return `The server key can't name "${failure.tenantId}": it is bound to other customers. Create a new one under Server key.`;
    case "origin-not-listed":
      return `${failure.origin} isn't an allowed origin, so browsers there are refused. Add it under Where your app runs.`;
    case "permission-set-missing":
      return "No permission set says what signed-in users may see. Create one in Settings › Customer access › Permission sets.";
    case "permission-set-unknown":
      return `The token names the permission set "${failure.name}", which this project doesn't have. Create it in Settings › Customer access › Permission sets, or change the claim in your identity provider.`;
    case "dataset-not-in-permission-set":
      return `The permission set doesn't include ${failure.dataset}, so its users can't query it. Choose a set that covers it, or use All datasets.`;
    case "server-key-missing":
      return "There is no server key for this option yet. Create one under Server key.";
    case "server-key-revoked":
      return "The server key for this option was revoked or has expired. Create a new one under Server key.";
    case "signing-not-configured":
      return "This hypequery deployment can't sign tokens (EMBED_TOKEN_SIGNING_KEYS isn't set). Ask whoever runs it to configure embed signing keys.";
    case "token-rejected":
      return "The gateway rejected the token as invalid or expired. Check the issuer, audience and key set under How your app knows who's signed in.";
    case "tenant-forbidden":
      return `The gateway refused "${failure.tenantId}": the customer is disabled, or the permission set was removed. Check both and try again.`;
    case "query-failed":
      return `The query reached the gateway but failed (${failure.status}): ${failure.message}`;
    case "no-tenant-answered":
      return `A call naming no customer was answered by ${failure.dataset}, so it isn't scoped as hypequery thought. Stop and check its tenantKey before your app goes live.`;
    case "no-tenant-unverified":
      return `A call to ${failure.dataset} naming no customer failed for another reason (${failure.status}: ${failure.message}), so hypequery couldn't confirm it is refused for having no customer. Fix that and try again.`;
  }
}

type GatewayBody = {
  readonly error?: {
    readonly code?: unknown;
    readonly message?: unknown;
    readonly details?: { readonly code?: unknown; readonly category?: unknown };
  };
};

/**
 * The named failure for a gateway response to the proving query. The gateway
 * answers with codes in `error.code` (its own refusals) or `error.details.code`
 * (Serve-shaped dataset failures); anything unrecognised keeps its message.
 */
export function failureFromGatewayResponse(
  status: number,
  body: unknown,
  context: { readonly origin: string | null; readonly tenantId: string; readonly dataset: string },
): ProveFailure {
  const error = (body as GatewayBody | null)?.error;
  const code =
    typeof error?.code === "string"
      ? error.code
      : typeof error?.details?.code === "string"
        ? error.details.code
        : null;
  const message = typeof error?.message === "string" ? error.message : `HTTP ${status}`;
  if (code === "HQ_CLOUD_EMBED_ORIGIN_NOT_ALLOWED") {
    return { code: "origin-not-listed", origin: context.origin ?? "This origin" };
  }
  if (code === "HQ_CLOUD_GATEWAY_UNAUTHENTICATED") return { code: "token-rejected" };
  if (code === "HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN") {
    return { code: "tenant-forbidden", tenantId: context.tenantId };
  }
  if (code === "HQ_CLOUD_EMBED_NOT_CONFIGURED") return { code: "signing-not-configured" };
  // A permission set that leaves the dataset out hides its path entirely.
  if (status === 404 && code === "HQ_CLOUD_GATEWAY_NOT_FOUND") {
    return { code: "dataset-not-in-permission-set", dataset: context.dataset };
  }
  return { code: "query-failed", status, message };
}
