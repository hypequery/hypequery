import { isOriginAllowed, requestOrigin } from "./origins";

/** Headers a page may send with end-user calls: the SDK's, and common tracing headers. */
const ALLOWED_REQUEST_HEADERS = new Set([
  "authorization",
  "content-type",
  "x-hypequery-tenant-id",
  // Typed React clients send the schema hash they were generated from.
  "x-hypequery-client-schema",
  "traceparent",
  "tracestate",
  "sentry-trace",
  "baggage",
]);

/**
 * Whether a browser request to an end-user embed endpoint comes from an
 * origin the project allows: `none` when it carries no Origin (a server),
 * `allowed` for a listed origin or the app itself (the hosted embed),
 * `refused` otherwise. Origins are read only when there is one to check.
 */
export async function embedRequestOrigin(
  request: Request,
  allowedOrigins: () => Promise<readonly string[]>,
  appOrigin: string | undefined = process.env.BETTER_AUTH_URL,
): Promise<
  | { readonly kind: "none" }
  | { readonly kind: "allowed"; readonly origin: string }
  | { readonly kind: "refused"; readonly origin: string | null }
> {
  const header = request.headers.get("origin");
  if (header === null) return { kind: "none" };
  const origin = requestOrigin(header);
  if (!origin) return { kind: "refused", origin: null };
  if (origin === requestOrigin(appOrigin ?? null)) return { kind: "allowed", origin };
  return isOriginAllowed(origin, await allowedOrigins())
    ? { kind: "allowed", origin }
    : { kind: "refused", origin };
}

/**
 * The answer to a CORS preflight. Any well-formed origin gets one, so an
 * unlisted origin's real request reaches the server and its refusal is
 * readable; whether it is allowed is decided on that request, before it runs.
 * Requested headers are reflected only from the allowed set.
 */
export function embedPreflight(request: Request): Response {
  const origin = requestOrigin(request.headers.get("origin"));
  if (!origin) return new Response(null, { status: 403, headers: { Vary: "Origin" } });
  const requested = (request.headers.get("access-control-request-headers") ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => ALLOWED_REQUEST_HEADERS.has(name));
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
      "Access-Control-Allow-Headers": [
        ...new Set(["authorization", "content-type", ...requested]),
      ].join(", "),
      "Access-Control-Max-Age": "600",
      Vary: "Origin, Access-Control-Request-Headers",
    },
  });
}

/** A response readable by the given origin; streamed bodies pass through untouched. */
export function withEmbedCors(response: Response, origin: string): Response {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Expose-Headers", "Retry-After, X-Hypequery-Request-Id");
  headers.append("Vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** A browser request from an origin the project doesn't list, readable by that origin. */
export function embedOriginRefused(origin: string | null): Response {
  const response = Response.json(
    {
      error: {
        code: "HQ_CLOUD_EMBED_ORIGIN_NOT_ALLOWED",
        message: "This origin isn't allowed to embed this project. Add it in embed settings.",
      },
    },
    { status: 403, headers: { "Cache-Control": "no-store", Vary: "Origin" } },
  );
  return origin ? withEmbedCors(response, origin) : response;
}
