import {
  prepareProtocolDeploymentContractAnyVersion,
  prepareProtocolDeploymentBundleManifest,
  type ProtocolDeploymentContractAnyVersion,
} from "@hypequery/protocol";
import {
  isMaxQuerySeconds,
  type CloudSemanticExecutionRequest,
} from "@hypequery-app/execution-contract";
import { EXECUTOR_TABLES } from "@hypequery-app/execution-contract/executor-tables";
import type { EncryptedSecret } from "./secrets.js";

/**
 * Everything one invocation needs, resolved from authoritative the app's state.
 *
 * The gateway sends a project ID. This turns it into a contract and a
 * connection, and nothing in it comes from the request beyond the project, the
 * activation revision the gateway already authorized and, for a draft, the
 * draft's ID. Organization, connection and release ownership all come from
 * the app's state.
 */
export interface InvocationContext {
  readonly projectId: string;
  readonly organizationId: string;
  /** The project's protocol name, for the Core invocation target. */
  readonly protocolName: string;
  readonly releaseIdentity: string;
  /** Contract 2 or 3 (RFC 0015), stored exactly as it was published. */
  readonly deployment: ProtocolDeploymentContractAnyVersion;
  readonly connection: {
    readonly host: string;
    readonly database: string;
    readonly username: string;
    /** Identifies the credential generation, so a pool can be retired on rotation. */
    readonly secretId: string;
    /**
     * The persisted AAD/KMS context. Required: it keeps the binding the secret
     * was encrypted under, which for migrated rows is not this project's ID.
     */
    readonly encryptionContext: string;
    /**
     * The pre-track-X environment that became this project
     * (`legacy_environment_binding`), or null. A migrated secret's context
     * may name it, and no other environment.
     */
    readonly legacyEnvironmentId: string | null;
    readonly secretUpdatedAt: string;
    readonly secret: EncryptedSecret;
    /**
     * The connection's maximum query time in seconds, or null for the
     * default (today's 30 s deadline). Read only for semantic invocations.
     */
    readonly maxQuerySeconds: number | null;
  };
}

export class ActivationNotCallableError extends Error {
  readonly code = "HQ_EXEC_ACTIVATION_NOT_CALLABLE";
  constructor(message: string) {
    super(message);
    this.name = "ActivationNotCallableError";
  }
}

export class TargetNotFoundError extends Error {
  readonly code = "HQ_EXEC_TARGET_NOT_FOUND";
  constructor(message: string) {
    super(message);
    this.name = "TargetNotFoundError";
  }
}

export class ClickHouseNotConfiguredError extends Error {
  readonly code = "HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED";
  constructor(message: string) {
    super(message);
    this.name = "ClickHouseNotConfiguredError";
  }
}

export interface SqlClient {
  query<T>(text: string, values: readonly unknown[]): Promise<{ rows: T[] }>;
}

/**
 * Every table the executor reads, and so every table its read-only role is
 * granted `SELECT` on. The list is shared with the
 * web service, which grants them on a self-hosted instance.
 */
export { EXECUTOR_TABLES };

/**
 * Readiness: reads nothing from each table the executor queries, so a missing
 * grant or table fails `/readyz` instead of the first invocation.
 */
export async function probeStateReadiness(sql: SqlClient): Promise<void> {
  for (const table of EXECUTOR_TABLES) {
    await sql.query(`SELECT 1 FROM ${table} LIMIT 0`, []);
  }
  await sql.query(KMS_CONTEXT_VERSION_PROBE_SQL, []);
  await sql.query(MAX_QUERY_SECONDS_PROBE_SQL, []);
}

/**
 * Every connection lookup selects this column (migration 0074, decision 0021).
 * A build deployed before its migration, or a role granted `SELECT` per column
 * without it, stays out of service instead of failing every invocation.
 */
export const KMS_CONTEXT_VERSION_PROBE_SQL =
  "SELECT kms_context_version FROM encrypted_secret LIMIT 0";

