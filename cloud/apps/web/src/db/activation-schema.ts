import { sql } from "drizzle-orm";
import { check, index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

import type { ActivationMilestone, ActivationSource } from "@/lib/activation/model";
import { projectRef, tz, uuidPk } from "./columns";
import { projects } from "./schema";

/**
 * One authoritative product-activation observation. Rows are append-only:
 * retries use the same opaque event key, while every current first-ever
 * milestone is also unique per project even when separate attempts have
 * different keys. The key is a digest (never a request ID or client-supplied text).
 */
export const projectActivationEvents = pgTable(
  "project_activation_event",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    milestone: text("milestone").$type<ActivationMilestone>().notNull(),
    source: text("source").$type<ActivationSource>().notNull(),
    eventKey: text("event_key").notNull(),
    /** The immutable release behind the observation, when the boundary knows it. */
    releaseIdentity: text("release_identity"),
    occurredAt: tz("occurred_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("project_activation_event_key_uidx").on(
      table.projectId,
      table.milestone,
      table.eventKey,
    ),
    // The current vocabulary is durable project state, not an attempt log. Keep
    // this predicate explicit so a future repeatable event must make that choice
    // in its migration instead of silently growing these first-ever milestones.
    uniqueIndex("project_activation_event_first_uidx")
      .on(table.projectId, table.milestone)
      .where(
        sql`${table.milestone} IN ('published_first_release', 'cloud_first_query_succeeded', 'mcp_client_initialized', 'mcp_first_tool_succeeded', 'rest_first_request_succeeded', 'sdk_first_request_succeeded', 'customer_access_configured', 'test_customer_query_succeeded', 'brand_saved', 'slack_connect_requested', 'feedback_submitted')`,
      ),
    index("project_activation_event_project_time_idx").on(table.projectId, table.occurredAt),
    check(
      "project_activation_event_milestone_check",
      sql`${table.milestone} IN ('published_first_release', 'cloud_first_query_succeeded', 'mcp_client_initialized', 'mcp_first_tool_succeeded', 'rest_first_request_succeeded', 'sdk_first_request_succeeded', 'customer_access_configured', 'test_customer_query_succeeded', 'brand_saved', 'slack_connect_requested', 'feedback_submitted')`,
    ),
    check(
      "project_activation_event_source_check",
      sql`${table.source} IN ('publication', 'cloud_chat', 'mcp', 'gateway', 'settings', 'support', 'feedback')`,
    ),
    check("project_activation_event_key_check", sql`length(${table.eventKey}) = 64`),
  ],
);
