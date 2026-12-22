import { and, count, desc, eq, gt, isNotNull, isNull, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { metricRequests, user } from "@/db/schema";

/** Longest request kept; the rest is cut. */
export const MAX_METRIC_REQUEST_LENGTH = 1000;
/** Open requests one member may have in a project at a time. */
export const MAX_OPEN_METRIC_REQUESTS = 20;

export type MetricRequestResolution = "drafted" | "dismissed";

/** Why a request was not recorded; the message can be shown to the member as is. */
export class MetricRequestError extends Error {
  constructor(
    readonly reason: "empty" | "limit",
    message: string,
  ) {
    super(message);
    this.name = "MetricRequestError";
  }
}

/** Trims, collapses whitespace and caps the request's length. */
export function normalizeMetricRequest(text: string): string {
  return text.trim().replace(/\s+/g, " ").slice(0, MAX_METRIC_REQUEST_LENGTH).trim();
}

/**
 * Records what an analyst asked for. Asking again for the same thing while it
 * is still open returns the open request instead of a second one. Throws
 * `MetricRequestError` when the request is empty or the member already has
 * `MAX_OPEN_METRIC_REQUESTS` open in the project. Two concurrent asks may
 * each pass the checks; that only costs a duplicate row.
 */
export async function recordMetricRequest(input: {
  projectId: string;
  userId: string;
  request: string;
  threadId?: string | null;
}): Promise<{ id: string }> {
  const request = normalizeMetricRequest(input.request);
  if (!request) throw new MetricRequestError("empty", "Say which metric you need.");
  const open = await db
    .select({ id: metricRequests.id, request: metricRequests.request })
    .from(metricRequests)
    .where(
      and(
        eq(metricRequests.projectId, input.projectId),
        eq(metricRequests.requestedByUserId, input.userId),
        isNull(metricRequests.resolvedAt),
      ),
    );
  const same = open.find((row) => row.request.toLowerCase() === request.toLowerCase());
  if (same) return { id: same.id };
  if (open.length >= MAX_OPEN_METRIC_REQUESTS) {
    throw new MetricRequestError(
      "limit",
      `You already have ${MAX_OPEN_METRIC_REQUESTS} open metric requests. Wait for your team to pick some up before asking for more.`,
    );
  }
  const [row] = await db
    .insert(metricRequests)
    .values({
      projectId: input.projectId,
      requestedByUserId: input.userId,
      request,
      threadId: input.threadId ?? null,
    })
    .returning({ id: metricRequests.id });
  return { id: row!.id };
}

const resolver = alias(user, "metric_request_resolver");

/**
 * The Inbox's requests: open ones newest first, or closed ones most recently
 * closed first, with who asked and who closed it.
 */
export async function listMetricRequests(projectId: string, state: "open" | "closed", limit = 100) {
  const rows = await db
    .select({
      id: metricRequests.id,
      request: metricRequests.request,
      // Only closed corrections from before 0103, kept as history.
      trace: metricRequests.trace,
      createdAt: metricRequests.createdAt,
      resolvedAt: metricRequests.resolvedAt,
      resolution: metricRequests.resolution,
      authorName: user.name,
      authorEmail: user.email,
      resolverName: resolver.name,
      resolverEmail: resolver.email,
    })
    .from(metricRequests)
    .leftJoin(user, eq(user.id, metricRequests.requestedByUserId))
    .leftJoin(resolver, eq(resolver.id, metricRequests.resolvedByUserId))
    .where(
      and(
        eq(metricRequests.projectId, projectId),
        state === "open" ? isNull(metricRequests.resolvedAt) : isNotNull(metricRequests.resolvedAt),
      ),
    )
    .orderBy(
      state === "open" ? desc(metricRequests.createdAt) : desc(metricRequests.resolvedAt),
      desc(metricRequests.id),
    )
    .limit(limit);
  return rows.map((row) => ({
    ...row,
    createdAt: new Date(row.createdAt).toISOString(),
    resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
  }));
}

/** A member's own request, as their chat shows it: what they asked and the team's reply. */
export type MyMetricRequest = {
  readonly id: string;
  readonly request: string;
  /** ISO 8601. */
  readonly createdAt: string;
  /** Null while it waits for the team. */
  readonly resolution: MetricRequestResolution | null;
};

/** How long a closed request stays on its member's chat after the team replied. */
const SHOWN_AFTER_REPLY_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * A member's recent requests in the project, newest first: open ones, and
 * those the team replied to in the last two weeks, so they see the reply.
 */
export async function listMyMetricRequests(
  projectId: string,
  userId: string,
  limit = 5,
): Promise<MyMetricRequest[]> {
  const rows = await db
    .select({
      id: metricRequests.id,
      request: metricRequests.request,
      createdAt: metricRequests.createdAt,
      resolution: metricRequests.resolution,
      resolvedAt: metricRequests.resolvedAt,
    })
    .from(metricRequests)
    .where(
      and(
        eq(metricRequests.projectId, projectId),
        eq(metricRequests.requestedByUserId, userId),
        // Only a request made in the chat: older corrections sent to the team carry a trace.
        isNull(metricRequests.trace),
        or(
          isNull(metricRequests.resolvedAt),
          gt(metricRequests.resolvedAt, new Date(Date.now() - SHOWN_AFTER_REPLY_MS)),
        ),
      ),
    )
    .orderBy(desc(metricRequests.createdAt), desc(metricRequests.id))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    request: row.request,
    createdAt: new Date(row.createdAt).toISOString(),
    resolution: row.resolvedAt ? (row.resolution ?? "dismissed") : null,
  }));
}

/** How many requests in the project are open, for the Inbox's count. */
export async function countOpenMetricRequests(projectId: string): Promise<number> {
  const [row] = await db
    .select({ count: count() })
    .from(metricRequests)
    .where(and(eq(metricRequests.projectId, projectId), isNull(metricRequests.resolvedAt)));
  return Number(row?.count ?? 0);
}

/** Closes an open request in the project; false when there is none with that id. */
export async function resolveMetricRequest(input: {
  projectId: string;
  id: string;
  userId: string;
  resolution: MetricRequestResolution;
}): Promise<boolean> {
  const resolved = await db
    .update(metricRequests)
    .set({ resolvedAt: new Date(), resolution: input.resolution, resolvedByUserId: input.userId })
    .where(
      and(
        eq(metricRequests.projectId, input.projectId),
        eq(metricRequests.id, input.id),
        isNull(metricRequests.resolvedAt),
      ),
    )
    .returning({ id: metricRequests.id });
  return resolved.length > 0;
}