/**
 * The same for the connection's maximum query time (migration 0101):
 * an executor deployed before its migration stays out of service rather
 * than failing every invocation.
 */
export const MAX_QUERY_SECONDS_PROBE_SQL =
  "SELECT max_query_seconds FROM clickhouse_connection LIMIT 0";

/**
 * The live release for one project, pinned to one revision.
 *
 * **Joined on the project's `current_revision`, not merely on the revision the
 * gateway asked for.** Decision 0008 requires a stale generation to fail
 * closed, and a lookup that found the revision by primary key alone would
 * happily execute against a release that has since been rolled back. The pin
 * has to be checked against what is active *now*, in the same statement, or
 * the check is a race. The activation and the release must both belong to the
 * project in that same statement too.
 *
 * With `DRAFT_RELEASE_SQL` and `CLICKHOUSE_SQL` this reads exactly
 * `EXECUTOR_TABLES`. Its Postgres role needs `SELECT` on exactly these and
 * nothing else: no auth tables, no billing, no write anywhere.
 */
const ACTIVE_RELEASE_SQL = `
  SELECT
    p.id                       AS project_id,
    p.organization_id          AS organization_id,
    p.protocol_name            AS protocol_name,
    a.revision                 AS activation_revision,
    a.release_identity         AS release_identity,
    b.identity                 AS bundle_identity,
    b.manifest_json            AS manifest,
    b.contract_json            AS contract
  FROM project p
  JOIN deployment_activation a  ON a.revision = p.current_revision
                               AND a.project_id = p.id
  JOIN deployment_release r     ON r.identity = a.release_identity
                               AND r.project_id = p.id
  JOIN deployment_bundle b      ON b.identity = r.bundle_identity
  WHERE p.id = $1
  LIMIT 1
`;

/**
 * Draft route only: the draft's latest saved release inside its project.
 *
 * Deliberately no `current_revision` check (the draft exception to Decisions
 * 0002/0008), so the draft ID is an ownership selector, not merely a switch
 * that skips the live pin: the draft must belong to the project and be open,
 * and the pinned identity must be exactly its saved release, which must also
 * belong to the project. Another draft's release, an arbitrary release of the
 * same project, or another project's release is "not found".
 */
const DRAFT_RELEASE_SQL = `
  SELECT
    p.id                       AS project_id,
    p.organization_id          AS organization_id,
    p.protocol_name            AS protocol_name,
    r.identity                 AS activation_revision,
    r.identity                 AS release_identity,
    b.identity                 AS bundle_identity,
    b.manifest_json            AS manifest,
    b.contract_json            AS contract
  FROM project p
  JOIN deployment_draft d       ON d.project_id = p.id
                               AND d.id = $3
                               AND d.archived_at IS NULL
  JOIN deployment_release r     ON r.identity = d.latest_release_identity
                               AND r.identity = $2
                               AND r.project_id = p.id
  JOIN deployment_bundle b      ON b.identity = r.bundle_identity
  WHERE p.id = $1
  LIMIT 1
`;

/**
 * The project's ClickHouse connection and its secret, which must belong to the
 * project's own organization and carry a persisted encryption context. Two
 * rows are read so an ambiguous connection is refused instead of picked. The
 * legacy environment that became the project (at most one: `project_id` is
 * unique there) is what a migrated secret's context may name instead of the
 * project; the execution handler checks the context against both.
 */
