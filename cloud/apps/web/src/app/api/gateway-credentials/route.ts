import { NextResponse } from "next/server";
import { z } from "zod";
import { createGatewayCredential, listGatewayCredentials } from "@/lib/gateway-credentials/store";
import { permissionListSchema } from "@/lib/gateway-credentials/permission-schema";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { listMcpOAuthGrants } from "@/lib/mcp-oauth/provider-grants";
import { can } from "@/lib/organizations/capabilities";
import { TENANT_ID } from "@/lib/id-patterns";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const tenantIdSchema = z.string().regex(TENANT_ID);
const tenantAuthoritySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("trusted-server") }).strict(),
  z.object({ kind: z.literal("bound"), tenants: z.array(tenantIdSchema).min(1).max(32) }).strict(),
]);
const createCredentialSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    roles: permissionListSchema,
    scopes: permissionListSchema,
    tenantAuthority: tenantAuthoritySchema,
    /** Shorter-lived keys, e.g. a 7-day test key; the default is 90 days. */
    expiresInDays: z.number().int().min(1).max(90).optional(),
  })
  .strict();

async function requestContext(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) return null;
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  return target ? { ...context, target } : null;
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStoreHeaders });
}

function forbidden(action: "manage" | "create") {
  return json(
    {
      error: `Ask an organisation owner or admin to ${action} gateway credentials.`,
    },
    403,
  );
}

export async function GET(request: Request) {
  const context = await requestContext(request);
  if (!context) {
    return json({ error: "Select an organisation with a project." }, 401);
  }
  if (!can(context.membership.role, "credentials:manage")) {
    return forbidden("manage");
  }

  try {
    const [keys, oauthGrants] = await Promise.all([
      listGatewayCredentials(context.target.project.id),
      listMcpOAuthGrants(context.target.project.id),
    ]);
    const oauthCredentials = oauthGrants.map((grant) => ({
      id: grant.id,
      label: grant.clientName ?? "MCP client",
      kind: "oauth" as const,
      roles: grant.roles,
      scopes: grant.scopes,
      tenantAuthority: { kind: "bound" as const, tenants: grant.tenants },
      tokenPrefix: "OAuth connection",
      createdAt: grant.createdAt,
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: grant.revokedAt,
    }));
    return json({
      credentials: [...keys, ...oauthCredentials],
    });
  } catch {
    return json({ error: "Could not load gateway credentials." }, 500);
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return json({ error: "Invalid request origin." }, 403);
  }

  const context = await requestContext(request);
  if (!context) {
    return json({ error: "Select an organisation with a project." }, 401);
  }
  if (!can(context.membership.role, "credentials:manage")) {
    return forbidden("create");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Enter valid gateway credential details." }, 400);
  }
  const parsed = createCredentialSchema.safeParse(body);
  if (!parsed.success) {
    return json(
      {
        error: "Enter valid credential permissions and tenant authority.",
      },
      400,
    );
  }

  try {
    const credential = await createGatewayCredential({
      projectId: context.target.project.id,
      createdByUserId: context.session.user.id,
      label: parsed.data.label,
      roles: parsed.data.roles,
      scopes: parsed.data.scopes,
      tenantAuthority: parsed.data.tenantAuthority,
      ...(parsed.data.expiresInDays
        ? { expiresAt: new Date(Date.now() + parsed.data.expiresInDays * 24 * 60 * 60 * 1000) }
        : {}),
    });
    return json({ credential }, 201);
  } catch {
    return json({ error: "Could not create the gateway credential." }, 500);
  }
}
