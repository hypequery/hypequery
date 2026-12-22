import { z } from "zod";

/** Schemes a redirect may never use: they run code or read local files. */
const FORBIDDEN_SCHEMES = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Whether an MCP client may register this redirect URI (RFC 8252, OAuth 2.1):
 * https anywhere, http only to a loopback address, or a native app's private
 * scheme. No fragment and no credentials. Matching at authorization is exact.
 */
export function isRegistrableRedirectUri(raw: string): boolean {
  if (raw.length > 2_048) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.hash || raw.includes("#") || url.username || url.password) return false;
  if (url.protocol === "https:") return url.hostname.length > 0;
  if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname);
  // A private-use scheme (`cursor://…`, `com.example.app:/cb`): not a web one.
  return /^[a-z][a-z0-9+.-]*:$/.test(url.protocol) && !FORBIDDEN_SCHEMES.has(url.protocol);
}

export const TENANT_MCP_AUTH_METHODS = [
  "none",
  "client_secret_post",
  "client_secret_basic",
] as const;
export type TenantMcpClientAuthMethod = (typeof TENANT_MCP_AUTH_METHODS)[number];

/** RFC 7591 registration, restricted to what this server issues. */
export const tenantMcpRegistrationSchema = z
  .object({
    redirect_uris: z.array(z.string().refine(isRegistrableRedirectUri)).min(1).max(10),
    client_name: z.string().trim().min(1).max(120).optional(),
    token_endpoint_auth_method: z.enum(TENANT_MCP_AUTH_METHODS).default("none"),
    grant_types: z
      .array(z.string())
      .default(["authorization_code", "refresh_token"])
      .refine((types) =>
        types.every((type) => type === "authorization_code" || type === "refresh_token"),
      ),
    response_types: z
      .array(z.string())
      .default(["code"])
      .refine((types) => types.every((type) => type === "code")),
  })
  // Other metadata (logo_uri, scope, software_id…) is accepted and ignored.
  .passthrough();

export type TenantMcpRegistration = z.infer<typeof tenantMcpRegistrationSchema>;

/** A client ID metadata document (draft-ietf-oauth-client-id-metadata-document). */
export const clientMetadataDocumentSchema = z
  .object({
    client_id: z.string(),
    client_name: z.string().trim().min(1).max(120).optional(),
    redirect_uris: z.array(z.string().refine(isRegistrableRedirectUri)).min(1).max(10),
    token_endpoint_auth_method: z.literal("none").default("none"),
  })
  .passthrough();

/**
 * Whether a client_id is a URL naming its own metadata document: https, a
 * path, and nothing that would make two spellings of one client.
 */
export function isClientMetadataDocumentUrl(clientId: string): boolean {
  if (clientId.length > 2_048) return false;
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.pathname.length > 1 &&
    !url.hash &&
    !url.username &&
    !url.password &&
    url.toString() === clientId
  );
}

/** The redirect back to the MCP client, keeping any query its URI already has. */
export function clientRedirectUrl(
  redirectUri: string,
  params: Readonly<Record<string, string | null | undefined>>,
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined) url.searchParams.set(key, value);
  }
  return url.toString();
}

/** What a token request presented to authenticate its client. */
export type PresentedClient = {
  readonly clientId: string | null;
  readonly clientSecret: string | null;
  readonly method: "none" | "client_secret_basic" | "client_secret_post";
};

/**
 * Reads client authentication from a token or revocation request: HTTP Basic
 * or form fields, never both (RFC 6749 §2.3.1). Null when it's malformed.
 */
export function presentedClient(request: Request, form: URLSearchParams): PresentedClient | null {
  const header = request.headers.get("authorization");
  const formId = form.get("client_id");
  const formSecret = form.get("client_secret");
  if (header !== null) {
    const match = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(header);
    if (!match || formSecret !== null) return null;
    const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    if (colon < 0) return null;
    let clientId: string;
    let clientSecret: string;
    try {
      const decode = (value: string) => decodeURIComponent(value.replace(/\+/g, " "));
      clientId = decode(decoded.slice(0, colon));
      clientSecret = decode(decoded.slice(colon + 1));
    } catch {
      return null;
    }
    if (formId !== null && formId !== clientId) return null;
    return { clientId, clientSecret, method: "client_secret_basic" };
  }
  if (formSecret !== null) {
    return { clientId: formId, clientSecret: formSecret, method: "client_secret_post" };
  }
  return { clientId: formId, clientSecret: null, method: "none" };
}
