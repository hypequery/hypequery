import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text } from "drizzle-orm/pg-core";

import { createdAt, uuidPk } from "./columns";
import { organization } from "./auth-schema";
import { projects } from "./schema";
import type { FeedbackContext } from "@/lib/agent-feedback/context";

/**
 * Groups of similar agent feedback reports, found by the daily job
 * (decision 0019 §9). A cluster is keyed by where the reports came from
 * (surface, tool, error code) and holds the normalised words of its first
 * report, which later reports are compared with. Counts are read from the
 * reports, so a job that stops halfway leaves nothing to reconcile.
 *
 * Clusters span organisations: only the founders' digest reads them.
 */
export const agentFeedbackCluster = pgTable(
  "agent_feedback_cluster",
  {
    id: uuidPk(),
    /** `surface|tool|errorCode`, with `-` for an absent part. */
    groupKey: text("group_key").notNull(),
    surface: text("surface").notNull(),
    tool: text("tool"),
    errorCode: text("error_code"),
    /** The first report's summary, already redacted. */
    title: text("title").notNull(),
    /** The first report's normalised words, compared by the job. */
    signature: text("signature").array().notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("agent_feedback_cluster_group_key_idx").on(table.groupKey, table.createdAt)],
);

/**
 * A problem an agent reported through `feedback.create` (`/v1`, the
 * member connector) or the `hypequery_feedback` tool on a project's MCP
 * endpoint (decision 0019 §9). Free text is stripped of secrets before it is
 * written, and is untrusted wherever it is read.
 *
 * A customer's report is bound to the project and tenant of the credential
 * that filed it, never to anything in its arguments, and names its user only
 * by the project-scoped pseudonym the usage meter uses.
 */
export const agentFeedback = pgTable(
  "agent_feedback",
  {
    id: uuidPk(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    /** `v1`, `connector`, `project_mcp`, `draft_mcp` or the signed-in the app's UI. */
    surface: text("surface").notNull(),
    /** `member` (an app user), `credential` (an API key or OAuth client) or `customer`. */
    actorKind: text("actor_kind").notNull(),
    /** The user for a member, the credential for a credential; null for a customer. */
    actorId: text("actor_id"),
    /** The tenant the filing credential was bound to, if any. */
    tenantKey: text("tenant_key"),
    /** A customer's subject as `usageSubjectHash(project, tenant, subject)`. */
    subjectHash: text("subject_hash"),
    kind: text("kind").notNull(),
    severity: text("severity"),
    summary: text("summary").notNull(),
    details: text("details"),
    attempted: text("attempted"),
    expected: text("expected"),
    /** The tool or operation the report is about. */
    tool: text("tool"),
    errorCode: text("error_code"),
    /** What sent it: the HTTP User-Agent, redacted and truncated. */
    client: text("client"),
    /** Small, allowlisted technical context. Never arbitrary browser logs or page content. */
    context: jsonb("context_json").$type<FeedbackContext>(),
    requestId: text("request_id").notNull(),
    clusterId: text("cluster_id").references(() => agentFeedbackCluster.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
  },
  (table) => [
    index("agent_feedback_created_at_idx").on(table.createdAt),
    index("agent_feedback_organization_created_at_idx").on(table.organizationId, table.createdAt),
    index("agent_feedback_unclustered_idx")
      .on(table.createdAt)
      .where(sql`${table.clusterId} IS NULL`),
    index("agent_feedback_cluster_idx").on(table.clusterId),
    check(
      "agent_feedback_surface_check",
      sql`${table.surface} IN ('v1', 'connector', 'project_mcp', 'draft_mcp', 'cloud_ui')`,
    ),
    check(
      "agent_feedback_actor_kind_check",
      sql`${table.actorKind} IN ('member', 'credential', 'customer')`,
    ),
    check(
      "agent_feedback_customer_check",
      sql`${table.actorKind} <> 'customer' OR (${table.projectId} IS NOT NULL AND ${table.subjectHash} IS NOT NULL AND ${table.actorId} IS NULL)`,
    ),
    check(
      "agent_feedback_kind_check",
      sql`${table.kind} IN ('bug', 'confusing', 'missing', 'wrong_result', 'other')`,
    ),
    check(
      "agent_feedback_severity_check",
      sql`${table.severity} IS NULL OR ${table.severity} IN ('low', 'medium', 'high')`,
    ),
  ],
);
