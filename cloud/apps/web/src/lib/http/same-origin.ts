export function isSameOriginRequest(
  request: Request,
  canonicalOrigin = process.env.BETTER_AUTH_URL,
) {
  const origin = request.headers.get("origin");
  if (!origin || !canonicalOrigin) return false;

  try {
    const expectedOrigin = new URL(canonicalOrigin).origin;
    return new URL(origin).origin === expectedOrigin;
  } catch {
    return false;
  }
}
