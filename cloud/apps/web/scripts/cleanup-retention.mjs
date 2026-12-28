import { pathToFileURL } from "node:url";
import pg from "pg";

import { RETENTION_PERIODS, retentionCutoffSql } from "./retention-periods.mjs";

/**
 * Retention (docs/data-retention.md): deletes what the product no longer needs and
 * no foreign key removes on its own. Request logs and chat threads have their
 * own jobs (cleanup-request-logs.mjs, cleanup-embed-threads.mjs); this one
 * covers expired sign-in artifacts, revoked customer sign-ins, rows a deleted
 * draft, project or organisation leaves behind, and the usage and audit
 * history past its period. Periods are the policy's, for founder review.
 */

const HOUR = 60 * 60 * 1_000;
const DAY = 24 * HOUR;

/** Revoked tenant MCP grants keep the end user's subject and email; the Usage page counts a month back. */
export const REVOKED_TENANT_GRANT_RETENTION_DAYS = 90;
/** Expired invitations name the invitee's email; a month lets an Admin see one lapsed. */
export const EXPIRED_INVITATION_RETENTION_DAYS = 30;
/** Usage ledger and chat token counters: thirteen months, a year and its comparison month. */
export const HISTORY_RETENTION_DAYS = 400;
/** A bundle is stored moments before its release; one with no release a day later is orphaned. */
export const ORPHANED_BUNDLE_GRACE_HOURS = 24;
/**
 * Better Auth writes `timestamp without time zone`; a day's grace keeps a row
 * whose stored zone differs from the job's from going early.
 */
const NAIVE_TIMESTAMP_GRACE_HOURS = 24;

export const RETENTION_DELETE_BATCH_SIZE = 5_000;

/**
 * Literal SQL only: every table, condition and cutoff is fixed here, never
 * built from input. `$1` is the rule's cutoff; rules without one take none.
 * `expired` replaces `where` when the rows to delete are found through another
 * table: a query for their `ctid`.
 */
export const RETENTION_RULES = Object.freeze([
  // Expired sign-in and session artifacts: never read again once expired.
  { name: "mcpSessions", table: "mcp_session", where: "expires_at < $1", age: 0 },
  { name: "connectionLinks", table: "connection_link", where: "expires_at < $1", age: 0 },
  {
    name: "cliAuthorizationRequests",
    table: "cli_authorization_request",
    where: "expires_at < $1",
    age: 0,
  },
  {
    name: "cliAuthorizationCodes",
    table: "cli_authorization_code",
    where: "expires_at < $1",
    age: 0,
  },
  {
    name: "oauthAuthorizationRequests",
    table: "oauth_authorization_request",
    where: "expires_at < $1",
    age: 0,
  },
  {
    name: "oauthAuthorizationCodes",
    table: "oauth_authorization_code",
    where: "expires_at < $1",
    age: 0,
  },
  {
    name: "tenantMcpAuthorizations",
    table: "tenant_mcp_authorization",
    where: "expires_at < $1",
    age: 0,
  },
  { name: "tenantMcpTokens", table: "tenant_mcp_token", where: "expires_at < $1", age: 0 },
  {
    name: "sessions",
    table: '"session"',
    where: "expires_at < $1",
    age: NAIVE_TIMESTAMP_GRACE_HOURS * HOUR,
  },
  {
    name: "verifications",
    table: "verification",
    where: "expires_at < $1",
    age: NAIVE_TIMESTAMP_GRACE_HOURS * HOUR,
  },
  {
    name: "oauthClientAssertions",
    table: "oauth_client_assertion",
    where: "expires_at < $1",
    age: NAIVE_TIMESTAMP_GRACE_HOURS * HOUR,
  },
  {
    name: "invitations",
    table: "invitation",
    where: "expires_at < $1",
    age: EXPIRED_INVITATION_RETENTION_DAYS * DAY,
  },
  // Revoked customer sign-ins; their tokens cascade.
  {
    name: "revokedTenantMcpGrants",
    table: "tenant_mcp_grant",
    where: "revoked_at < $1",
    age: REVOKED_TENANT_GRANT_RETENTION_DAYS * DAY,
  },
  // Left behind by a deleted draft: nothing reads a ledger without its draft,
  // and Published keeps its own frozen copy (onboarding_ledger_release).
  {
    name: "orphanedOnboardingEntries",
    table: "onboarding_entry",
    where:
      "NOT EXISTS (SELECT 1 FROM deployment_draft AS draft WHERE draft.id = onboarding_entry.draft_id)",
    age: null,
  },
  // Left behind by a deleted project or organisation (bundles are content-addressed,
  // with no project key); their files cascade.
  {
    name: "orphanedBundles",
    table: "deployment_bundle",
    where: `created_at < $1
      AND NOT EXISTS (SELECT 1 FROM deployment_release AS r WHERE r.bundle_identity = deployment_bundle.identity)
      AND NOT EXISTS (SELECT 1 FROM deployment_operation AS o WHERE o.bundle_identity = deployment_bundle.identity)`,
    age: ORPHANED_BUNDLE_GRACE_HOURS * HOUR,
  },
  // A ClickHouse credential no connection uses: secrets are keyed by organisation,
  // connections by project, so deleting a project alone would strand it. The
  // secret and its connection are written together, so a day's grace is ample.
  {
    name: "orphanedClickHouseCredentials",
    table: "encrypted_secret",
    where: `purpose = 'clickhouse-credentials' AND updated_at < $1
      AND NOT EXISTS (SELECT 1 FROM clickhouse_connection AS c WHERE c.credentials_secret_id = encrypted_secret.id)`,
    age: ORPHANED_BUNDLE_GRACE_HOURS * HOUR,
  },
  // History past its period, including what outlived its organisation.
  {
    name: "usageMeterEvents",
    table: "usage_meter_event",
    where: "completed_at < $1",
    age: HISTORY_RETENTION_DAYS * DAY,
  },
  {
    name: "embedChatUsage",
    table: "embed_chat_usage",
    where: "day < $1::date",
    age: HISTORY_RETENTION_DAYS * DAY,
  },
  {
    name: "semanticChatUsage",
    table: "semantic_chat_usage",
    where: "day < $1::date",
    age: HISTORY_RETENTION_DAYS * DAY,
  },
  {
    // Each organisation's own period (`organization_retention`, or the default), one
    // organisation at a time, so what it keeps for longer is never scanned. An event
    // goes with its organisation, so none is left out.
    name: "auditEvents",
    table: "audit_event",
    expired: `SELECT event.ctid
      FROM organization
      LEFT JOIN organization_retention AS retention
        ON retention.organization_id = organization.id
      CROSS JOIN LATERAL (
        SELECT ctid FROM audit_event
        WHERE organization_id = organization.id
          AND created_at < ${retentionCutoffSql(RETENTION_PERIODS.auditLog)}
        LIMIT $2
      ) AS event`,
    age: 0,
  },
]);

