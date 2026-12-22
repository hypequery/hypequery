import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { serverEnvironment } from "@/lib/config/server-environment";
import { resolveEmbedPrincipal } from "@/lib/embed-tokens/authenticate";
import { readBoundedBody } from "@/lib/http/bounded-body";
import { CUSTOMER_MCP_PATH, CUSTOMER_OAUTH_PATHS } from "@/lib/endpoints/customer-paths";
import { secretCipherForRuntime } from "@/lib/secrets/runtime-cipher";
import type { TenantMcpAudience } from "@/db/schema";
import {
  TENANT_MCP_SIGN_IN_TTL_MS,
  abandonTenantMcpAuthorization,
  claimTenantMcpCallback,
  claimTenantMcpHandoff,
  createTenantMcpAuthorization,
  decideTenantMcpConsent,
  issueTenantMcpCode,
} from "./authorization-store";
import { clientRedirectUrl } from "./client-registration";
import { resolveTenantMcpClient } from "./client-store";
import {
  browserBindingCookie,
  clearBrowserBindingCookie,
  cspSourceFor,
  isSameOriginPost,
  isSignInRequestId,
  readBrowserBinding,
  seeOther,
  tenantResponseIssuer,
} from "./http";
import { encryptUpstreamRefreshToken, type TenantSignIn } from "./oidc-client-store";
import { consentPage, errorPage, htmlResponse } from "./pages";
import { isPkceS256Challenge } from "@/lib/secrets/pkce";
import { isTenantMcpSecret, upstreamRequestSecrets } from "./tokens";
import { exchangeUpstreamCode } from "./upstream";
import { permissionSetIdForClaims, upstreamClient, verifySignInIdToken } from "./upstream-sign-in";

/** What every tenant OAuth handler is given: the origin, its target, and its sign-in. */
export type TenantOAuthContext = {
  readonly origin: string;
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly signIn: TenantSignIn;
};

const MAX_STATE_LENGTH = 1_024;
const MAX_FORM_BYTES = 4 * 1024;

function failurePage(title: string, message: string, status = 400) {
  return htmlResponse(errorPage(title, message), { status });
}

/** A sign-in that can't continue, shown here rather than redirected. */
function expiredPage(message = "Return to your application and connect again.") {
  return failurePage("This sign-in has expired", message);
}

/**
 * An OAuth error sent back to the client's redirect URI. Only once the client
 * and that URI are known good (see `handleTenantAuthorize`).
 */
function redirectWithError(
  redirectUri: string,
  error: {
    readonly error: string;
    readonly description: string;
    readonly state: string | null;
    readonly iss: string;
  },
  headers?: Record<string, string>,
) {
  return seeOther(
    clientRedirectUrl(redirectUri, {
      error: error.error,
      error_description: error.description,
      state: error.state,
      iss: error.iss,
    }),
    headers,
  );
}

/** The `iss` a client is told (RFC 9207): see `tenantResponseIssuer`. */
function issuerFor(audience: TenantMcpAudience, context: TenantOAuthContext): string {
  return tenantResponseIssuer(audience, context.origin);
}

/** The consent screen, bound to this browser by a fresh cookie. */
function consentResponse(
  context: TenantOAuthContext,
  request: {
    readonly requestId: string;
    readonly browserToken: string;
    readonly clientName: string;
    readonly redirectUri: string;
  },
) {
  const provider = new URL(context.signIn.authorizationEndpoint);
  return htmlResponse(
    consentPage({
      requestId: request.requestId,
      clientName: request.clientName,
      redirectUri: request.redirectUri,
      customerOrigin: context.origin,
      providerHost: provider.host,
    }),
    {
      formActions: [provider.origin, cspSourceFor(request.redirectUri)].filter(
        (source): source is string => source !== null,
      ),
      headers: {
        "Set-Cookie": browserBindingCookie(
          request.requestId,
          request.browserToken,
          Math.floor(TENANT_MCP_SIGN_IN_TTL_MS / 1_000),
        ),
      },
    },
  );
}

/**
 * GET /oauth/authorize. Until the client and its redirect URI are known good,
 * failures are shown here and never redirected, so this can't be used as an
 * open redirect. After that, OAuth errors go back to the client.
 */
