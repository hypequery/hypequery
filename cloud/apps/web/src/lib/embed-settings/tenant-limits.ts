import { eq } from "drizzle-orm";
import { db } from "@/db";
import { embedSettings } from "@/db/schema";
import { atomically, auditEventForProject } from "@/lib/audit/store";
import { userActor } from "@/lib/audit/events";
import type { CustomerLimits } from "./tenant-limits-schema";

/** The project's per-tenant settings; null where it keeps the default. */
export async function readTenantLimits(projectId: string): Promise<CustomerLimits> {
  const [row] = await db
    .select({
      requestsPerMinute: embedSettings.tenantRequestsPerMinute,
      dailyExecutions: embedSettings.tenantDailyExecutions,
      chatTokensPerMonth: embedSettings.tenantChatTokensPerMonth,
    })
    .from(embedSettings)
    .where(eq(embedSettings.projectId, projectId))
    .limit(1);
  return row ?? { requestsPerMinute: null, dailyExecutions: null, chatTokensPerMonth: null };
}

/**
 * Replaces the per-tenant rate, daily quota and chat token allowance, and audits the change with
 * the values before and after. Last write wins: two numbers have nothing to
 * merge. The settings revision is untouched, as for the access mode, so an
 * origins edit in flight isn't refused because of this. Gateway instances
 * pick the change up within their settings cache (a minute).
 */
export async function saveTenantLimits(
  projectId: string,
  limits: CustomerLimits,
  actorUserId: string,
): Promise<CustomerLimits> {
  const previous = await readTenantLimits(projectId);
  const values = {
    tenantRequestsPerMinute: limits.requestsPerMinute,
    tenantDailyExecutions: limits.dailyExecutions,
    tenantChatTokensPerMonth: limits.chatTokensPerMonth,
  };
  await atomically((executor) => [
    executor
      .insert(embedSettings)
      .values({ projectId, ...values })
      .onConflictDoUpdate({ target: embedSettings.projectId, set: values }),
    executor.execute(
      auditEventForProject({
        projectId,
        actor: userActor(actorUserId),
        action: "customer_access.tenant_limits_changed",
        targetType: "project",
        targetId: projectId,
        metadata: {
          requestsPerMinute: limits.requestsPerMinute,
          dailyExecutions: limits.dailyExecutions,
          chatTokensPerMonth: limits.chatTokensPerMonth,
          previousRequestsPerMinute: previous.requestsPerMinute,
          previousDailyExecutions: previous.dailyExecutions,
          previousChatTokensPerMonth: previous.chatTokensPerMonth,
        },
      }),
    ),
  ]);
  return limits;
}
