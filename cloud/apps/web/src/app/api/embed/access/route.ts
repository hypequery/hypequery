import { z } from "zod";
import { CUSTOMER_ACCESS_MODES, KEY_ACCESS_MODES } from "@/lib/customer-access/access-mode";
import { provingQuery } from "@/lib/customer-access/prove-query";
import { readCustomerAccess } from "@/lib/customer-access/store";
import { setCustomerAccessMode } from "@/lib/customer-access/set-access-mode";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { keyPolicyOf } from "@/lib/gateway-credentials/key-policy";
import { permissionListSchema } from "@/lib/gateway-credentials/permission-schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z
  .object({
    mode: z.enum(CUSTOMER_ACCESS_MODES),
    /** Creates the mode's server key: shown once, in this response only. */
    key: z
      .object({ roles: permissionListSchema, scopes: permissionListSchema })
      .strict()
      .optional(),
  })
  .strict()
  .refine((body) => body.key === undefined || KEY_ACCESS_MODES.has(body.mode), {
    message: "Only minted tokens and backend calls use a server key.",
  });

/**
 * Customer access as the step shows it: the recorded mode and its key, the
 * live release (for step 1), the customer origin, one customer-scoped
 * dataset the snippets and prompts can name, and the roles and scopes the
 * release's datasets ask for, offered when the step creates a key.
 */
export async function GET(request: Request) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  try {
    const [access, active] = await Promise.all([
      readCustomerAccess(context.projectId),
      readActiveDeploymentContract(context.target.target),
    ]);
    const proving = active ? provingQuery(active.deployment, "*") : null;
    return embedJson({
      access: {
        mode: access.mode,
        completedAt: access.completedAt,
        credential: access.credential,
      },
      release: active?.releaseIdentity ?? null,
      customerOrigin: customerEndpointOrigin(context.target.project.endpointSlug),
      dataset: proving?.ok
        ? { name: proving.query.dataset, path: proving.query.path, body: proving.query.body }
        : null,
      keyPolicy: active ? keyPolicyOf(active.deployment.datasets) : null,
    });
  } catch {
    return embedJson({ error: "Could not load customer access." }, 500);
  }
}

/**
 * Records how the app identifies its users (step 2). With `key`, also creates
 * the server key the mode uses, for any customer (the app names one per token
 * or request), and returns its token this once.
 */
export async function PUT(request: Request) {
  // A key mode issues a credential, and every mode decides who reaches data.
  const context = await embedRequestContext(request, "manage", "credentials:manage");
  if (context instanceof Response) return context;
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return embedJson(
      { error: "Choose jwt, minted, backend or internal; only minted and backend create a key." },
      400,
    );
  }
  const { mode, key } = parsed.data;
  try {
    return embedJson(
      await setCustomerAccessMode({
        projectId: context.projectId,
        userId: context.userId,
        mode,
        ...(key ? { key } : {}),
      }),
    );
  } catch {
    return embedJson({ error: "Could not save customer access." }, 500);
  }
}
