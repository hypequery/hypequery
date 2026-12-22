import type { BetaUsage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { embedChatUsage, embedMessageUsage } from "@/db/schema";
import type { AnalysisOwner } from "@/lib/analyses/store";
import { weightedTokens } from "@/lib/chat/tokens";
import { utcMonthStartDay, type EmbedChatTokenTotals } from "./limits";

/**
 * The embedded chat's usage metering: end users' and tenants' daily
 * messages, reserved before a turn runs, and the month's model tokens per
 * tenant and organization. Threads themselves are in `store.ts`.
 */

/**
 * Reserves one of the end user's messages for today (UTC) before the model
 * runs, against both the end user's `messagesPerUserPerDay` and the tenant's
 * `messagesPerTenantPerDay`, in one statement. Returns null when
 * reserved, or the limit that refused it. Reserved messages count whatever
 * happens to the turn: refused, failed and abandoned turns still cost. Neither
 * counter ever passes its limit; when two requests race at a limit, the
 * refused one may still be counted against the other counter.
 */
export async function reserveMessage(
  owner: AnalysisOwner,
  organizationId: string,
  limits: { readonly messagesPerUserPerDay: number; readonly messagesPerTenantPerDay: number },
  now = new Date(),
): Promise<"user-messages" | "tenant-messages" | null> {
  if (limits.messagesPerUserPerDay <= 0) return "user-messages";
  if (limits.messagesPerTenantPerDay <= 0) return "tenant-messages";
  const day = now.toISOString().slice(0, 10);
  const result = await db.execute<{
    refused: "user-messages" | "tenant-messages" | null;
    tenant_reserved: number;
    user_reserved: number;
  }>(sql`
    WITH current_counts AS (
      SELECT
        coalesce((SELECT count FROM embed_message_usage
          WHERE project_id = ${owner.projectId} AND tenant_key = ${owner.tenantKey}
            AND owner_subject = ${owner.subject} AND day = ${day}::date), 0) AS user_count,
        coalesce((SELECT messages FROM embed_chat_usage
          WHERE project_id = ${owner.projectId} AND tenant_key = ${owner.tenantKey}
            AND day = ${day}::date), 0) AS tenant_count
    ), decision AS (
      SELECT CASE
        WHEN user_count >= ${limits.messagesPerUserPerDay} THEN 'user-messages'
        WHEN tenant_count >= ${limits.messagesPerTenantPerDay} THEN 'tenant-messages'
      END AS refused
      FROM current_counts
    ), tenant AS (
      INSERT INTO embed_chat_usage (organization_id, project_id, tenant_key, day, messages)
      SELECT ${organizationId}, ${owner.projectId}, ${owner.tenantKey}, ${day}::date, 1
      FROM decision WHERE refused IS NULL
      ON CONFLICT (project_id, tenant_key, day)
      DO UPDATE SET messages = embed_chat_usage.messages + 1
      WHERE embed_chat_usage.messages < ${limits.messagesPerTenantPerDay}
      RETURNING 1
    ), end_user AS (
      INSERT INTO embed_message_usage (project_id, tenant_key, owner_subject, day, count)
      SELECT ${owner.projectId}, ${owner.tenantKey}, ${owner.subject}, ${day}::date, 1
      FROM decision WHERE refused IS NULL
      ON CONFLICT (project_id, tenant_key, owner_subject, day)
      DO UPDATE SET count = embed_message_usage.count + 1
      WHERE embed_message_usage.count < ${limits.messagesPerUserPerDay}
      RETURNING 1
    )
    SELECT decision.refused,
      (SELECT count(*) FROM tenant)::int AS tenant_reserved,
      (SELECT count(*) FROM end_user)::int AS user_reserved
    FROM decision
  `);
  const row = result.rows[0];
  if (!row) throw new Error("Embedded chat message reservation returned no row.");
  if (row.refused) return row.refused;
  // Lost a race at a limit after the counts were read.
  if (Number(row.user_reserved) !== 1) return "user-messages";
  if (Number(row.tenant_reserved) !== 1) return "tenant-messages";
  return null;
}

/** Messages the tenant's end users have reserved today (UTC), all together. */
export async function tenantMessagesToday(
  tenant: Pick<AnalysisOwner, "projectId" | "tenantKey">,
  now = new Date(),
) {
  const [row] = await db
    .select({ messages: embedChatUsage.messages })
    .from(embedChatUsage)
    .where(
      and(
        eq(embedChatUsage.projectId, tenant.projectId),
        eq(embedChatUsage.tenantKey, tenant.tenantKey),
        eq(embedChatUsage.day, now.toISOString().slice(0, 10)),
      ),
    )
    .limit(1);
  return row?.messages ?? 0;
}

const monthBounds = (now: Date) => ({
  from: utcMonthStartDay(now),
  until: utcMonthStartDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))),
});

/**
 * The tenant's organization, and this month's (UTC) embedded chat tokens for
 * the tenant and for the whole organization, or null when the project
 * is gone. Only the tenant's total is capped; the organization's is the
 * Usage page's figure (its plan limits it through AI credit).
 */
