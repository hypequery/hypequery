import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";

import { projectRef, tz } from "./columns";
import { assistantThreads, embedThreads, projects } from "./schema";

/**
 * One row per chat turn, with the context the turn ran in (release,
 * prompt block hashes, memory notes, history window). Scoped and deleted like
 * its thread: an app chat's record goes with `assistant_thread`, an embedded
 * one's with `embed_thread`. Holds content, unlike the request log's
 * `assistant_request_log`, so it never outlives the thread.
 */
export const chatTurnRecords = pgTable(
  "chat_turn_record",
  {
    id: text("id").primaryKey(),
    projectId: projectRef(() => projects.id),
    threadId: text("thread_id").references(() => assistantThreads.id, { onDelete: "cascade" }),
    embedThreadId: text("embed_thread_id").references(() => embedThreads.id, {
      onDelete: "cascade",
    }),
    turnIndex: integer("turn_index").notNull(),
    surface: text("surface").$type<"draft" | "published" | "embed">().notNull(),
    actorKind: text("actor_kind").$type<"member" | "end-user">().notNull(),
    /** The member's user ID, or the credential an end user's token acted under. */
    actorId: text("actor_id").notNull(),
    /** The usage ledger's pseudonym, never the end user's subject. */
    endUserSubjectHash: text("end_user_subject_hash"),
    tenantId: text("tenant_id"),
    /** The request log's entry for the same turn. Not a foreign key: request logs age out first. */
    assistantRequestId: text("assistant_request_id"),
    releaseIdentity: text("release_identity"),
    activationRevision: text("activation_revision"),
    draftId: text("draft_id"),
    context: jsonb("context").$type<Record<string, unknown>>().notNull().default({}),
    outcome: text("outcome"),
    errorCode: text("error_code"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    creditMicros: bigint("credit_micros", { mode: "number" }).notNull().default(0),
    durationMs: integer("duration_ms"),
    startedAt: tz("started_at").notNull().defaultNow(),
    completedAt: tz("completed_at"),
  },
  (table) => [
    index("chat_turn_record_project_started_idx").on(table.projectId, table.startedAt),
    index("chat_turn_record_thread_turn_idx").on(table.threadId, table.turnIndex),
    index("chat_turn_record_embed_thread_idx").on(table.embedThreadId),
    // Logs' Open trace finds a record by its request-log entry.
    index("chat_turn_record_request_idx").on(table.assistantRequestId),
    check(
      "chat_turn_record_surface_check",
      sql`${table.surface} IN ('draft', 'published', 'embed')`,
    ),
    check("chat_turn_record_actor_kind_check", sql`${table.actorKind} IN ('member', 'end-user')`),
  ],
);

/**
 * What happened in a turn, in order: model requests, tool calls,
 * query attempts (refused ones included) and results (metadata only: rows
 * stay in the transcript), the answer and its claims, then outcome events
 * other routes append later (chip switches, thumbs, diagnoses, fixes).
 * `(record_id, seq)` is the key, so a retried flush writes nothing twice.
 */
export const chatTurnEvents = pgTable(
  "chat_turn_event",
  {
    recordId: text("record_id")
      .notNull()
      .references(() => chatTurnRecords.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    /** The answer the event is about: `run_query`'s tool_use id. */
    answerId: text("answer_id"),
    /** Who appended an outcome event; null for the turn's own events. */
    actorId: text("actor_id"),
    body: jsonb("body").$type<Record<string, unknown>>().notNull().default({}),
    at: tz("at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.recordId, table.seq] }),
    index("chat_turn_event_answer_idx").on(table.answerId),
  ],
);
