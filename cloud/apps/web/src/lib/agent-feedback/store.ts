import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";

import { usageSubjectHash } from "@/lib/usage-metering/subject";
import type { GatewayLimiterStore } from "@/lib/limits/limiter-store";
import type { FeedbackReport } from "./input";
import type { FeedbackContext } from "./context";
import { redactOptional, redactSecrets } from "./redact";

export type { FeedbackContext } from "./context";

/**
 * Where a report was filed. `v1` and `connector` are `feedback.create`;
 * `project_mcp` and `draft_mcp` are `hypequery_feedback` on a project's own
 * MCP endpoints (including the customer origin).
 */
export type FeedbackSurface = "v1" | "connector" | "project_mcp" | "draft_mcp" | "cloud_ui";

/**
 * Who filed a report, as the route authenticated them. A customer's project
 * and tenant are the credential's; the organisation is always read from the
 * project when there is one, so a report can't be filed into another
 * organisation by naming it.
 */
export type FeedbackReporter =
  | {
      readonly kind: "member";
      readonly userId: string;
      /** Known on `/v1` and the connector; read from the project on a project endpoint. */
      readonly organizationId?: string;
      readonly projectId: string | null;
    }
  | {
      readonly kind: "credential";
      readonly credentialId: string;
      readonly projectId: string;
      readonly tenantKey: string | null;
    }
  | {
      readonly kind: "customer";
      readonly projectId: string;
      readonly tenantKey: string | null;
      /** The customer's identifier; only its project-scoped pseudonym is kept. */
      readonly subject: string;
    };

/** 10 reports an hour per reporter (plans/agent-surface.md "Feedback"), all at once if need be. */
export const FEEDBACK_RATE = { perHour: 10 } as const;
const EMISSION_MS = (60 * 60 * 1000) / FEEDBACK_RATE.perHour;
const TOLERANCE_MS = EMISSION_MS * (FEEDBACK_RATE.perHour - 1);

/**
 * 100 reports an hour per project (per organisation with no project), over
 * every reporter. A customer's bucket is keyed by a subject their company
 * signs, so the per-reporter limit alone doesn't bound one company.
 */
export const FEEDBACK_PROJECT_RATE = { perHour: 100 } as const;
const PROJECT_EMISSION_MS = (60 * 60 * 1000) / FEEDBACK_PROJECT_RATE.perHour;
const PROJECT_TOLERANCE_MS = PROJECT_EMISSION_MS * (FEEDBACK_PROJECT_RATE.perHour - 1);

const MAX_CLIENT_LENGTH = 200;

export type FeedbackRow = {
  readonly id: string;
  readonly organizationId: string | null;
  readonly projectId: string | null;
  readonly surface: FeedbackSurface;
  readonly actorKind: FeedbackReporter["kind"];
  readonly actorId: string | null;
  readonly tenantKey: string | null;
  readonly subjectHash: string | null;
  readonly kind: string;
  readonly severity: string | null;
  readonly summary: string;
  readonly details: string | null;
  readonly attempted: string | null;
  readonly expected: string | null;
  readonly tool: string | null;
  readonly errorCode: string | null;
  readonly client: string | null;
  readonly context: FeedbackContext | null;
  readonly requestId: string;
  readonly createdAt: Date;
};

/** The reporter's rate-limit bucket: one per member, credential or customer pseudonym. */
export function feedbackRateKey(reporter: FeedbackReporter): string {
  switch (reporter.kind) {
    case "member":
      return `feedback:member:${reporter.userId}`;
    case "credential":
      return `feedback:credential:${reporter.credentialId}`;
    case "customer":
      return `feedback:customer:${usageSubjectHash(reporter.projectId, reporter.tenantKey, reporter.subject)}`;
  }
}

/** The bucket every reporter on one project shares; the organisation's when there is no project. */
export function feedbackProjectRateKey(reporter: FeedbackReporter): string | null {
  if (reporter.projectId) return `feedback:project:${reporter.projectId}`;
  return reporter.kind === "member" && reporter.organizationId
    ? `feedback:organization:${reporter.organizationId}`
    : null;
}

/** The row to store: every free-text field redacted, the customer's subject pseudonymised. */
export function feedbackRow(input: {
  readonly reporter: FeedbackReporter;
  readonly surface: FeedbackSurface;
  readonly report: FeedbackReport;
  readonly requestId: string;
  readonly userAgent: string | null;
  readonly now: Date;
  readonly id?: string;
  readonly context?: FeedbackContext | null;
}): FeedbackRow {
  const { reporter, report } = input;
  const customer = reporter.kind === "customer";
  return {
    id: input.id ?? randomUUID(),
    organizationId: reporter.kind === "member" ? (reporter.organizationId ?? null) : null,
    projectId: reporter.projectId,
    surface: input.surface,
    actorKind: reporter.kind,
    actorId:
      reporter.kind === "member"
        ? reporter.userId
        : reporter.kind === "credential"
          ? reporter.credentialId
          : null,
    tenantKey: reporter.kind === "member" ? null : reporter.tenantKey,
    subjectHash: customer
      ? usageSubjectHash(reporter.projectId, reporter.tenantKey, reporter.subject)
      : null,
    kind: report.kind,
    severity: report.severity ?? null,
    summary: redactSecrets(report.summary),
    details: redactOptional(report.details),
    attempted: redactOptional(report.attempted),
    expected: redactOptional(report.expected),
    tool: redactOptional(report.tool),
    errorCode: redactOptional(report.errorCode),
    client: redactOptional(input.userAgent?.slice(0, MAX_CLIENT_LENGTH)),
    context: input.context ?? null,
    requestId: input.requestId,
    createdAt: input.now,
  };
}

