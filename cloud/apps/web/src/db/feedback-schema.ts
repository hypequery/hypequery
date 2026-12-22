import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { createdAt, projectRef, tz, updatedAt, uuidPk } from "./columns";
import { user } from "./auth-schema";
import { chatTurnRecords } from "./chat-record-schema";
import { projects } from "./schema";

/**
 * A verified answer, one question → reading pair a person settled:
 * a correction whose fix shipped (`pending-release` until its draft is
 * published), an Editor's thumbs-up (`active` at once), or one added by hand.
 * The resolver's one `verified` matcher reads the active ones; a release that
 * drops a field one names makes it `stale`. Designed so a later evals track
 * adds expected numbers and a tolerance to these rows rather than a table of
 * its own.
 */
export const verifiedAnswers = pgTable(
  "verified_answer",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    question: text("question").notNull(),
    /** Lowercase words, for matching and so one question isn't verified twice. */
    normalisedQuestion: text("normalised_question").notNull(),
    dataset: text("dataset").notNull(),
    /** The corrected or confirmed answer query. */
    query: jsonb("query").$type<Record<string, unknown>>().notNull(),
    /** Which readings it pins: `{ pins: [{ phrase, target }] }`. */
    interpretation: jsonb("interpretation").$type<Record<string, unknown>>().notNull(),
    /** `{ kind: "correction" | "confirmation" | "manual", feedbackId?, recordId?, answerId? }`. */
    source: jsonb("source").$type<Record<string, unknown>>().notNull(),
    asOf: date("as_of", { mode: "string" }).notNull(),
    /** The release it was verified against. */
    releaseIdentity: text("release_identity"),
    status: text("status").$type<"active" | "pending-release" | "stale" | "removed">().notNull(),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    removedByUserId: text("removed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    removedAt: tz("removed_at"),
  },
  (table) => [
    index("verified_answer_project_status_idx").on(table.projectId, table.status),
    check(
      "verified_answer_status_check",
      sql`${table.status} IN ('active', 'pending-release', 'stale', 'removed')`,
    ),
  ],
);

/**
 * One flag, thumb or correction on an answer, numbered per project
 * ("Correction #12"). Hidden from the chat; Editors see it in the Inbox.
 * Its status follows the fix: open → previewed → inDraft → released (or
 * noChange / dismissed). Deleting the thread nulls `record_id` (the record
 * goes with it) and a database trigger blanks `text`; the summary and status stay.
 */
export const answerFeedback = pgTable(
  "answer_feedback",
  {
    id: uuidPk(),
    projectId: projectRef(() => projects.id),
    number: integer("number").notNull(),
    recordId: text("record_id").references(() => chatTurnRecords.id, { onDelete: "set null" }),
    answerId: text("answer_id").notNull(),
    tenantId: text("tenant_id"),
    authorUserId: text("author_user_id").references(() => user.id, { onDelete: "set null" }),
    kind: text("kind").$type<"thumbs-up" | "thumbs-down" | "flag" | "correction">().notNull(),
    nodeId: text("node_id"),
    /** The member's words; blanked when the thread is deleted. */
    text: text("text"),
    /** The question and answer title, and the reading in short: what Editors see. */
    summary: jsonb("summary").$type<Record<string, unknown>>(),
    diagnosis: jsonb("diagnosis").$type<Record<string, unknown>>(),
    /**
     * A correction an Analyst sent to the team: a projected copy of the
     * flagged answer's trace with the part and the change they propose
     * (`{ ...projection, partId?, fix? }`), the only way another member sees it.
     */
    trace: jsonb("trace").$type<Record<string, unknown>>(),
    correctedQuery: jsonb("corrected_query").$type<Record<string, unknown>>(),
    /** The change staged in its draft (a `Fix`), so the row can say what changed. */
    fix: jsonb("fix").$type<Record<string, unknown>>(),
    /**
     * How the row came about: `feedback` (a thumb or a flag), `diagnosis` (a
     * flag the chat diagnosed), `team` (an Analyst's correction sent to the
     * team) or `staged` (an Editor's own correction, saved straight into a
     * draft: already acted on, so never in the Inbox).
     */
    origin: text("origin")
      .$type<"feedback" | "diagnosis" | "team" | "staged">()
      .notNull()
      .default("feedback"),
    status: text("status")
      .$type<"open" | "previewed" | "inDraft" | "released" | "noChange" | "dismissed">()
      .notNull()
      .default("open"),
    draftId: text("draft_id"),
    draftName: text("draft_name"),
    releasedIn: integer("released_in"),
    verifiedAnswerId: text("verified_answer_id").references(() => verifiedAnswers.id, {
      onDelete: "set null",
    }),
    /**
     * When its sender chose to send it to the team, having been told the team
     * sees the question and the answer: "Report a problem" with their words, or
     * "Send to your team". Only these are in the Inbox; thumbs never are.
     */
    sharedAt: tz("shared_at"),
    /** Who closed it by hand in the Inbox (`noChange` or `dismissed`), and when. */
    closedByUserId: text("closed_by_user_id").references(() => user.id, { onDelete: "set null" }),
    closedAt: tz("closed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("answer_feedback_project_number_uidx").on(table.projectId, table.number),
    index("answer_feedback_answer_idx").on(table.answerId),
    index("answer_feedback_draft_idx").on(table.draftId),
    check(
      "answer_feedback_status_check",
      sql`${table.status} IN ('open', 'previewed', 'inDraft', 'released', 'noChange', 'dismissed')`,
    ),
    check(
      "answer_feedback_origin_check",
      sql`${table.origin} IN ('feedback', 'diagnosis', 'team', 'staged')`,
    ),
    check(
      "answer_feedback_kind_check",
      sql`${table.kind} IN ('thumbs-up', 'thumbs-down', 'flag', 'correction')`,
    ),
  ],
);
