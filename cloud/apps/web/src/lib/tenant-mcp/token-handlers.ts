import { SYSTEM_ACTOR } from "@/lib/audit/events";
import { isEmbedTenantEnabled } from "@/lib/embed-access/store";
import { resolveEmbedPrincipal } from "@/lib/embed-tokens/authenticate";
import { sameConstraints } from "@/lib/embed-tokens/same-constraints";
import { readBoundedBody } from "@/lib/http/bounded-body";
import { CUSTOMER_MCP_PATH } from "@/lib/endpoints/customer-paths";
import { MCP_REQUIRED_SCOPE } from "@/lib/endpoints/mcp-scope";
import type { EncryptedSecretPayload } from "@/lib/secrets/cipher";
import { secretCipherForRuntime } from "@/lib/secrets/runtime-cipher";
import type { TenantOAuthContext } from "./authorize-handlers";
import {
  forgetTenantMcpAuthorization,
  redeemTenantMcpCode,
  type TenantMcpTokenScope,
} from "./authorization-store";
import { presentedClient, type PresentedClient } from "./client-registration";
import { authenticateTenantMcpClient } from "./client-store";
import {
  TENANT_MCP_REAUTHENTICATE_AFTER_MS,
  findTenantMcpTokenFamily,
  issueTenantMcpTokens,
  readTenantMcpRefreshToken,
  releaseTenantMcpRefreshToken,
  revokeTenantMcpGrant,
  revokeTenantMcpGrantsForTenant,
  revokeTenantMcpTokenFamily,
  rotateTenantMcpRefreshToken,
  setTenantMcpUpstreamRefreshToken,
  upsertTenantMcpGrant,
} from "./grant-store";
import { oauthError, oauthJson } from "./http";
import { decryptUpstreamRefreshToken, encryptUpstreamRefreshToken } from "./oidc-client-store";
import { verifyPkceS256 } from "@/lib/secrets/pkce";
import { isTenantMcpSecret } from "./tokens";
import { refreshUpstream } from "./upstream";
import { permissionSetIdForClaims, upstreamClient, verifySignInIdToken } from "./upstream-sign-in";

const MAX_FORM_BYTES = 16 * 1024;

/** A form-encoded token or revocation request within its bound, or null. */
export async function readTenantTokenForm(request: Request): Promise<URLSearchParams | null> {
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/x-www-form-urlencoded\b/i.test(type)) return null;
  try {
    return new URLSearchParams(await readBoundedBody(request, MAX_FORM_BYTES));
  } catch {
    return null;
  }
}

/**
 * A token endpoint for tenant sign-ins: the customer origin's for its own
 * project, or the hypequery app's for every project's app sign-ins.
 * The code or refresh token names the project; the endpoint only says whose
 * codes it may read and how to load that project's sign-in.
 */
export type TenantTokenEndpoint = {
  readonly scope: TenantMcpTokenScope;
  /** The sign-in of a project this endpoint serves, or null. */
  readonly contextFor: (projectId: string) => Promise<TenantOAuthContext | null>;
  /** The `scope` returned with tokens. */
  readonly tokenScope: string;
};

/** The customer origin's own token endpoint: its project, its sign-in, nothing else. */
function customerOriginEndpoint(context: TenantOAuthContext): TenantTokenEndpoint {
  return {
    scope: { audience: "customer_origin", projectId: context.signIn.projectId },
    contextFor: async (projectId) => (projectId === context.signIn.projectId ? context : null),
    tokenScope: MCP_REQUIRED_SCOPE,
  };
}

function tokenResponse(
  tokens: NonNullable<Awaited<ReturnType<typeof issueTenantMcpTokens>>>,
  endpoint: TenantTokenEndpoint,
) {
  return oauthJson({
    access_token: tokens.accessToken,
    token_type: "Bearer",
    expires_in: tokens.expiresIn,
    refresh_token: tokens.refreshToken,
    scope: endpoint.tokenScope,
  });
}

