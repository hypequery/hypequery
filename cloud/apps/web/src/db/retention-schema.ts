import { sql } from "drizzle-orm";
import { check, integer, pgTable, text } from "drizzle-orm/pg-core";

import { RETENTION_PERIODS } from "../../scripts/retention-periods.mjs";
import { organization } from "./auth-schema";
import { updatedAt } from "./columns";

const range = ({
  column,
  minDays,
  maxDays,
}: {
  column: string;
  minDays: number;
  maxDays: number;
}) => sql.raw(`"${column}" BETWEEN ${minDays} AND ${maxDays}`);

/**
 * How long an organisation keeps its request logs, chats and audit log, in
 * days (Settings › Data retention). Null, or no row, is the default
 * (`scripts/retention-periods.mjs`). The clean-up jobs apply what is saved
 * here whatever the organisation's plan is now: changing a period needs the
 * entitlement, keeping one doesn't.
 */
export const organizationRetention = pgTable(
  "organization_retention",
  {
    organizationId: text("organization_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    requestLogDays: integer("request_log_days"),
    chatDays: integer("chat_days"),
    auditLogDays: integer("audit_log_days"),
    updatedAt: updatedAt(),
  },
  () => [
    check("organization_retention_request_log_check", range(RETENTION_PERIODS.requestLogs)),
    check("organization_retention_chat_check", range(RETENTION_PERIODS.chats)),
    check("organization_retention_audit_log_check", range(RETENTION_PERIODS.auditLog)),
  ],
);