const CLICKHOUSE_SQL = `
  SELECT
    c.host                     AS host,
    c.database                 AS database,
    c.username                 AS username,
    c.max_query_seconds        AS max_query_seconds,
    s.id                       AS secret_id,
    s.encryption_context       AS encryption_context,
    l.environment_id           AS legacy_environment_id,
    s.updated_at               AS secret_updated_at,
    s.key_version              AS key_version,
    s.kms_context_version      AS kms_context_version,
    s.key_provider             AS key_provider,
    s.key_reference            AS key_reference,
    s.encrypted_data_key       AS encrypted_data_key,
    s.iv                       AS iv,
    s.ciphertext               AS ciphertext,
    s.auth_tag                 AS auth_tag
  FROM clickhouse_connection c
  JOIN encrypted_secret s ON s.id = c.credentials_secret_id
  LEFT JOIN legacy_environment_binding l ON l.project_id = c.project_id
  WHERE c.project_id = $1
    AND s.organization_id = $2
    AND s.purpose = 'clickhouse-credentials'
    AND s.encryption_context IS NOT NULL
    AND s.encryption_context <> ''
  LIMIT 2
`;

type ReleaseRow = {
  project_id: string;
  organization_id: string;
  protocol_name: string;
  activation_revision: string;
  release_identity: string;
  bundle_identity: string;
  manifest: unknown;
  contract: unknown;
};

type ConnectionRow = {
  encryption_context: string;
  legacy_environment_id: string | null;
  host: string;
  database: string;
  username: string;
  secret_id: string;
  secret_updated_at: Date | string;
  key_version: number | null;
  kms_context_version: number | null;
  key_provider: string;
  key_reference: string | null;
  encrypted_data_key: string | null;
  iv: string;
  ciphertext: string;
  auth_tag: string;
  /** Selected by `CLICKHOUSE_SQL` only; absent for the app's own connection queries. */
  max_query_seconds?: number | null;
};

export async function loadInvocationContext(
  sql: SqlClient,
  input: Pick<CloudSemanticExecutionRequest, "target" | "activationRevision" | "draftId">,
): Promise<InvocationContext> {
  const released = await (input.draftId === undefined
    ? sql.query<ReleaseRow>(ACTIVE_RELEASE_SQL, [input.target.projectId])
    : sql.query<ReleaseRow>(DRAFT_RELEASE_SQL, [
        input.target.projectId,
        input.activationRevision,
        input.draftId,
      ]));
  const row = released.rows[0];
  if (!row) {
    throw new TargetNotFoundError("No callable release for this project.");
  }

  // Decision 0002: the caller pinned a generation, and it is no longer the
  // active one. Refused rather than executed, and refused before the contract
  // is even parsed. (A draft row already matched the pin in SQL.)
  if (row.activation_revision !== input.activationRevision) {
    throw new ActivationNotCallableError("The pinned activation is no longer active.");
  }

  const deployment = prepareStoredDeployment(row);

  const connected = await sql.query<ConnectionRow>(CLICKHOUSE_SQL, [
    row.project_id,
    row.organization_id,
  ]);
  if (connected.rows.length !== 1) {
    throw new ClickHouseNotConfiguredError(
      "No unique verified ClickHouse connection for this project.",
    );
  }

  return Object.freeze({
    projectId: row.project_id,
    organizationId: row.organization_id,
    protocolName: row.protocol_name,
    releaseIdentity: row.release_identity,
    deployment,
    connection: prepareStoredConnection(connected.rows[0]!),
  });
}

function prepareStoredDeployment(
  row: Pick<ReleaseRow, "manifest" | "bundle_identity" | "contract">,
) {
  // Content addressing, checked on what is actually read. The manifest must
  // hash to the identity it is stored under, and the contract to the identity
  // the manifest declares for it.
  const manifest = prepareProtocolDeploymentBundleManifest(row.manifest);
  if (manifest.identity !== row.bundle_identity) {
    throw new ActivationNotCallableError("The stored bundle manifest does not match its identity.");
  }
  // Each version has its own identity domain, so a contract 2 keeps the
  // identity its manifest declared before contract 3 existed.
  const contract = prepareProtocolDeploymentContractAnyVersion(row.contract);
  if (contract.identity !== manifest.manifest.deployment.identity) {
    throw new ActivationNotCallableError("The stored contract does not match its manifest.");
  }

  return contract.contract;
}