/** POST /oauth/token: authorization_code and refresh_token (OAuth 2.1 §4.1.3, §4.3). */
export async function handleTenantToken(request: Request, context: TenantOAuthContext) {
  const form = await readTenantTokenForm(request);
  if (!form) return oauthError("invalid_request", "Send a form-encoded token request.");
  const client = presentedClient(request, form);
  if (!client?.clientId) return oauthError("invalid_client", "Identify the client.");
  const resource = form.get("resource");
  if (resource !== null && resource !== `${context.origin}${CUSTOMER_MCP_PATH}`) {
    return oauthError("invalid_target", "Tokens are only issued for this origin's MCP endpoint.");
  }
  const authenticated = () =>
    authenticateTenantMcpClient(context.signIn.projectId, client.clientId!, client);
  return exchangeTenantMcpGrant(
    customerOriginEndpoint(context),
    form,
    client.clientId,
    authenticated,
  );
}

/** authorization_code or refresh_token at `endpoint`, once the client is identified. */
export async function exchangeTenantMcpGrant(
  endpoint: TenantTokenEndpoint,
  form: URLSearchParams,
  clientId: string,
  authenticated: () => Promise<boolean>,
) {
  switch (form.get("grant_type")) {
    case "authorization_code":
      return redeemCode(form, clientId, authenticated, endpoint);
    case "refresh_token":
      return refresh(form, clientId, authenticated, endpoint);
    default:
      return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
  }
}

async function redeemCode(
  form: URLSearchParams,
  clientId: string,
  authenticated: () => Promise<boolean>,
  endpoint: TenantTokenEndpoint,
) {
  const code = form.get("code");
  if (code === null || !isTenantMcpSecret("code", code)) {
    return oauthError("invalid_grant", "The code is invalid or expired.");
  }
  // Spent first, whatever follows: a code is never good twice.
  const signIn = await redeemTenantMcpCode(endpoint.scope, code);
  if (!signIn) return oauthError("invalid_grant", "The code is invalid or expired.");
  try {
    const context = await endpoint.contextFor(signIn.projectId);
    if (!context) return oauthError("invalid_grant", "The code is invalid or expired.");
    if (signIn.clientId !== clientId || !(await authenticated())) {
      return oauthError("invalid_client", "The client doesn't match the code.");
    }
    if (form.get("redirect_uri") !== signIn.redirectUri) {
      return oauthError("invalid_grant", "The redirect URI doesn't match the authorization.");
    }
    if (!verifyPkceS256(form.get("code_verifier"), signIn.codeChallenge)) {
      return oauthError("invalid_grant", "The PKCE code verifier doesn't match.");
    }
    if (!signIn.subject || !signIn.tenantKey || !signIn.permissionSetId) {
      return oauthError("invalid_grant", "The code is invalid or expired.");
    }
    const grantId = await upsertTenantMcpGrant({
      projectId: context.signIn.projectId,
      oidcClientId: context.signIn.oidcClientId,
      issuer: context.signIn.issuer,
      subject: signIn.subject,
      subjectLabel: signIn.subjectLabel,
      tenantKey: signIn.tenantKey,
      permissionSetId: signIn.permissionSetId,
      constraints: signIn.constraints ?? [],
      clientId: signIn.clientId,
      clientName: signIn.clientName,
      upstreamRefreshToken: signIn.upstreamRefreshToken,
      audience: endpoint.scope.audience,
    });
    // Null when the grant was revoked since the upsert above.
    const tokens = await issueTenantMcpTokens(grantId);
    if (!tokens) return oauthError("invalid_grant", "The code is invalid or expired.");
    return tokenResponse(tokens, endpoint);
  } finally {
    await forgetTenantMcpAuthorization(signIn.id);
  }
}

