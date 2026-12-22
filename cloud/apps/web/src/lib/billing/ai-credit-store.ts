import { and, eq, gte, lt, sql } from "drizzle-orm";

import { db } from "@/db";
import { assistantCreditEvents } from "@/db/schema";
import { readOrganizationPlan } from "./organization-plan";
import {
  aiCreditStanding,
  responseCost,
  type AiCreditStanding,
  type MeteredResponse,
} from "./ai-credit";
import { PRICES_AS_OF } from "./model-prices";
import { allowanceWindow } from "./plan-limits";
import type { AllowancePeriod, OrganizationPlan } from "./plan-catalog";

/** Who a model response was for, recorded beside its cost. */
export type CreditSubject = {
  readonly organizationId: string;
  readonly projectId?: string;
  readonly surface: "draft" | "published" | "embed";
  readonly operation: "reply" | "compaction";
  /** Embedded chat only. */
  readonly tenantKey?: string;
};

/**
 * Records one model response's provider cost. Called for every
 * response, including stopped and failed streams (their input usage arrives
 * with `message_start`). Idempotent on the message ID.
 */
export async function recordAssistantCredit(
  subject: CreditSubject,
  response: MeteredResponse,
  now = new Date(),
) {
  const cost = responseCost(response.model, response.usage);
  await db
    .insert(assistantCreditEvents)
    .values({
      responseId: response.id ?? `local_${crypto.randomUUID()}`,
      organizationId: subject.organizationId,
      projectId: subject.projectId ?? null,
      surface: subject.surface,
      operation: subject.operation,
      tenantKey: subject.tenantKey ?? null,
      model: response.model,
      inputTokens: cost.tokens.input,
      cacheWrite5mTokens: cost.tokens.cacheWrite5m,
      cacheWrite1hTokens: cost.tokens.cacheWrite1h,
      cacheReadTokens: cost.tokens.cacheRead,
      outputTokens: cost.tokens.output,
      costMicros: cost.costMicros,
      pricesAsOf: PRICES_AS_OF,
      estimated: cost.estimated,
      createdAt: now,
    })
    .onConflictDoNothing({ target: assistantCreditEvents.responseId });
  return cost;
}

/**
 * Micro-dollars of provider cost an organisation's chats used in
 * `[from, until)`; a null bound is open, so `(null, null)` is all time.
 */
export async function aiCreditUsedMicros(
  organizationId: string,
  from: Date | null,
  until: Date | null,
) {
  const [row] = await db
    .select({ used: sql<string>`coalesce(sum(${assistantCreditEvents.costMicros}), 0)::text` })
    .from(assistantCreditEvents)
    .where(
      and(
        eq(assistantCreditEvents.organizationId, organizationId),
        from ? gte(assistantCreditEvents.createdAt, from) : undefined,
        until ? lt(assistantCreditEvents.createdAt, until) : undefined,
      ),
    );
  return Number(row?.used ?? 0);
}

/**
 * An organisation's AI credit against its plan's `creditCents`, the app's chat and
 * embedded chat in one pool (0014 §7): every response ever recorded on a
 * trial, this UTC calendar month on a paid plan. `from`/`until` are null for
 * a trial's all-time total.
 */
export async function readAiCredit(
  organizationId: string,
  now = new Date(),
): Promise<
  AiCreditStanding & {
    readonly plan: OrganizationPlan;
    readonly period: AllowancePeriod;
    readonly from: Date | null;
    readonly until: Date | null;
  }
> {
  const { plan, allowances } = await readOrganizationPlan(organizationId, now);
  const { from, until } = allowanceWindow(allowances.period, now);
  const used = await aiCreditUsedMicros(organizationId, from, until);
  return {
    ...aiCreditStanding(used, allowances.assistant.creditCents),
    plan,
    period: allowances.period,
    from,
    until,
  };
}
