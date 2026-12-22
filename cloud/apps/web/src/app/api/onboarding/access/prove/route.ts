import { z } from "zod";
import { proveCustomerAccess } from "@/lib/customer-access/prove";
import { proveDependencies } from "@/lib/customer-gateway/prove-dependencies";
import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z
  .object({
    tenantId: z.string().trim().max(128).nullable().default(null),
    origin: z.string().url().max(300).nullable().default(null),
    permissionSetId: z.string().uuid().nullable().default(null),
    /** A JWT from the member's app; checked here and never echoed back. */
    sampleToken: z.string().trim().max(8_192).nullable().default(null),
  })
  .strict();

/**
 * Customer access step 4: one query as a chosen customer through the
 * customer origin, then a call naming no customer, which must be refused.
 * Signing a token for any customer is a key holder's power, so this needs
 * the right to issue credentials; the token itself never leaves the server.
 */
export async function POST(request: Request) {
  const context = await embedRequestContext(request, "manage", "credentials:manage");
  if (context instanceof Response) return context;
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return embedJson({ error: "Send a customer ID, an optional origin and permission set." }, 400);
  }
  try {
    const result = await proveCustomerAccess(
      {
        tenantId: parsed.data.tenantId || null,
        origin: parsed.data.origin === null ? null : new URL(parsed.data.origin).origin,
        permissionSetId: parsed.data.permissionSetId,
        sampleToken: parsed.data.sampleToken || null,
      },
      {
        member: { userId: context.userId },
        cloudOrigin: new URL(request.url).origin,
        projectId: context.projectId,
        endpointSlug: context.target.project.endpointSlug,
        customerOrigin: customerEndpointOrigin(context.target.project.endpointSlug),
        target: context.target.target,
      },
      proveDependencies(),
    );
    return embedJson({ result });
  } catch {
    return embedJson({ error: "Could not run the check. Try again." }, 500);
  }
}
