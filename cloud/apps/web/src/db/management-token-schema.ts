import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

import { createdAt, tz, userRef, uuidPk } from "./columns";
import { organization, user } from "./auth-schema";
import { projects } from "./schema";

/**
 * User-bound management tokens (`hqmt_v1_`) for the CLI and `/v1`
 * (decision 0019 §3). A token acts as its user in one organisation with at
 * most their live role's capabilities, narrowed by `capabilities` when set,
 * and only on `project` when set. Only a domain-separated digest is stored.
 */
export const managementToken = pgTable(
  "management_token",
  {
    id: uuidPk(),
    userId: userRef("user_id", "cascade"),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Limits project operations to this project; null for the whole organisation. */
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    /**
     * Where it was issued: `cli` (loopback sign-in), `device` (device sign-in)
     * or `eval` (a staging eval organisation's own member).
     */
    createdVia: text("created_via").notNull(),
    /** A cap below the user's role; null means the role's own capabilities. */
    capabilities: text("capabilities").array(),
    hashedToken: text("hashed_token").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    expiresAt: tz("expires_at").notNull(),
    lastUsedAt: tz("last_used_at"),
    revokedAt: tz("revoked_at"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("management_token_hashed_token_uidx").on(table.hashedToken),
    index("management_token_user_organization_idx").on(table.userId, table.organizationId),
    check(
      "management_token_created_via_check",
      sql`${table.createdVia} IN ('cli', 'device', 'eval')`,
    ),
  ],
);

/**
 * A pending device-authorization sign-in (RFC 8628). The CLI holds the
 * device code and polls; a signed-in member approves the user code in the
 * browser. Only domain-separated digests of both codes are stored. The
 * management token is minted when the approved request is first polled, by
 * `createManagementToken`, so membership and role are checked again then.
 */
export const cliDeviceAuthorization = pgTable(
  "cli_device_authorization",
  {
    id: uuidPk(),
    hashedDeviceCode: text("hashed_device_code").notNull(),
    hashedUserCode: text("hashed_user_code").notNull(),
    /** `pending`, then `approved` or `denied`; `consumed` once the token was issued. */
    status: text("status").notNull().default("pending"),
    /** The project slug the CLI asked to limit the token to, if any. */
    requestedProject: text("requested_project"),
    /** The capability cap the CLI asked for; null is the member's own role. */
    requestedCapabilities: text("requested_capabilities").array(),
    /** Seconds the CLI must wait between polls; raised by `slow_down`. */
    intervalSeconds: integer("interval_seconds").notNull().default(5),
    lastPolledAt: tz("last_polled_at"),
    /** Set on approval: who approved, in which organisation, for which project. */
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").references(() => organization.id, {
      onDelete: "cascade",
    }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    /** True when the token is limited to `project_id`, not just defaulting to it. */
    projectLimited: boolean("project_limited").notNull().default(false),
    expiresAt: tz("expires_at").notNull(),
    approvedAt: tz("approved_at"),
    consumedAt: tz("consumed_at"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("cli_device_authorization_device_code_uidx").on(table.hashedDeviceCode),
    uniqueIndex("cli_device_authorization_user_code_uidx").on(table.hashedUserCode),
    index("cli_device_authorization_expires_at_idx").on(table.expiresAt),
    check(
      "cli_device_authorization_status_check",
      sql`${table.status} IN ('pending', 'approved', 'denied', 'consumed')`,
    ),
  ],
);
