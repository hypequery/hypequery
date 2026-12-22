import { NextResponse, type NextRequest } from "next/server";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { auth } from "@/auth";
import { serverEnvironment } from "@/lib/config/server-environment";
import { SIGNED_IN_HOME } from "@/lib/http/safe-callback-url";
import {
  OAUTH_RESUME_COOKIE,
  authorizeUrlFromSignedQuery,
  signedQueryIssuedAt,
} from "@/lib/mcp-oauth/login-resume";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };

/**
 * Where sign-in lands while an OAuth authorization is pending (see
 * `lib/mcp-oauth/login-resume`): back into the authorize endpoint, which now
 * finds the session and sends the browser on to consent. Without a pending
 * request, or with one whose signature or expiry fails, this is the usual home.
 */
export async function GET(request: NextRequest) {
  // A router prefetch must not spend the pending request before the click.
  if (request.headers.has("next-router-prefetch") || request.headers.has("rsc")) {
    return new NextResponse(null, { status: 204, headers: noStore });
  }
  const query = request.cookies.get(OAUTH_RESUME_COOKIE)?.value;
  const valid = !!query && (await verifyOAuthQueryParams(query, serverEnvironment().authSecret));
  let target = SIGNED_IN_HOME;
  if (valid) {
    const session = await auth.api.getSession({ headers: request.headers });
    const issuedAt = signedQueryIssuedAt(query);
    const signedInSince =
      !!session && issuedAt !== null && new Date(session.session.createdAt).getTime() >= issuedAt;
    target = authorizeUrlFromSignedQuery(query, signedInSince);
  }
  // A relative Location: behind Cloud Run the request's own origin is the
  // container's (0.0.0.0:8080), not the public host the browser is on.
  const response = new NextResponse(null, {
    status: 307,
    headers: { ...noStore, Location: target },
  });
  if (query !== undefined) response.cookies.delete(OAUTH_RESUME_COOKIE);
  return response;
}