export async function handleTenantAuthorize(request: Request, context: TenantOAuthContext) {
  const query = new URL(request.url).searchParams;
  const clientId = query.get("client_id");
  if (!clientId) {
    return failurePage("Invalid sign-in request", "Return to your application and connect again.");
  }
  const client = await resolveTenantMcpClient(context.signIn.projectId, clientId);
  if (!client) {
    return failurePage(
      "Unknown application",
      "This application isn't registered here. Return to it and connect again.",
    );
  }
  const requested = query.get("redirect_uri");
  const redirectUri =
    requested ?? (client.redirectUris.length === 1 ? client.redirectUris[0]! : null);
  // Exact string match against what the client registered (OAuth 2.1 §4.1.1).
  if (redirectUri === null || !client.redirectUris.includes(redirectUri)) {
    return failurePage(
      "Invalid sign-in request",
      "The application's return address isn't one it registered.",
    );
  }

  const state = query.get("state");
  const back = (error: string, description: string) =>
    redirectWithError(redirectUri, { error, description, state, iss: context.origin });
  if (state !== null && state.length > MAX_STATE_LENGTH) {
    return back("invalid_request", "The state is too long.");
  }
  if (query.get("response_type") !== "code") {
    return back("unsupported_response_type", "Only the authorization code flow is supported.");
  }
  const challenge = query.get("code_challenge");
  if (query.get("code_challenge_method") !== "S256" || !isPkceS256Challenge(challenge)) {
    return back("invalid_request", "PKCE with S256 is required.");
  }
  const resource = query.get("resource");
  if (resource !== null && resource !== `${context.origin}${CUSTOMER_MCP_PATH}`) {
    return back("invalid_target", "Tokens are only issued for this origin's MCP endpoint.");
  }

  let created;
  try {
    created = await createTenantMcpAuthorization(context.signIn.projectId, {
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUri,
      clientState: state,
      codeChallenge: challenge,
    });
  } catch {
    return back("temporarily_unavailable", "Too many sign-ins are in progress. Try again later.");
  }
  return consentResponse(context, {
    requestId: created.requestId,
    browserToken: created.browserToken,
    clientName: client.clientName,
    redirectUri,
  });
}

/**
 * GET /oauth/authorize/app: a customer chose this company in the
 * hypequery app, which recorded the sign-in and sent the browser here with a
 * one-time token. Spending it binds the sign-in to this browser, then the
 * customer sees the same consent screen and provider as any tenant sign-in.
 * Nothing here redirects until the sign-in is found, so it is no open redirect.
 */
export async function handleTenantAppHandoff(request: Request, context: TenantOAuthContext) {
  const query = new URL(request.url).searchParams;
  const requestId = query.get("request");
  const handoff = query.get("handoff");
  const expired = () => expiredPage("Return to your AI assistant and connect to hypequery again.");
  if (!isSignInRequestId(requestId) || handoff === null || !isTenantMcpSecret("browser", handoff)) {
    return expired();
  }
  const claimed = await claimTenantMcpHandoff(context.signIn.projectId, requestId, handoff);
  if (!claimed) return expired();
  return consentResponse(context, {
    requestId: claimed.id,
    browserToken: claimed.browserToken,
    clientName: claimed.clientName,
    redirectUri: claimed.redirectUri,
  });
}

/**
 * POST /oauth/authorize/confirm, from the consent page. Only a same-origin
 * post from the browser holding the sign-in's cookie counts, so a link can't
 * skip the consent screen and a page elsewhere can't submit it.
 */
export async function handleTenantConfirm(request: Request, context: TenantOAuthContext) {
  const expired = () => expiredPage();
  if (!isSameOriginPost(request, context.origin)) return expired();
  let form: URLSearchParams;
  try {
    form = new URLSearchParams(await readBoundedBody(request, MAX_FORM_BYTES));
  } catch {
    return expired();
  }
  const requestId = form.get("request");
  const decision = form.get("decision");
  if (!isSignInRequestId(requestId) || (decision !== "allow" && decision !== "deny")) {
    return expired();
  }
  const browserToken = readBrowserBinding(request, requestId);
  if (!browserToken) return expired();
  const decided = await decideTenantMcpConsent(
    context.signIn.projectId,
    requestId,
    browserToken,
    decision === "allow",
  );
  if (!decided) return expired();
  if (!decided.upstreamState) {
    return redirectWithError(
      decided.redirectUri,
      {
        error: "access_denied",
        description: "The user cancelled the connection.",
        state: decided.clientState,
        iss: issuerFor(decided.audience, context),
      },
      { "Set-Cookie": clearBrowserBindingCookie(requestId) },
    );
  }
  const secrets = upstreamRequestSecrets(serverEnvironment().authSecret, decided.upstreamState);
  const authorize = new URL(context.signIn.authorizationEndpoint);
  for (const [key, value] of Object.entries({
    response_type: "code",
    client_id: context.signIn.clientId,
    redirect_uri: `${context.origin}${CUSTOMER_OAUTH_PATHS.callback}`,
    scope: context.signIn.scopes.join(" "),
    state: decided.upstreamState,
    nonce: secrets.nonce,
    code_challenge: secrets.codeChallenge,
    code_challenge_method: "S256",
  })) {
    authorize.searchParams.set(key, value);
  }
  return seeOther(authorize.toString());
}