/** Deletes one bounded batch a rule selects; returns how many rows went. */
export async function deleteRetentionBatch(
  client,
  rule,
  now = new Date(),
  batchSize = RETENTION_DELETE_BATCH_SIZE,
) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
    throw new RangeError("Retention batch size must be between 1 and 10,000.");
  }
  if (!RETENTION_RULES.includes(rule)) throw new RangeError("Unknown retention rule.");
  const params = rule.age === null ? [batchSize] : [new Date(now.getTime() - rule.age), batchSize];
  const limit = `$${params.length}`;
  const expired = rule.expired ?? `SELECT ctid FROM ${rule.table} WHERE ${rule.where}`;
  const result = await client.query(
    `DELETE FROM ${rule.table}
     WHERE ctid = ANY (ARRAY(${expired} LIMIT ${limit}))`,
    params,
  );
  return result.rowCount ?? 0;
}

/** Runs every rule to completion, oldest table first; returns rows deleted per rule. */
export async function enforceRetention(
  client,
  { now = new Date(), batchSize = RETENTION_DELETE_BATCH_SIZE } = {},
) {
  /** @type {Record<string, number>} */
  const deleted = {};
  for (const rule of RETENTION_RULES) {
    let total = 0;
    let batch;
    do {
      batch = await deleteRetentionBatch(client, rule, now, batchSize);
      total += batch;
    } while (batch === batchSize);
    deleted[rule.name] = total;
  }
  return deleted;
}

async function main() {
  const connectionString = process.env.DATA_RETENTION_DATABASE_URL?.trim();
  if (!connectionString) throw new Error("DATA_RETENTION_DATABASE_URL is required.");
  const pool = new pg.Pool({
    connectionString,
    application_name: "hypequery-data-retention",
    max: 1,
  });
  try {
    const now = new Date();
    const deleted = await enforceRetention(pool, { now });
    // Counts only: never row contents, identifiers or tenants.
    console.log(
      JSON.stringify({ event: "data_retention_complete", at: now.toISOString(), deleted }),
    );
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