/**
 * Renews access. Every refresh re-checks that the grant is live, the OIDC
 * sign-in and JWT issuer it came through are still configured, the issuer's
 * credential, the tenant and the permission set are all still good, and, when
 * the provider gave a refresh token, that the provider still renews the user.
 * Without one, the user signs in again twelve hours after they last did.
 *
 * A refresh token presented twice ends its whole family (OAuth 2.1 §4.3.1).
 */
async function refresh(
  form: URLSearchParams,
  clientId: string,
  authenticated: () => Promise<boolean>,
  endpoint: TenantTokenEndpoint,
) {
  const presented = form.get("refresh_token");
  const invalid = () => oauthError("invalid_grant", "The refresh token is invalid or expired.");
  if (presented === null || !isTenantMcpSecret("refresh", presented)) return invalid();
  const token = await readTenantMcpRefreshToken(endpoint.scope, presented);
  if (!token) return invalid();
  if (token.clientId !== clientId) {
    return oauthError("invalid_client", "The client doesn't match the refresh token.");
  }
  // A spent, revoked or expired token is refused before the client secret is
  // checked, so an old token can't be used to guess the secret.
  if (token.rotatedAt !== null) {
    // Reuse: someone holds a copy. End every token descended from this sign-in.
    // Intended (OAuth 2.1 §4.3.1): this needs no client secret, so a rotated
    // token and the public client_id are enough to end the family.
    await revokeTenantMcpTokenFamily(token.familyId);
    return invalid();
  }
  const now = new Date();
  if (token.tokenRevokedAt !== null || token.grantRevokedAt !== null || token.expiresAt <= now) {
    return invalid();
  }
  if (!(await authenticated())) {
    return oauthError("invalid_client", "The client doesn't match the refresh token.");
  }
  const context = await endpoint.contextFor(token.projectId);
  if (!context) return invalid();
  const { signIn } = context;
  if (token.oidcClientId !== signIn.oidcClientId || token.issuer !== signIn.issuer) {
    return invalid();
  }

  const principal = await resolveEmbedPrincipal(
    {
      credentialId: signIn.credentialId,
      subject: token.subject,
      tenantId: token.tenantKey,
      permissionSetId: token.permissionSetId,
      constraints: token.constraints,
    },
    context.target,
    undefined,
    { registerTenant: async () => undefined },
  );
  if (!principal.ok) {
    if (!(await isEmbedTenantEnabled(signIn.projectId, token.tenantKey))) {
      await revokeTenantMcpGrantsForTenant(
        signIn.projectId,
        token.tenantKey,
        SYSTEM_ACTOR,
        "tenant-disabled",
      );
    }
    return invalid();
  }

  if (
    !token.upstreamRefreshToken &&
    now.getTime() - token.authenticatedAt.getTime() > TENANT_MCP_REAUTHENTICATE_AFTER_MS
  ) {
    return oauthError("invalid_grant", "Sign in again.");
  }

  // Spent before the provider is asked, so only one request ever presents the
  // provider's refresh token: with a provider that rotates it, a second would
  // present a stale one and be refused, ending the grant.
  if (!(await rotateTenantMcpRefreshToken(token.tokenId, now))) {
    // Another request spent it first: treat as reuse.
    await revokeTenantMcpTokenFamily(token.familyId);
    return invalid();
  }
  if (token.upstreamRefreshToken) {
    const renewed = await renewUpstream(token, context).catch(async (error: unknown) => {
      await releaseTenantMcpRefreshToken(token.tokenId, now);
      throw error;
    });
    if (renewed === "unavailable") {
      // Nothing was decided: the client keeps its refresh token and retries.
      await releaseTenantMcpRefreshToken(token.tokenId, now);
      return oauthError("temporarily_unavailable", "The sign-in provider couldn't renew access.");
    }
    if (renewed !== "ok") return renewed;
  }
  // Null when the family or grant was revoked since the rotation above.
  const tokens = await issueTenantMcpTokens(
    token.grantId,
    { familyId: token.familyId, tokenId: token.tokenId },
    now,
  );
  return tokens ? tokenResponse(tokens, endpoint) : invalid();
}