/**
 * GET /oauth/callback, where the customer's provider returns the browser.
 * Exchanges its code, verifies the ID token, applies the tenant registry and
 * permission set exactly as a customer JWT would, and hands the MCP client a
 * code. Any failure ends the sign-in.
 */
export async function handleTenantCallback(request: Request, context: TenantOAuthContext) {
  const query = new URL(request.url).searchParams;
  const upstreamState = query.get("state");
  if (upstreamState === null || upstreamState.length > 256) return expiredPage();
  const claimed = await claimTenantMcpCallback(
    context.signIn.projectId,
    upstreamState,
    (requestId) => readBrowserBinding(request, requestId),
  );
  if (!claimed) return expiredPage();
  const clearCookie = { "Set-Cookie": clearBrowserBindingCookie(claimed.id) };
  const fail = async (error: string, description: string) => {
    await abandonTenantMcpAuthorization(claimed.id);
    return redirectWithError(
      claimed.redirectUri,
      { error, description, state: claimed.clientState, iss: issuerFor(claimed.audience, context) },
      clearCookie,
    );
  };

  const upstreamCode = query.get("code");
  if (query.get("error") !== null || upstreamCode === null || upstreamCode.length > 4_096) {
    return fail("access_denied", "Sign-in was cancelled or refused.");
  }
  const { signIn } = context;
  const secrets = upstreamRequestSecrets(serverEnvironment().authSecret, upstreamState);
  const cipher = secretCipherForRuntime();
  const exchanged = await exchangeUpstreamCode(await upstreamClient(signIn, cipher), {
    code: upstreamCode,
    redirectUri: `${context.origin}${CUSTOMER_OAUTH_PATHS.callback}`,
    codeVerifier: secrets.codeVerifier,
  });
  if (!exchanged.ok) {
    return exchanged.reason === "rejected"
      ? fail("access_denied", "The sign-in provider refused the sign-in.")
      : fail("temporarily_unavailable", "The sign-in provider couldn't complete the sign-in.");
  }
  const claims = exchanged.idToken
    ? await verifySignInIdToken(signIn, exchanged.idToken, secrets.nonce)
    : null;
  if (claims === "keys-unavailable") {
    return fail("temporarily_unavailable", "The sign-in provider's keys couldn't be read.");
  }
  if (!claims) {
    return fail(
      "access_denied",
      "The sign-in couldn't be verified, or it didn't name the user's organisation.",
    );
  }
  const permissionSetId = await permissionSetIdForClaims(signIn, claims);
  if (permissionSetId === null) {
    return fail("access_denied", "The user's access level isn't set up here.");
  }
  // The same checks a customer JWT gets: the issuer's credential is live, it
  // may serve this tenant, and the tenant is registered (on first use when
  // the project allows it) and enabled.
  const principal = await resolveEmbedPrincipal(
    {
      credentialId: signIn.credentialId,
      subject: claims.subject,
      tenantId: claims.tenantId,
      permissionSetId,
      constraints: claims.constraints,
    },
    context.target,
    undefined,
  );
  if (!principal.ok) {
    return fail("access_denied", "The user's organisation doesn't have access here.");
  }
  const code = await issueTenantMcpCode(claimed.id, {
    subject: claims.subject,
    subjectLabel: claims.label,
    tenantKey: principal.tenantId,
    permissionSetId,
    constraints: claims.constraints,
    upstreamRefreshToken: exchanged.refreshToken
      ? await encryptUpstreamRefreshToken(cipher, signIn.projectId, exchanged.refreshToken)
      : null,
  });
  if (!code) return fail("server_error", "The sign-in couldn't be completed.");
  return seeOther(
    clientRedirectUrl(claimed.redirectUri, {
      code,
      state: claimed.clientState,
      iss: issuerFor(claimed.audience, context),
    }),
    clearCookie,
  );
}