export type RecordFeedbackResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly reason: "rate-limited"; readonly retryAfterSeconds: number }
  | { readonly ok: false; readonly reason: "project-not-found" };

export type FeedbackStoreDependencies = {
  readonly limiter?: GatewayLimiterStore;
  readonly insert?: (row: FeedbackRow) => Promise<boolean>;
};

/**
 * Writes one row in one statement. With a project, the organisation is read
 * from the project row (and must match a member's), so the stored binding is
 * always the project's own.
 */
async function insertFeedbackRow(row: FeedbackRow): Promise<boolean> {
  const { db } = await import("@/db");
  const context = row.context ? sql`${JSON.stringify(row.context)}::jsonb` : sql`NULL`;
  const values = sql`${row.id}, ${row.surface}, ${row.actorKind}, ${row.actorId}, ${row.tenantKey},
    ${row.subjectHash}, ${row.kind}, ${row.severity}, ${row.summary}, ${row.details},
    ${row.attempted}, ${row.expected}, ${row.tool}, ${row.errorCode}, ${row.client}, ${context},
    ${row.requestId}, ${row.createdAt.toISOString()}::timestamptz`;
  const columns = sql`id, surface, actor_kind, actor_id, tenant_key, subject_hash, kind, severity,
    summary, details, attempted, expected, tool, error_code, client, context_json, request_id, created_at`;
  const result = row.projectId
    ? await db.execute(sql`
        INSERT INTO agent_feedback (${columns}, organization_id, project_id)
        SELECT ${values}, p.organization_id, p.id
        FROM project p
        WHERE p.id = ${row.projectId}
          ${row.organizationId ? sql`AND p.organization_id = ${row.organizationId}` : sql``}
        RETURNING id
      `)
    : row.organizationId
      ? await db.execute(sql`
          INSERT INTO agent_feedback (${columns}, organization_id, project_id)
          VALUES (${values}, ${row.organizationId}, NULL)
          RETURNING id
        `)
      : { rows: [] };
  return result.rows.length > 0;
}

/**
 * Records one report for an authenticated reporter: rate-limited per
 * reporter and per project, redacted, bound to the reporter's project and
 * organisation.
 */
export async function recordAgentFeedback(
  input: {
    readonly reporter: FeedbackReporter;
    readonly surface: FeedbackSurface;
    readonly report: FeedbackReport;
    readonly context?: FeedbackContext | null;
    readonly requestId: string;
    readonly userAgent: string | null;
    readonly now?: Date;
  },
  dependencies: FeedbackStoreDependencies = {},
): Promise<RecordFeedbackResult> {
  const now = input.now ?? new Date();
  const limiter =
    dependencies.limiter ??
    (await import("@/lib/limits/limiter-store")).postgresGatewayLimiterStore;
  const key = feedbackRateKey(input.reporter);
  const admitted = await limiter.consumeRate({
    key,
    emissionMs: EMISSION_MS,
    toleranceMs: TOLERANCE_MS,
    now,
  });
  if (!admitted.allowed) {
    return {
      ok: false,
      reason: "rate-limited",
      retryAfterSeconds: Math.max(1, Math.ceil(admitted.retryAfterMs / 1000)),
    };
  }
  const projectKey = feedbackProjectRateKey(input.reporter);
  if (projectKey) {
    const shared = await limiter.consumeRate({
      key: projectKey,
      emissionMs: PROJECT_EMISSION_MS,
      toleranceMs: PROJECT_TOLERANCE_MS,
      now,
    });
    if (!shared.allowed) {
      await limiter.refundRate({ key, emissionMs: EMISSION_MS });
      return {
        ok: false,
        reason: "rate-limited",
        retryAfterSeconds: Math.max(1, Math.ceil(shared.retryAfterMs / 1000)),
      };
    }
  }
  const row = feedbackRow({ ...input, now });
  const inserted = await (dependencies.insert ?? insertFeedbackRow)(row);
  if (!inserted) {
    await limiter.refundRate({ key, emissionMs: EMISSION_MS });
    if (projectKey) await limiter.refundRate({ key: projectKey, emissionMs: PROJECT_EMISSION_MS });
    return { ok: false, reason: "project-not-found" };
  }
  return { ok: true, id: row.id };
}
