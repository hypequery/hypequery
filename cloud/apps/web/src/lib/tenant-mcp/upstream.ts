import { PublicFetchError, publicHttpsRequest } from "@/lib/http/public-https-get";

const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024;
const TOKEN_TIMEOUT_MS = 5_000;
const MAX_UPSTREAM_TOKEN_LENGTH = 16_384;

/** The app's registration at the customer's provider. */
export type UpstreamClient = {
  readonly tokenEndpoint: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly tokenEndpointAuthMethod: "client_secret_basic" | "client_secret_post";
};

export type UpstreamTokenResult =
  | {
      readonly ok: true;
      readonly idToken: string | null;
      /** A new refresh token, when the provider issued or rotated one. */
      readonly refreshToken: string | null;
    }
  /**
   * `rejected`: the provider refused this user (their session or consent is gone).
   * `unavailable`: it couldn't be reached or failed, or it refused our client
   * rather than the user; nothing is known about the user.
   */
  | { readonly ok: false; readonly reason: "rejected" | "unavailable" };

/**
 * OAuth errors about us or the provider, never about the user: an expired
 * client secret or a wrong setting must not read as every user being refused.
 */
const NOT_ABOUT_THE_USER = new Set([
  "invalid_client",
  "unauthorized_client",
  "invalid_request",
  "invalid_scope",
  "unsupported_grant_type",
  "server_error",
  "temporarily_unavailable",
]);

/** The `error` of a refused token request (RFC 6749 §5.2), if it sent one. */
function oauthErrorOf(body: string): string | null {
  try {
    const error = (JSON.parse(body) as { error?: unknown } | null)?.error;
    return typeof error === "string" ? error : null;
  } catch {
    return null;
  }
}

/** Whether a refused token request (3xx or 4xx) refused the user, or only us. */
function refusal(status: number, body: string): "rejected" | "unavailable" {
  const error = oauthErrorOf(body);
  const aboutTheUser =
    error === null ? status === 400 || status === 403 : !NOT_ABOUT_THE_USER.has(error);
  if (aboutTheUser) return "rejected";
  // The customer's sign-in settings need fixing; `error` is null or from the list above.
  console.error("Tenant sign-in: the provider refused our client.", { status, error });
  return "unavailable";
}

export type SendRequest = typeof publicHttpsRequest;

/** RFC 6749 §2.3.1: both parts form-encoded before Basic encoding. */
function basicCredentials(clientId: string, secret: string): string {
  const encode = (value: string) => encodeURIComponent(value).replace(/%20/g, "+");
  return Buffer.from(`${encode(clientId)}:${encode(secret)}`).toString("base64");
}

function boundedToken(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_UPSTREAM_TOKEN_LENGTH
    ? value
    : null;
}

async function requestTokens(
  client: UpstreamClient,
  grant: Readonly<Record<string, string>>,
  send: SendRequest,
): Promise<UpstreamTokenResult> {
  const form = new URLSearchParams(grant);
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (client.tokenEndpointAuthMethod === "client_secret_basic") {
    headers.Authorization = `Basic ${basicCredentials(client.clientId, client.clientSecret)}`;
  } else {
    form.set("client_id", client.clientId);
    form.set("client_secret", client.clientSecret);
  }
  let response;
  try {
    // Through the public-address guard: the endpoint is customer configuration.
    response = await send(client.tokenEndpoint, {
      method: "POST",
      headers,
      body: form.toString(),
      maxBytes: MAX_TOKEN_RESPONSE_BYTES,
      timeoutMs: TOKEN_TIMEOUT_MS,
    });
  } catch (error) {
    if (error instanceof PublicFetchError) return { ok: false, reason: "unavailable" };
    throw error;
  }
  if (response.status >= 500 || response.status === 429) {
    return { ok: false, reason: "unavailable" };
  }
  if (response.status < 200 || response.status >= 300) {
    return { ok: false, reason: refusal(response.status, response.body) };
  }
  let body: unknown;
  try {
    body = JSON.parse(response.body);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (!body || typeof body !== "object") return { ok: false, reason: "unavailable" };
  const record = body as Record<string, unknown>;
  return {
    ok: true,
    idToken: boundedToken(record.id_token),
    refreshToken: boundedToken(record.refresh_token),
  };
}

/** Exchanges the code the provider sent to our callback (Core §3.1.3.1). */
export function exchangeUpstreamCode(
  client: UpstreamClient,
  input: { readonly code: string; readonly redirectUri: string; readonly codeVerifier: string },
  send: SendRequest = publicHttpsRequest,
): Promise<UpstreamTokenResult> {
  return requestTokens(
    client,
    {
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.redirectUri,
      code_verifier: input.codeVerifier,
    },
    send,
  );
}

/** Renews against the provider, so access ends soon after the customer ends it. */
export function refreshUpstream(
  client: UpstreamClient,
  refreshToken: string,
  send: SendRequest = publicHttpsRequest,
): Promise<UpstreamTokenResult> {
  return requestTokens(client, { grant_type: "refresh_token", refresh_token: refreshToken }, send);
}
