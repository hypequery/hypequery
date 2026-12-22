import { sql, type SQL } from "drizzle-orm";
import type { auditEvents } from "@/db/schema";

/**
 * Audit events for management token writes, taking the organisation and
 * project from each stored token row `t` that `where` selects, and adding its
 * label, display prefix and how it was created (never its digest). With
 * `perRow`, each row gets its own event naming it, for a write that touches
 * many; otherwise the one event `audit` describes.
 */
export function managementTokenAuditInsert(input: {
  readonly audit: typeof auditEvents.$inferInsert;
  /** A condition on `management_token t`. */
  readonly where: SQL;
  readonly perRow: boolean;
}): SQL {
  const { audit } = input;
  return sql`
    INSERT INTO audit_event (
      id, organization_id, project_id, actor_type, actor_user_id, actor_credential_id,
      action, target_type, target_id, metadata_json, created_at
    )
    SELECT ${input.perRow ? sql`gen_random_uuid()::text` : sql`${audit.id}`},
      t.organization_id, t.project_id, ${audit.actorType},
      ${audit.actorUserId}::text, ${audit.actorCredentialId}::text, ${audit.action},
      ${audit.targetType}, ${input.perRow ? sql`t.id` : sql`${audit.targetId}::text`},
      jsonb_build_object('label', t.label, 'tokenPrefix', t.token_prefix, 'createdVia', t.created_via)
        || ${JSON.stringify(audit.metadata)}::jsonb,
      ${audit.createdAt!.toISOString()}::timestamptz
    FROM management_token t
    WHERE ${input.where}
  `;
}