function prepareStoredConnection(connection: ConnectionRow): InvocationContext["connection"] {
  return Object.freeze({
    host: connection.host,
    database: connection.database,
    username: connection.username,
    secretId: connection.secret_id,
    encryptionContext: connection.encryption_context,
    legacyEnvironmentId: connection.legacy_environment_id ?? null,
    secretUpdatedAt: new Date(connection.secret_updated_at).toISOString(),
    // The database's CHECK holds it to 30–300; anything else is the default.
    maxQuerySeconds: isMaxQuerySeconds(connection.max_query_seconds)
      ? connection.max_query_seconds
      : null,
    secret: Object.freeze({
      keyProvider: connection.key_provider,
      keyReference: connection.key_reference,
      encryptedDataKey: connection.encrypted_data_key,
      keyVersion: connection.key_version,
      kmsContextVersion: connection.kms_context_version ?? null,
      iv: connection.iv,
      ciphertext: connection.ciphertext,
      authTag: connection.auth_tag,
    }),
  });
}

/**
 * A stored connection for the app's own read-only queries (decision 0021): the
 * project's connection and sealed secret. No release is needed, because no
 * semantic contract is executed.
 */
export interface StoredConnectionContext {
  readonly projectId: string;
  readonly organizationId: string;
  readonly connection: InvocationContext["connection"];
}

/**
 * Keyed by the project ID alone; the organisation comes from the project row
 * and must own the secret, exactly as in `CLICKHOUSE_SQL`. Neither query
 * filters on `verified_at`: the column is NOT NULL, since a connection is
 * only saved once verified, and the access probe is how a saved connection
 * is re-verified.
 */
const STORED_CONNECTION_SQL = `
  SELECT
    p.organization_id          AS organization_id,
    c.host                     AS host,
    c.database                 AS database,
    c.username                 AS username,
    s.id                       AS secret_id,
    s.encryption_context       AS encryption_context,
    l.environment_id           AS legacy_environment_id,
    s.updated_at               AS secret_updated_at,
    s.key_version              AS key_version,
    s.kms_context_version      AS kms_context_version,
    s.key_provider             AS key_provider,
    s.key_reference            AS key_reference,
    s.encrypted_data_key       AS encrypted_data_key,
    s.iv                       AS iv,
    s.ciphertext               AS ciphertext,
    s.auth_tag                 AS auth_tag
  FROM project p
  JOIN clickhouse_connection c ON c.project_id = p.id
  JOIN encrypted_secret s ON s.id = c.credentials_secret_id
                         AND s.organization_id = p.organization_id
  LEFT JOIN legacy_environment_binding l ON l.project_id = p.id
  WHERE p.id = $1
    AND s.purpose = 'clickhouse-credentials'
    AND s.encryption_context IS NOT NULL
    AND s.encryption_context <> ''
  LIMIT 2
`;

const PROJECT_EXISTS_SQL = `SELECT 1 AS found FROM project WHERE id = $1 LIMIT 1`;

export async function loadStoredConnectionContext(
  sql: SqlClient,
  target: { readonly projectId: string },
): Promise<StoredConnectionContext> {
  const connected = await sql.query<ConnectionRow & { organization_id: string }>(
    STORED_CONNECTION_SQL,
    [target.projectId],
  );
  if (connected.rows.length !== 1) {
    const project = await sql.query<{ found: number }>(PROJECT_EXISTS_SQL, [target.projectId]);
    if (project.rows.length === 0) throw new TargetNotFoundError("No project for this target.");
    throw new ClickHouseNotConfiguredError("No unique ClickHouse connection for this project.");
  }
  const connection = connected.rows[0]!;
  return Object.freeze({
    projectId: target.projectId,
    organizationId: connection.organization_id,
    connection: prepareStoredConnection(connection),
  });
}
