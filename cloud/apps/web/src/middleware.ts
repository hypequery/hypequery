import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import {
  endpointSlugFromHost,
  isCustomerDomainHost,
  servesHostedCustomerDomain,
} from "@/lib/endpoints/customer-host";
import { APP_MCP_HOST_PATHS, appMcpOrigin, isAppMcpHost } from "@/lib/endpoints/app-origin";
import { embedFrameAncestors, embedFrameEndpointSlug } from "@/lib/embed-settings/frame-policy";
import {
  OAUTH_RESUME_COOKIE,
  OAUTH_RESUME_COOKIE_MAX_AGE,
  OAUTH_RESUME_MAX_QUERY_LENGTH,
  isSignedOAuthQuery,
} from "@/lib/mcp-oauth/login-resume";
import { uploadConnectOrigin } from "@/lib/uploads/connect-origin";
import { parseRequestId, requestLogHref, REQUEST_LOG_PARAM } from "@/lib/request-logs/request-id";
import {
  NONCE_HEADER,
  contentSecurityPolicyHeader,
  createNonce,
  customerHostSecurityHeaders,
} from "../security-headers.mjs";

const PROTECTED = [
  "/chat",
  "/dashboards",
  "/apis",
  "/datasets",
  "/logs",
  "/deployments",
  "/settings",
  "/onboarding",
];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const host = req.headers.get("host")?.toLowerCase() ?? "";
  // The customer domain (hypequery.app, or a self-hosted instance's own) serves
  // projects only: anything else under it is not found.
  if (isCustomerDomainHost(host)) {
    if (!endpointSlugFromHost(host)) return new Response(null, { status: 404 });
    const url = req.nextUrl.clone();
    url.pathname = `/api/customer-gateway${pathname === "/" ? "" : pathname}`;
    const response = NextResponse.rewrite(url);
    // next.config's header rules name hypequery.app and are fixed at build. A
    // self-hosted instance's domain is known only here.
    if (!servesHostedCustomerDomain()) {
      for (const { key, value } of customerHostSecurityHeaders(pathname))
        response.headers.set(key, value);
    }
    return response;
  }
  const appOrigin = appMcpOrigin();
  if (isAppMcpHost(host, appOrigin)) return appMcpHost(pathname, appOrigin!);
  // One nonce per response: Next.js reads it from the request's CSP header and
  // stamps it on the scripts it renders; the root layout reads `x-nonce`.
  const nonce = createNonce();
  if (pathname === "/embed" || pathname.startsWith("/embed/"))
    return embedFrame(req, pathname, nonce);
  // The upload screen POSTs files straight to the bucket.
  const uploadOrigin = uploadConnectOrigin();
  const csp = contentSecurityPolicyHeader({
    nonce,
    ...(uploadOrigin ? { connectOrigins: [uploadOrigin] } : {}),
  });
  const sessionCookie = getSessionCookie(req);

  // An MCP client's authorization sent a signed-out visitor here: keep it for
  // the sign-in that follows, which lands on the resume route (login-resume.ts).
  if (pathname === "/login" && isSignedOAuthQuery(req.nextUrl.searchParams)) {
    const response = next(req, nonce, csp);
    rememberOAuthRequest(req, response);
    return response;
  }

  const isProtected = PROTECTED.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (isProtected && !sessionCookie) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    // A request link keeps the request it opens through sign-in; other queries drop.
    const linkedRequestId =
      pathname === "/logs" ? parseRequestId(req.nextUrl.searchParams.get(REQUEST_LOG_PARAM)) : null;
    url.searchParams.set(
      "callbackUrl",
      linkedRequestId ? requestLogHref(linkedRequestId) : pathname,
    );
    return withCsp(NextResponse.redirect(url), csp);
  }
  // A cookie only says a session may exist. Auth routes are never redirected
  // on it: when the session behind it is gone (expired, revoked, or another
  // localhost port's), the protected page sends the visitor back here, and a
  // redirect away again would loop. The login page checks the session itself.
  return next(req, nonce, csp);
}

