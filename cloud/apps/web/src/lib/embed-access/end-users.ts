import { and, count, eq, gte, isNull, max, sql, sum } from "drizzle-orm";
import { db } from "@/db";
import { embedAnalyses, embedMessageUsage, embedThreads, tenantMcpGrants } from "@/db/schema";

/** How many users a customer's page lists, most recently active first. */
export const END_USERS_LIMIT = 500;

/**
 * One of a customer's users, as the app knows them: the subject your tokens or
 * sign-in name, and what they've done. The app holds no profile; `label` is the
 * email or name from an MCP sign-in, when they've signed in that way.
 */
export type EndUserSummary = {
  readonly subject: string;
  readonly label: string | null;
  /** Their latest chat message, dashboard save, counted message or MCP call. */
  readonly lastActiveAt: string | null;
  readonly messagesToday: number;
  readonly messagesLast30Days: number;
  readonly chats: number;
  readonly dashboards: number;
  /** MCP connections not ended. */
  readonly mcpConnections: number;
};

type Row = {
  label: string | null;
  last: Date | null;
  today: number;
  month: number;
  chats: number;
  dashboards: number;
  mcp: number;
};

const utcDay = (date: Date) => date.toISOString().slice(0, 10);
const later = (a: Date | null, b: Date | null) => (a && b ? (a > b ? a : b) : (a ?? b));
const asDate = (value: Date | string | null | undefined) =>
  value === null || value === undefined ? null : new Date(value);

/**
 * A customer's users (by `tenantKey`) in one project: everyone who has chatted,
 * saved a dashboard, used a message or connected over MCP. Read from what the
 * embed already stores; nothing about a user is kept for this list.
 */
export async function listEndUsers(
  projectId: string,
  tenantKey: string,
  now = new Date(),
): Promise<EndUserSummary[]> {
  const today = utcDay(now);
  const monthStart = utcDay(new Date(now.getTime() - 29 * 86_400_000));
  const [threads, dashboards, usage, grants] = await Promise.all([
    db
      .select({
        subject: embedThreads.ownerSubject,
        chats: count(),
        last: max(embedThreads.lastActivityAt),
      })
      .from(embedThreads)
      .where(
        and(
          eq(embedThreads.projectId, projectId),
          eq(embedThreads.tenantKey, tenantKey),
          isNull(embedThreads.deletedAt),
        ),
      )
      .groupBy(embedThreads.ownerSubject),
    db
      .select({
        subject: embedAnalyses.ownerSubject,
        dashboards: count(),
        last: max(embedAnalyses.updatedAt),
      })
      .from(embedAnalyses)
      .where(and(eq(embedAnalyses.projectId, projectId), eq(embedAnalyses.tenantKey, tenantKey)))
      .groupBy(embedAnalyses.ownerSubject),
    db
      .select({
        subject: embedMessageUsage.ownerSubject,
        month: sum(embedMessageUsage.count).mapWith(Number),
        today:
          sql<number>`coalesce(sum(${embedMessageUsage.count}) filter (where ${embedMessageUsage.day} = ${today}), 0)`.mapWith(
            Number,
          ),
        lastDay: max(embedMessageUsage.day),
      })
      .from(embedMessageUsage)
      .where(
        and(
          eq(embedMessageUsage.projectId, projectId),
          eq(embedMessageUsage.tenantKey, tenantKey),
          gte(embedMessageUsage.day, monthStart),
        ),
      )
      .groupBy(embedMessageUsage.ownerSubject),
    db
      .select({
        subject: tenantMcpGrants.subject,
        label: tenantMcpGrants.subjectLabel,
        revokedAt: tenantMcpGrants.revokedAt,
        lastUsedAt: tenantMcpGrants.lastUsedAt,
        authenticatedAt: tenantMcpGrants.authenticatedAt,
      })
      .from(tenantMcpGrants)
      .where(
        and(eq(tenantMcpGrants.projectId, projectId), eq(tenantMcpGrants.tenantKey, tenantKey)),
      ),
  ]);

  const users = new Map<string, Row>();
  const row = (subject: string) => {
    let found = users.get(subject);
    if (!found) {
      found = { label: null, last: null, today: 0, month: 0, chats: 0, dashboards: 0, mcp: 0 };
      users.set(subject, found);
    }
    return found;
  };
  for (const thread of threads) {
    const user = row(thread.subject);
    user.chats = Number(thread.chats);
    user.last = later(user.last, asDate(thread.last));
  }
  for (const dashboard of dashboards) {
    const user = row(dashboard.subject);
    user.dashboards = Number(dashboard.dashboards);
    user.last = later(user.last, asDate(dashboard.last));
  }
  for (const used of usage) {
    const user = row(used.subject);
    user.today = used.today;
    user.month = used.month;
    // A day's count, without a time: the end of that day, but never later than now.
    const day = used.lastDay ? new Date(`${used.lastDay}T23:59:59.999Z`) : null;
    user.last = later(user.last, day && day > now ? now : day);
  }
  for (const grant of grants) {
    const user = row(grant.subject);
    user.label ??= grant.label;
    if (!grant.revokedAt) user.mcp += 1;
    user.last = later(user.last, later(asDate(grant.lastUsedAt), asDate(grant.authenticatedAt)));
  }

  return [...users.entries()]
    .map(([subject, user]) => ({
      subject,
      label: user.label,
      lastActiveAt: user.last ? user.last.toISOString() : null,
      messagesToday: user.today,
      messagesLast30Days: user.month,
      chats: user.chats,
      dashboards: user.dashboards,
      mcpConnections: user.mcp,
    }))
    .sort(
      (a, b) =>
        (b.lastActiveAt ?? "").localeCompare(a.lastActiveAt ?? "") ||
        a.subject.localeCompare(b.subject),
    )
    .slice(0, END_USERS_LIMIT);
}
