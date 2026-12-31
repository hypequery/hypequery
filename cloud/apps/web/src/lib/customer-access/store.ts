import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { embedSettings, gatewayCredentials } from "@/db/schema";
import { isLiveCredential } from "@/lib/gateway-credentials/store";
import { auditActingFor, withVia } from "@/lib/audit/acting";
import { atomically, auditEventForProject } from "@/lib/audit/store";
import { chosenAccessMode, type AcceptedAccessMode } from "./access-mode";

/**
 * What Customer access step 2 recorded for a project, and the server key
 * it created when the mode needs one. Null fields until a mode is chosen.
 */
export async function readCustomerAccess(projectId: string) {
  const [row] = await db
    .select({
      mode: embedSettings.accessMode,
      completedAt: embedSettings.accessCompletedAt,
      completedByUserId: embedSettings.accessCompletedByUserId,
      credential: {
        id: gatewayCredentials.id,
        label: gatewayCredentials.label,
        tokenPrefix: gatewayCredentials.tokenPrefix,
        revokedAt: gatewayCredentials.revokedAt,
        expiresAt: gatewayCredentials.expiresAt,
      },
    })
    .from(embedSettings)
    .leftJoin(
      gatewayCredentials,
      and(
        eq(gatewayCredentials.id, embedSettings.accessCredentialId),
        eq(gatewayCredentials.projectId, embedSettings.projectId),
      ),
    )
    .where(eq(embedSettings.projectId, projectId))
    .limit(1);
  const credential = row?.credential ?? null;
  const mode = chosenAccessMode(row?.mode ?? null);
  return {
    mode,
    completedAt: mode === null ? null : (row?.completedAt ?? null),
    completedByUserId: mode === null ? null : (row?.completedByUserId ?? null),
    credential: credential
      ? {
          id: credential.id,
          label: credential.label,
          tokenPrefix: credential.tokenPrefix,
          active: isLiveCredential(credential),
        }
      : null,
  };
}

export type CustomerAccess = Awaited<ReturnType<typeof readCustomerAccess>>;

/**
 * Records the chosen mode, who chose it and when. `credentialId` replaces the
 * mode's server key when given and is left as it is otherwise. The settings
 * revision is untouched: it guards the allowed origins, which this doesn't
 * change, so an origins edit in flight isn't refused because of it.
 */
export async function saveCustomerAccessMode(
  projectId: string,
  input: {
    readonly mode: AcceptedAccessMode;
    readonly userId: string;
    readonly credentialId?: string;
    readonly now?: Date;
  },
) {
  const values = {
    accessMode: input.mode,
    accessCompletedAt: input.now ?? new Date(),
    accessCompletedByUserId: input.userId,
    ...(input.credentialId === undefined ? {} : { accessCredentialId: input.credentialId }),
  };
  // Concurrent changes to one project's mode run one at a time (the lock),
  // so the log's last event matches the mode that stays. The event goes before
  // the write, so it reads what it replaces, and is written only when the mode
  // or the credential it uses changes.
  const stored = (
    column: typeof embedSettings.accessMode | typeof embedSettings.accessCredentialId,
  ) =>
    sql`(SELECT ${column} FROM ${embedSettings} WHERE ${embedSettings.projectId} = ${projectId})`;
  const changes =
    input.credentialId === undefined
      ? sql`${stored(embedSettings.accessMode)} IS DISTINCT FROM ${input.mode}`
      : sql`(${stored(embedSettings.accessMode)} IS DISTINCT FROM ${input.mode}
          OR ${stored(embedSettings.accessCredentialId)} IS DISTINCT FROM ${input.credentialId})`;
  const acting = auditActingFor(input.userId);
  await atomically((executor) => [
    executor.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`customer-access:${projectId}`}))`,
    ),
    executor.execute(
      auditEventForProject({
        projectId,
        actor: acting.actor,
        action: "customer_access.mode_changed",
        targetType: "project",
        targetId: projectId,
        onlyIf: changes,
        stampedOnWrite: true,
        storedMetadata: sql`jsonb_build_object(
          'previousMode', ${stored(embedSettings.accessMode)},
          'previousCredentialId', ${stored(embedSettings.accessCredentialId)})`,
        metadata: withVia(
          {
            mode: input.mode,
            ...(input.credentialId === undefined ? {} : { credentialId: input.credentialId }),
          },
          acting,
        ),
      }),
    ),
    executor
      .insert(embedSettings)
      .values({ projectId, ...values })
      .onConflictDoUpdate({ target: embedSettings.projectId, set: values }),
  ]);
}