/**
 * Asks the customer's provider to renew the user. Refused, the grant ends;
 * unreachable, or its keys unreadable, `"unavailable"`, for the caller to hand
 * the refresh token back.
 * A new ID token must still name the same user, tenant, permission set and
 * constraints; anything else is a different grant, so the user signs in again.
 */
async function renewUpstream(
  token: NonNullable<Awaited<ReturnType<typeof readTenantMcpRefreshToken>>>,
  context: TenantOAuthContext,
): Promise<"ok" | "unavailable" | Response> {
  const { signIn } = context;
  const cipher = secretCipherForRuntime();
  const renewed = await refreshUpstream(
    await upstreamClient(signIn, cipher),
    await decryptUpstreamRefreshToken(
      cipher,
      signIn,
      token.upstreamRefreshToken as EncryptedSecretPayload,
    ),
  );
  if (!renewed.ok) {
    if (renewed.reason === "unavailable") return "unavailable";
    await revokeTenantMcpGrant(signIn.projectId, token.grantId, SYSTEM_ACTOR, "provider-refused");
    return oauthError("invalid_grant", "The sign-in provider no longer renews this user.");
  }
  // Kept first: a provider that rotates its refresh token has already ended the
  // old one, so whatever stops us below, a retry must present this one.
  if (renewed.refreshToken) {
    await setTenantMcpUpstreamRefreshToken(
      token.grantId,
      await encryptUpstreamRefreshToken(cipher, signIn.projectId, renewed.refreshToken),
    );
  }
  if (renewed.idToken) {
    // A refresh sends no nonce, so its ID token carries none to check.
    const claims = await verifySignInIdToken(signIn, renewed.idToken, null);
    if (claims === "keys-unavailable") return "unavailable";
    const permissionSetId = claims === null ? null : await permissionSetIdForClaims(signIn, claims);
    if (
      claims === null ||
      claims.subject !== token.subject ||
      claims.tenantId !== token.tenantKey ||
      permissionSetId !== token.permissionSetId ||
      !sameConstraints(claims.constraints, token.constraints)
    ) {
      await revokeTenantMcpGrant(signIn.projectId, token.grantId, SYSTEM_ACTOR, "claims-changed");
      return oauthError(
        "invalid_grant",
        "The user's organisation or access changed. Sign in again.",
      );
    }
  }
  return "ok";
}

/** POST /oauth/revoke (RFC 7009): ends the token's family. Always 200, as the RFC asks. */
export async function handleTenantRevoke(request: Request, context: TenantOAuthContext) {
  const form = await readTenantTokenForm(request);
  if (!form) return oauthError("invalid_request", "Send a form-encoded revocation request.");
  const client = presentedClient(request, form);
  if (!client?.clientId) return oauthError("invalid_client", "Identify the client.");
  await revokeTenantMcpToken(
    { audience: "customer_origin", projectId: context.signIn.projectId },
    form,
    client,
    () => authenticateTenantMcpClient(context.signIn.projectId, client.clientId!, client),
  );
  return oauthJson({});
}

/** Ends the family of a presented access or refresh token, when the client owns it. */
export async function revokeTenantMcpToken(
  scope: TenantMcpTokenScope,
  form: URLSearchParams,
  client: PresentedClient,
  authenticated: () => Promise<boolean>,
) {
  const token = form.get("token") ?? "";
  const kind = isTenantMcpSecret("access", token)
    ? "access"
    : isTenantMcpSecret("refresh", token)
      ? "refresh"
      : null;
  if (kind === null) return;
  const found = await findTenantMcpTokenFamily(scope, kind, token);
  // A family already ended has nothing to revoke: no secret is checked for it.
  if (found && !found.ended && found.clientId === client.clientId && (await authenticated())) {
    await revokeTenantMcpTokenFamily(found.familyId);
  }
}
