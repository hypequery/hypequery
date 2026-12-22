type Environment = Readonly<Record<string, string | undefined>>;

const MAX_ADDRESS_LENGTH = 64;

/**
 * The caller's address as the platform's proxy reports it, for rate-limit
 * keys; "unknown" (one shared bucket) when there is none.
 *
 * - On Vercel, `x-vercel-forwarded-for`, which Vercel sets itself.
 * - Elsewhere, the `x-forwarded-for` hop that the trusted proxies appended.
 *   A client can send its own `x-forwarded-for`, so the first hop is never
 *   used. `HYPEQUERY_TRUSTED_PROXY_HOPS` is how many proxies append after the
 *   client's address: Google's external Application Load Balancer appends
 *   `<client>,<load balancer>`, so it is `1` there (decision 0027); `0` (the
 *   default) takes the last hop.
 */
export function clientAddress(headers: Headers, environment: Environment = process.env): string {
  const vercel = environment.VERCEL === "1" ? headers.get("x-vercel-forwarded-for") : null;
  const address = vercel?.split(",")[0]?.trim() || forwardedHop(headers, environment);
  return address && address.length <= MAX_ADDRESS_LENGTH ? address : "unknown";
}

/**
 * The header Better Auth reads its client address from (`auth.ts`). Only the
 * auth route sets it, from `clientAddress()`; whatever a client sent under
 * this name is replaced or dropped.
 */
export const CLIENT_ADDRESS_HEADER = "x-hypequery-client-address";

/**
 * The header to put on a request the app builds for Better Auth (OAuth metadata,
 * consent), from the request that caused it. Always set: with no trusted
 * address it is `"unknown"`, which Better Auth can't read as an address, so
 * the request falls into the shared bucket and stays limited.
 */
export function clientAddressHeader(headers: Headers, environment: Environment = process.env) {
  return { [CLIENT_ADDRESS_HEADER]: clientAddress(headers, environment) };
}

/**
 * The request with `CLIENT_ADDRESS_HEADER` set to the trusted client address,
 * for Better Auth's rate limiter, replacing any value the client sent. Without
 * it Better Auth can't read the client from the load balancer's two-hop
 * `x-forwarded-for` and keys every caller to one shared bucket.
 */
export function withClientAddress(request: Request, environment: Environment = process.env) {
  const headers = new Headers(request.headers);
  headers.set(CLIENT_ADDRESS_HEADER, clientAddress(request.headers, environment));
  return new Request(request, { headers });
}

function forwardedHop(headers: Headers, environment: Environment) {
  const hops = trustedProxyHops(environment);
  const forwarded = headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((hop) => hop.trim())
    .filter(Boolean);
  if (forwarded?.length) return forwarded.at(-1 - hops) ?? "";
  return hops === 0 ? headers.get("x-real-ip")?.trim() : "";
}

function trustedProxyHops(environment: Environment) {
  const parsed = Number(environment.HYPEQUERY_TRUSTED_PROXY_HOPS?.trim() || "0");
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 4 ? parsed : 0;
}
