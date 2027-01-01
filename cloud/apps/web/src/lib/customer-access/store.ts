import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { embedSettings, gatewayCredentials } from "@/db/schema";
import { isLiveCredential, liveCredential } from "@/lib/gateway-credentials/store";
import { auditActingFor, withVia } from "@/lib/audit/acting";
import { atomically, auditEventForProject } from "@/lib/audit/store";
import { KEY_ACCESS_MODES, chosenAccessMode, type AcceptedAccessMode } from "./access-mode";

const SERVER_KEY_COLUMNS = {
  id: gatewayCredentials.id,
  label: gatewayCredentials.label,
  tokenPrefix: gatewayCredentials.tokenPrefix,
  revokedAt: gatewayCredentials.revokedAt,
  expiresAt: gatewayCredentials.expiresAt,
};

/**
 * The newest live API key made on the Keys page that may name any customer.
 * Never a key limited to some customers, an MCP sign-in, or one the app keeps
 * for itself.
 */
async function newestServerKey(projectId: string) {
  const [key] = await db
    .select(SERVER_KEY_COLUMNS)
    .from(gatewayCredentials)
    .where(
      and(
        eq(gatewayCredentials.projectId, projectId),
        eq(gatewayCredentials.kind, "server"),
        isNull(gatewayCredentials.managedBy),
        sql`${gatewayCredentials.tenantAuthority}->>'kind' = 'trusted-server'`,
        liveCredential(),
      ),
    )
    .orderBy(desc(gatewayCredentials.createdAt), desc(gatewayCredentials.id))
    .limit(1);
  return key ?? null;
}

/**
 * How a project's app knows who's signed in, and the server key it uses when
 * the mode needs one: the recorded key while it's live, otherwise the newest
 * that fits. Null fields until a mode is chosen.
 */
export async function readCustomerAccess(projectId: string) {
  const [row] = await db
    .select({
      mode: embedSettings.accessMode,
      completedAt: embedSettings.accessCompletedAt,
      completedByUserId: embedSettings.accessCompletedByUserId,
      credential: SERVER_KEY_COLUMNS,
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
  const mode = chosenAccessMode(row?.mode ?? null);
  const recorded = row?.credential ?? null;
  const credential =
    mode !== null && KEY_ACCESS_MODES.has(mode) && !(recorded && isLiveCredential(recorded))
      ? ((await newestServerKey(projectId)) ?? recorded)
      : recorded;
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