/** The signed OAuth query `/login` opened with; the resume route verifies it. */
function rememberOAuthRequest(req: NextRequest, response: NextResponse) {
  const query = req.nextUrl.search.slice(1);
  // The cookie holds the value URL-encoded, so that is the length that counts.
  if (encodeURIComponent(query).length > OAUTH_RESUME_MAX_QUERY_LENGTH) return;
  response.cookies.set(OAUTH_RESUME_COOKIE, query, {
    httpOnly: true,
    sameSite: "lax",
    secure: req.nextUrl.protocol === "https:",
    path: "/",
    maxAge: OAUTH_RESUME_COOKIE_MAX_AGE,
  });
}

/**
 * The hypequery app's own host (`mcp.hypequery.com`): the connector
 * and its OAuth discovery documents, at the paths the app origin serves them
 * on. Nothing else, so no page or cookie-authenticated route is reachable
 * there; sign-in and consent stay on the app origin.
 */
function appMcpHost(pathname: string, origin: string) {
  if (APP_MCP_HOST_PATHS.has(pathname)) return NextResponse.next();
  return Response.json(
    {
      error: {
        code: "HQ_CLOUD_APP_MCP_NOT_FOUND",
        message: `Nothing is served here. Connect your MCP client to ${origin}/mcp.`,
      },
    },
    { status: 404, headers: { "Cache-Control": "no-store" } },
  );
}

type CspHeader = { readonly key: string; readonly value: string };

function withCsp(response: NextResponse, csp: CspHeader) {
  response.headers.set(csp.key, csp.value);
  return response;
}

/** Continues to the page with the nonce on the request, and the CSP on the response. */
function next(req: NextRequest, nonce: string, csp: CspHeader) {
  const headers = new Headers(req.headers);
  // Next.js takes the nonce from whichever CSP request header it finds first,
  // so a client's own copy must not survive next to ours.
  headers.delete("Content-Security-Policy");
  headers.delete("Content-Security-Policy-Report-Only");
  headers.set(NONCE_HEADER, nonce);
  headers.set(csp.key, csp.value);
  return withCsp(NextResponse.next({ request: { headers } }), csp);
}

/**
 * The hosted embed: an enforced CSP whatever `CSP_ENFORCE` says,
 * framable only by the project's allowed origins, and able to call only this
 * origin, analytics and the project's own customer domain.
 */
async function embedFrame(req: NextRequest, pathname: string, nonce: string) {
  const slug = embedFrameEndpointSlug(pathname);
  let origins: readonly string[] | null = null;
  try {
    origins = slug
      ? await (await import("@/lib/embed-settings/allowed-origins")).allowedOrigins.get(slug)
      : null;
  } catch (error) {
    // Unframable rather than down: the page still renders when opened directly.
    console.error("embed frame: allowed origins unavailable", {
      error: error instanceof Error ? error.message : "unknown",
    });
  }
  // The SDK in the frame calls the project's customer domain, and nothing
  // else beyond this origin: allow exactly that one origin, on this page only.
  let apiOrigin: string | null = null;
  try {
    apiOrigin = slug
      ? (await import("@/lib/embed-settings/hosted-embed")).embedApiOrigin(slug)
      : null;
  } catch {
    // An invalid slug or override: the page can't reach the API, and nothing is widened.
  }
  const frameAncestors = embedFrameAncestors(origins);
  // The host's assistant icon (EmbedTheme.icon) may come from a site that
  // frames the embed, and from nowhere else. Exact origins only: a wildcard
  // stays confined to frame-ancestors.
  const imageOrigins = frameAncestors.filter(
    (source) => !source.startsWith("'") && !source.includes("*"),
  );
  return next(
    req,
    nonce,
    contentSecurityPolicyHeader({
      nonce,
      frameAncestors,
      ...(apiOrigin ? { connectOrigins: [apiOrigin] } : {}),
      ...(imageOrigins.length > 0 ? { imageOrigins } : {}),
      enforce: true,
    }),
  );
}

export const config = {
  // Static assets need none of this.
  matcher: "/((?!_next/static|_next/image|favicon.ico).*)",
  // The hosted embed reads allowed origins from Postgres. Drop this key when
  // moving to the `proxy.ts` convention, which always runs on Node and
  // refuses it.
  runtime: "nodejs",
};
