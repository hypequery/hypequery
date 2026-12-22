/**
 * The request as bearer authentication should see it: without its cookie.
 * Better Auth falls back to the cookie when a bearer token doesn't verify, so
 * a bearer-only surface must drop it, or a browser request could pass as one.
 */
export function withoutCookie(request: Request): Request {
  if (!request.headers.has("cookie")) return request;
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  return new Request(request.url, { method: "GET", headers });
}
