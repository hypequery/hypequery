/**
 * Mints a short-lived hypequery token for the signed-in end user. In a real
 * app, read the user and their tenant from your own session here; the server
 * key never leaves this route.
 *
 * This example has no sign-in: whoever calls it gets the demo user's token. So
 * it answers only in development, where the server listens on this machine alone.
 */
export async function POST() {
  if (process.env.NODE_ENV !== "development") {
    return Response.json(
      { error: "Read the user from your own session here before you deploy this route." },
      { status: 403 },
    );
  }
  const origin = process.env.HYPEQUERY_API_ORIGIN;
  const key = process.env.HYPEQUERY_SERVER_KEY;
  const permissionSet = process.env.DEMO_PERMISSION_SET;
  if (!origin || !key || !permissionSet) {
    return Response.json(
      { error: "Set HYPEQUERY_API_ORIGIN, HYPEQUERY_SERVER_KEY and DEMO_PERMISSION_SET." },
      { status: 500 },
    );
  }
  const response = await fetch(`${origin}/embed/tokens`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      subject: process.env.DEMO_END_USER ?? "demo-user-1",
      tenantId: process.env.DEMO_TENANT,
      permissionSet,
    }),
    cache: "no-store",
  });
  const body = (await response.json()) as { token?: string; expiresAt?: string; error?: unknown };
  if (!response.ok || !body.token) return Response.json(body, { status: response.status });
  return Response.json(
    { token: body.token, expiresAt: body.expiresAt },
    { headers: { "Cache-Control": "no-store" } },
  );
}
