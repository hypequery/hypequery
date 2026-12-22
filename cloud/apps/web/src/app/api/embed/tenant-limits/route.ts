import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";
import { MAX_GATEWAY_LIMIT_VALUE } from "@/lib/config/shared-gateway-limits";
import {
  DEFAULT_TENANT_TOKENS_PER_MONTH,
  MAX_TENANT_TOKENS_PER_MONTH,
} from "@/lib/embed-chat/limits";
import { readTenantLimits, saveTenantLimits } from "@/lib/embed-settings/tenant-limits";
import { tenantLimitsInputSchema } from "@/lib/embed-settings/tenant-limits-schema";
import { organizationSharedGatewayLimits } from "@/lib/limits/shared-limiter";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** What a tenant gets when the project sets nothing: the organisation's default. */
async function defaults(organizationId: string) {
  const { tenant } = await organizationSharedGatewayLimits(organizationId);
  return {
    requestsPerMinute: tenant.requestsPerMinute,
    dailyExecutions: tenant.dailyExecutions,
    chatTokensPerMonth: DEFAULT_TENANT_TOKENS_PER_MONTH,
  };
}

/** Each customer's gateway rate and daily query limit and chat tokens here. */
export async function GET(request: Request) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  try {
    const [limits, fallback] = await Promise.all([
      readTenantLimits(context.projectId),
      defaults(context.organizationId),
    ]);
    return embedJson({ limits, defaults: fallback });
  } catch {
    return embedJson({ error: "Could not load the customer limits." }, 500);
  }
}

/** Replaces all three values; null keeps the default. Admins only, like the rest of Customer access. */
export async function PUT(request: Request) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = tenantLimitsInputSchema.safeParse(body);
  if (!parsed.success) {
    return embedJson(
      {
        error: `Send requestsPerMinute and dailyExecutions, each a whole number from 1 to ${MAX_GATEWAY_LIMIT_VALUE.toLocaleString("en-US")}, and chatTokensPerMonth from 1 to ${MAX_TENANT_TOKENS_PER_MONTH.toLocaleString("en-US")}; null keeps the default.`,
      },
      400,
    );
  }
  try {
    const [limits, fallback] = await Promise.all([
      saveTenantLimits(context.projectId, parsed.data, context.userId),
      defaults(context.organizationId),
    ]);
    return embedJson({ limits, defaults: fallback });
  } catch {
    return embedJson({ error: "Could not save the customer limits." }, 500);
  }
}