export async function readChatUsage(
  tenant: Pick<AnalysisOwner, "projectId" | "tenantKey">,
  now = new Date(),
): Promise<
  | (EmbedChatTokenTotals & {
      organizationId: string;
      /** The project's per-tenant allowance from Customer access; null keeps the default. */
      tenantTokensPerMonth: number | null;
    })
  | null
> {
  const { from, until } = monthBounds(now);
  const result = await db.execute<{
    organization_id: string;
    tenant_tokens: string;
    organization_tokens: string;
    tenant_chat_tokens_per_month: number | null;
  }>(sql`
    SELECT project.organization_id,
      embed_settings.tenant_chat_tokens_per_month,
      (SELECT coalesce(sum(weighted_tokens), 0) FROM embed_chat_usage
        WHERE project_id = ${tenant.projectId} AND tenant_key = ${tenant.tenantKey}
          AND day >= ${from}::date AND day < ${until}::date)::text AS tenant_tokens,
      (SELECT coalesce(sum(weighted_tokens), 0) FROM embed_chat_usage
        WHERE embed_chat_usage.organization_id = project.organization_id
          AND day >= ${from}::date AND day < ${until}::date)::text AS organization_tokens
    FROM project
    LEFT JOIN embed_settings ON embed_settings.project_id = project.id
    WHERE project.id = ${tenant.projectId}
  `);
  const row = result.rows[0];
  if (!row) return null;
  return {
    organizationId: row.organization_id,
    tenantTokens: Number(row.tenant_tokens),
    organizationTokens: Number(row.organization_tokens),
    tenantTokensPerMonth:
      row.tenant_chat_tokens_per_month === null ? null : Number(row.tenant_chat_tokens_per_month),
  };
}

/**
 * Adds one model response's tokens to the tenant's day (UTC) and returns this
 * month's totals for the tenant and its organization, this response included.
 */
export async function addChatTokens(
  tenant: Pick<AnalysisOwner, "projectId" | "tenantKey">,
  organizationId: string,
  usage: Pick<
    BetaUsage,
    "input_tokens" | "output_tokens" | "cache_creation_input_tokens" | "cache_read_input_tokens"
  >,
  now = new Date(),
): Promise<EmbedChatTokenTotals> {
  const day = now.toISOString().slice(0, 10);
  const { from, until } = monthBounds(now);
  const weighted = weightedTokens(usage);
  const result = await db.execute<{ tenant_tokens: string; organization_tokens: string }>(sql`
    WITH added AS (
      INSERT INTO embed_chat_usage (organization_id, project_id, tenant_key, day,
        input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens,
        weighted_tokens)
      VALUES (${organizationId}, ${tenant.projectId}, ${tenant.tenantKey}, ${day}::date,
        ${usage.input_tokens}, ${usage.cache_creation_input_tokens ?? 0},
        ${usage.cache_read_input_tokens ?? 0}, ${usage.output_tokens}, ${weighted})
      ON CONFLICT (project_id, tenant_key, day) DO UPDATE SET
        input_tokens = embed_chat_usage.input_tokens + excluded.input_tokens,
        cache_creation_input_tokens =
          embed_chat_usage.cache_creation_input_tokens + excluded.cache_creation_input_tokens,
        cache_read_input_tokens =
          embed_chat_usage.cache_read_input_tokens + excluded.cache_read_input_tokens,
        output_tokens = embed_chat_usage.output_tokens + excluded.output_tokens,
        weighted_tokens = embed_chat_usage.weighted_tokens + excluded.weighted_tokens
      RETURNING 1
    )
    -- The sums read the table as it was before this statement, so add this response.
    SELECT
      ((SELECT coalesce(sum(weighted_tokens), 0) FROM embed_chat_usage
        WHERE project_id = ${tenant.projectId} AND tenant_key = ${tenant.tenantKey}
          AND day >= ${from}::date AND day < ${until}::date) + ${weighted})::text AS tenant_tokens,
      ((SELECT coalesce(sum(weighted_tokens), 0) FROM embed_chat_usage
        WHERE organization_id = ${organizationId}
          AND day >= ${from}::date AND day < ${until}::date) + ${weighted})::text
        AS organization_tokens
    FROM added
  `);
  const row = result.rows[0];
  if (!row) throw new Error("Embedded chat tokens were not recorded.");
  return {
    tenantTokens: Number(row.tenant_tokens),
    organizationTokens: Number(row.organization_tokens),
  };
}

/** Messages the end user has reserved today (UTC). */
export async function messagesToday(owner: AnalysisOwner, now = new Date()) {
  const [row] = await db
    .select({ count: embedMessageUsage.count })
    .from(embedMessageUsage)
    .where(
      and(
        eq(embedMessageUsage.projectId, owner.projectId),
        eq(embedMessageUsage.tenantKey, owner.tenantKey),
        eq(embedMessageUsage.ownerSubject, owner.subject),
        eq(embedMessageUsage.day, now.toISOString().slice(0, 10)),
      ),
    )
    .limit(1);
  return row?.count ?? 0;
}
