import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { readJson } from "@/lib/http/bounded-body";
import { clientAddressHeader } from "@/lib/http/client-address";
import { enabledEmbedTenantKeys } from "@/lib/embed-access/store";
import { resolveConsentContext } from "@/lib/mcp-oauth/consent-context";
import { approveMcpOAuthGrant } from "@/lib/mcp-oauth/provider-grants";
import { ensureMcpOAuthResource } from "@/lib/mcp-oauth/provider-resource";
import { TENANT_ID } from "@/lib/id-patterns";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const permission = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9*._:-]+$/);
const consentSchema = z
  .object({
    oauthQuery: z.string().min(1).max(16_384),
    accept: z.boolean(),
    roles: z.array(permission).max(32),
    scopes: z.array(permission).max(32),
    /** Customers picked from the registry; none means internal data only. */
    tenants: z.array(z.string().regex(TENANT_ID)).max(32),
  })
  .strict();
const noStoreHeaders = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStoreHeaders });

/** The app's approval policy wraps Better Auth's signed OAuth consent transaction. */
export async function POST(request: Request) {
  const body = await readJson(request);
  const parsed = consentSchema.safeParse(body);
  // The gate runs before the body is judged, so an outsider learns nothing from it.
  const context = await resolveConsentContext(
    request,
    parsed.success ? parsed.data.oauthQuery : "",
  );
  if ("error" in context) {
    const error =
      context.status === 400 && !parsed.success
        ? "Enter valid roles, scopes and customers."
        : context.error;
    return json({ error }, context.status);
  }
  if (!parsed.success) return json({ error: "Enter valid roles, scopes and customers." }, 400);

  const tenants = [...new Set(parsed.data.tenants)];
  if (parsed.data.accept && tenants.length > 0) {
    // Only customers in the registry, enabled, may be granted: a typo or a
    // disabled customer is refused here rather than failing every call later.
    const enabled = await enabledEmbedTenantKeys(context.projectId, tenants);
    if (tenants.some((tenant) => !enabled.has(tenant))) {
      return json({ error: "Choose customers from this project's customer list." }, 400);
    }
  }
  if (!(await ensureMcpOAuthResource(context.resource))) {
    return json({ error: "MCP endpoint not found." }, 404);
  }

  try {
    const consent = await auth.handler(
      new Request(`${context.issuer}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: {
          ...clientAddressHeader(request.headers),
          cookie: request.headers.get("cookie") ?? "",
          origin: context.issuer,
          "content-type": "application/json",
        },
        body: JSON.stringify({ accept: parsed.data.accept, oauth_query: parsed.data.oauthQuery }),
      }),
    );
    const result = (await consent.json()) as { url?: string; error?: string };
    if (!consent.ok || !result.url) {
      return json({ error: result.error ?? "The authorization request expired." }, consent.status);
    }
    if (parsed.data.accept) {
      await approveMcpOAuthGrant({
        userId: context.userId,
        clientId: context.clientId,
        resource: context.resource,
        projectId: context.projectId,
        roles: [...new Set(parsed.data.roles)],
        scopes: [...new Set(parsed.data.scopes)],
        tenants,
      });
    }
    return json({ redirectTo: result.url });
  } catch {
    return json({ error: "Could not complete the connection." }, 500);
  }
}
