import { and, count, eq, gt, ne, sql } from "drizzle-orm";

import { db } from "@/db";
import { invitation, member, projects } from "@/db/schema";
import { MICROS_PER_CENT } from "./ai-credit";
import { aiCreditUsedMicros } from "./ai-credit-store";
import { readOrganizationPlan } from "./organization-plan";
import {
  allowanceWindow,
  planLimitRefusal,
  trialHasEnded,
  type PlanLimitRefusal,
} from "./plan-limits";

/**
 * Plan allowance checks for AI credit, projects and seats (decision
 * 0014 §7 amended 2026-11-20). Each returns the refusal, or null when the
 * plan has room. Executions are checked on the gateway's hot path instead
 * (`lib/limits/execution-allowance.ts`).
 */

/**
 * Admission for an assistant turn or a compaction, the app and embedded chat
 * alike: refused once the organisation's AI credit is used up, read from the
 * ledger (`assistant_credit_event`) every time, so every instance agrees.
 * It admits; it doesn't meter. A turn already running finishes, so usage can
 * pass the credit by what the turns admitted just before it ran out spend.
 * A trial whose days are over is refused whatever credit is left.
 */
export async function checkAiCredit(
  organizationId: string,
  now = new Date(),
): Promise<PlanLimitRefusal | null> {
  const { plan, allowances, trialEndsAt } = await readOrganizationPlan(organizationId, now);
  if (trialHasEnded(trialEndsAt, now)) return planLimitRefusal("trialEnded", plan, allowances, now);
  const { creditCents } = allowances.assistant;
  if (creditCents === null) return null;
  const { from, until } = allowanceWindow(allowances.period, now);
  const used = await aiCreditUsedMicros(organizationId, from, until);
  return used < creditCents * MICROS_PER_CENT
    ? null
    : planLimitRefusal("aiCredit", plan, allowances, now);
}

/**
 * Whether the organisation may create one more project. An organisation
 * already past its plan's limit keeps its projects; it can't add another.
 */
export async function checkProjectAllowance(
  organizationId: string,
  now = new Date(),
): Promise<PlanLimitRefusal | null> {
  const { plan, allowances } = await readOrganizationPlan(organizationId, now);
  if (allowances.projects === null) return null;
  const [row] = await db
    .select({ projects: count() })
    .from(projects)
    .where(eq(projects.organizationId, organizationId));
  return (row?.projects ?? 0) < allowances.projects
    ? null
    : planLimitRefusal("projects", plan, allowances, now);
}

/**
 * Whether the organisation may take one more seat: its members plus its
 * pending invitations that can still be accepted (not expired). Re-inviting
 * an address that already has a pending invitation takes no new seat, so it
 * is left out of the count (`email`). Accepting an invitation doesn't call
 * this: its seat was counted when it was sent. An organisation already past
 * its plan's seats keeps everyone; it can't add more.
 */
export async function checkSeatAllowance(
  organizationId: string,
  options: { readonly email?: string; readonly now?: Date } = {},
): Promise<PlanLimitRefusal | null> {
  const now = options.now ?? new Date();
  const { plan, allowances } = await readOrganizationPlan(organizationId, now);
  if (allowances.seats === null) return null;
  const [members, invitations] = await Promise.all([
    db.select({ seats: count() }).from(member).where(eq(member.organizationId, organizationId)),
    db
      .select({ seats: count() })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, organizationId),
          eq(invitation.status, "pending"),
          gt(invitation.expiresAt, now),
          options.email
            ? ne(sql`lower(${invitation.email})`, options.email.toLowerCase())
            : undefined,
        ),
      ),
  ]);
  const taken = (members[0]?.seats ?? 0) + (invitations[0]?.seats ?? 0);
  return taken < allowances.seats ? null : planLimitRefusal("seats", plan, allowances, now);
}
