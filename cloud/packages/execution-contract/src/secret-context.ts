/**
 * ClickHouse credential secrets: opaque IDs and their encryption binding.
 *
 * A new secret's ID is `clickhouse-credentials:{projectId}` and its context
 * `clickhouse-credentials:{organizationId}:{projectId}`. Secrets written before
 * the project split kept their row, ID and ciphertext through migration 0073, so their
 * context still names the environment they were written for
 * (`clickhouse-credentials:{organizationId}:{environmentId}`). The AES
 * additional data and the KMS context were fixed at encryption, so a reader
 * never rewrites them.
 *
 * The ID is opaque and never decides the binding. A reader checks the stored
 * context against the connection's *owner*: the project, or the one legacy
 * environment that `legacy_environment_binding` maps to that project. A secret
 * copied or re-pointed to another project's connection, even in the same
 * organisation, therefore fails closed before a key is used.
 */
export const CLICKHOUSE_SECRET_PURPOSE = "clickhouse-credentials";

const PREFIX = `${CLICKHOUSE_SECRET_PURPOSE}:`;

/**
 * The project that owns a ClickHouse connection, and the pre-track-X
 * environment it replaced (from `legacy_environment_binding`), if any.
 */
export type ClickHouseSecretOwner = {
  readonly projectId: string;
  readonly legacyBindingId: string | null | undefined;
};

/** The secret ID for a newly written credential of a project. */
export function clickHouseSecretId(projectId: string): string {
  if (!projectId) throw new Error("ClickHouse secret binding is incomplete.");
  return `${PREFIX}${projectId}`;
}

/**
 * The context a project's ClickHouse secret is encrypted under. Use it to
 * write a new ciphertext (including a rotation of a migrated secret) and to
 * fill `encryption_context` for that row.
 */
export function newClickHouseSecretEncryptionContext(
  organizationId: string,
  projectId: string,
): string {
  if (!organizationId || !projectId) {
    throw new Error("ClickHouse secret binding is incomplete.");
  }
  return `${PREFIX}${organizationId}:${projectId}`;
}

/**
 * The context to decrypt a stored ClickHouse secret with.
 *
 * The stored context must be present and equal either the owning project's
 * context or, for a migrated secret, the context of the legacy environment
 * bound to that same project. Anything else (missing, another organization,
 * another project or environment, another purpose) fails closed before a key
 * is used.
 */
export function clickHouseSecretEncryptionContext(
  organizationId: string,
  owner: ClickHouseSecretOwner,
  storedContext: string | null | undefined,
): string {
  const expected = newClickHouseSecretEncryptionContext(organizationId, owner.projectId);
  if (storedContext == null || storedContext === "") {
    throw new Error("Stored ClickHouse secret has no encryption context.");
  }
  if (storedContext === expected) return storedContext;
  if (
    owner.legacyBindingId &&
    storedContext === newClickHouseSecretEncryptionContext(organizationId, owner.legacyBindingId)
  ) {
    return storedContext;
  }
  throw new Error("Stored ClickHouse secret context does not match its owner binding.");
}
