import {
  CLICKHOUSE_SECRET_PURPOSE as SECRET_PURPOSE,
  clickHouseSecretEncryptionContext,
  clickHouseSecretId,
  newClickHouseSecretEncryptionContext,
} from "@hypequery-app/execution-contract";
import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import {
  clickHouseConnections,
  encryptedSecrets,
  type ClickHouseConnectionOrigin,
  type UnboundedChecksConsent,
  legacyEnvironmentBindings,
  projects,
} from "@/db/schema";
import {
  allowedDatabases,
  clickHouseConnectionSchema,
  type ClickHouseConnectionInput,
} from "@hypequery/onboard-engine/connection-input";
import type { StoredClickHouseConnection } from "./stored-connection";
import { atomically } from "@/lib/db/atomically";
import { localSecretCipherFromEnvironment, type SecretCipher } from "@/lib/secrets/cipher";
import { secretCipherForRuntime } from "@/lib/secrets/runtime-cipher";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";

import { protocolNameOfTarget } from "@/lib/projects/protocol-target";

export type ClickHouseConnectionSummary = {
  host: string;
  /** The default database: bare dataset sources read it. */
  database: string;
  /** Every database the app may discover and draft from; the default first. */
  databases: string[];
  username: string;
  verifiedAt: Date;
  /** Decision 0023: `upload` is the project's reader on the hosted upload store. */
  origin?: ClickHouseConnectionOrigin;
  /** How long one query may run, in seconds; null for the default (30). */
  maxQuerySeconds?: number | null;
};

export async function hasClickHouseConnection(projectId: string) {
  const rows = await db
    .select({ id: clickHouseConnections.id })
    .from(clickHouseConnections)
    .where(eq(clickHouseConnections.projectId, projectId))
    .limit(1);
  return rows.length > 0;
}

export async function listConnectedClickHouseProjectIds(organizationId: string) {
  const rows = await db
    .select({ projectId: clickHouseConnections.projectId })
    .from(clickHouseConnections)
    .innerJoin(projects, eq(clickHouseConnections.projectId, projects.id))
    .where(eq(projects.organizationId, organizationId));
  return rows.map((row) => row.projectId);
}

export async function getClickHouseConnection(
  organizationId: string,
  projectId: string,
): Promise<ClickHouseConnectionSummary | null> {
  const rows = await db
    .select({
      host: clickHouseConnections.host,
      database: clickHouseConnections.database,
      databases: clickHouseConnections.databases,
      username: clickHouseConnections.username,
      verifiedAt: clickHouseConnections.verifiedAt,
      origin: clickHouseConnections.origin,
      maxQuerySeconds: clickHouseConnections.maxQuerySeconds,
    })
    .from(clickHouseConnections)
    .innerJoin(encryptedSecrets, eq(clickHouseConnections.credentialsSecretId, encryptedSecrets.id))
    .where(
      and(
        eq(clickHouseConnections.projectId, projectId),
        eq(encryptedSecrets.organizationId, organizationId),
        eq(encryptedSecrets.purpose, SECRET_PURPOSE),
      ),
    )
    .limit(1);
  const connection = rows[0];
  if (!connection) return null;

  return {
    host: connection.host,
    database: connection.database,
    databases: allowedDatabases(connection),
    username: connection.username,
    verifiedAt: connection.verifiedAt,
    origin: connection.origin,
    maxQuerySeconds: connection.maxQuerySeconds ?? null,
  };
}

/**
 * Joins a connection (with its project) to its credential, only while that
 * is a ClickHouse secret of the project's own organisation: a secret
 * re-pointed across organisations or purposes matches nothing.
 */
const OWN_ORGANIZATION_CREDENTIAL = and(
  eq(clickHouseConnections.credentialsSecretId, encryptedSecrets.id),
  eq(encryptedSecrets.organizationId, projects.organizationId),
  eq(encryptedSecrets.purpose, SECRET_PURPOSE),
);

/**
 * The saved connection for a target, without its password (decision 0021).
 * Queries through it are sent to the executor, which alone can decrypt the
 * credential. Null when nothing is saved.
 */
export async function getStoredClickHouseConnection(
  target: ProtocolDeploymentReleaseTarget,
): Promise<StoredClickHouseConnection | null> {
  const protocolName = protocolNameOfTarget(target);
  if (!protocolName) return null;
  const rows = await db
    .select({
      projectId: projects.id,
      host: clickHouseConnections.host,
      database: clickHouseConnections.database,
      databases: clickHouseConnections.databases,
      username: clickHouseConnections.username,
      credentialsSecretId: clickHouseConnections.credentialsSecretId,
      unboundedChecksConsent: clickHouseConnections.unboundedChecksConsent,
      origin: clickHouseConnections.origin,
    })
    .from(clickHouseConnections)
    .innerJoin(projects, eq(clickHouseConnections.projectId, projects.id))
    .innerJoin(encryptedSecrets, OWN_ORGANIZATION_CREDENTIAL)
    .where(eq(projects.protocolName, protocolName))
    .limit(1);
  const connection = rows[0];
  if (!connection) return null;
  return Object.freeze({
    host: connection.host,
    database: connection.database,
    databases: allowedDatabases(connection),
    username: connection.username,
    // The app project ID, from authoritative state: what the executor resolves.
    stored: Object.freeze({ projectId: connection.projectId }),
    ...(consentHolds(connection.unboundedChecksConsent, connection)
      ? { unboundedChecksConsent: true as const }
      : {}),
    ...(connection.origin === "upload" ? { hostedUpload: true as const } : {}),
  });
}

/**
 * Whether this process is a developer's machine or a test run. An allowlist,
 * so an unset or unexpected `NODE_ENV` refuses: a deployment (Vercel preview
 * and production, or anything holding a KMS or sealing key) is never local
 * development.
 */
function isLocalDevelopment(environment: Readonly<Record<string, string | undefined>>) {
  return (
    (environment.NODE_ENV === "development" || environment.NODE_ENV === "test") &&
    !environment.CLICKHOUSE_KMS_KEY_ID &&
    !environment.GCP_KMS_CREDENTIALS_KEY &&
    !environment.HYPEQUERY_SEALING_PUBLIC_KEY &&
    (environment.VERCEL_ENV === undefined || environment.VERCEL_ENV === "development")
  );
}

/**
 * Local development without an executor only: decrypts with the local
 * development key. Every deployment refuses; there the executor is the only
 * reader (decision 0021).
 */
export async function decryptStoredConnectionForDevelopment(
  stored: StoredClickHouseConnection["stored"],
  /** Tests inject one; otherwise the local development key from the environment. */
  cipher?: SecretCipher,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<ClickHouseConnectionInput | null> {
  if (!isLocalDevelopment(environment)) {
    throw new Error(
      "Saved ClickHouse credentials are read only by the execution service. Configure HYPEQUERY_EXECUTOR_URL.",
    );
  }
  const rows = await db
    .select({
      organizationId: projects.organizationId,
      projectId: projects.id,
      legacyEnvironmentId: legacyEnvironmentBindings.environmentId,
      host: clickHouseConnections.host,
      database: clickHouseConnections.database,
      databases: clickHouseConnections.databases,
      username: clickHouseConnections.username,
      encryptionContext: encryptedSecrets.encryptionContext,
      keyProvider: encryptedSecrets.keyProvider,
      keyReference: encryptedSecrets.keyReference,
      encryptedDataKey: encryptedSecrets.encryptedDataKey,
      keyVersion: encryptedSecrets.keyVersion,
      iv: encryptedSecrets.iv,
      ciphertext: encryptedSecrets.ciphertext,
      authTag: encryptedSecrets.authTag,
    })
    .from(clickHouseConnections)
    .innerJoin(projects, eq(clickHouseConnections.projectId, projects.id))
    .innerJoin(encryptedSecrets, OWN_ORGANIZATION_CREDENTIAL)
    // At most one row: the binding's project_id is unique.
    .leftJoin(legacyEnvironmentBindings, eq(legacyEnvironmentBindings.projectId, projects.id))
    .where(eq(projects.id, stored.projectId))
    .limit(1);
  const connection = rows[0];
  if (!connection) return null;

  const plaintext = await (cipher ?? localSecretCipherFromEnvironment(environment)).decrypt(
    {
      keyProvider: connection.keyProvider,
      keyReference: connection.keyReference,
      encryptedDataKey: connection.encryptedDataKey,
      keyVersion: connection.keyVersion,
      iv: connection.iv,
      ciphertext: connection.ciphertext,
      authTag: connection.authTag,
    },
    // Bound to the connection's owner, never to the secret's own ID: the
    // project's context, or the context of the legacy environment that became
    // this project (migration 0073). A secret re-pointed from another project
    // fails here, before the cipher is called.
    clickHouseSecretEncryptionContext(
      connection.organizationId,
      { projectId: connection.projectId, legacyBindingId: connection.legacyEnvironmentId },
      connection.encryptionContext,
    ),
  );

  let secret: unknown;
  try {
    secret = JSON.parse(plaintext);
  } catch {
    throw new Error("Stored ClickHouse credentials are invalid.");
  }
  const credentials = clickHouseConnectionSchema.safeParse({
    host: connection.host,
    database: connection.database,
    databases: allowedDatabases(connection),
    username: connection.username,
    password:
      typeof secret === "object" && secret !== null && !Array.isArray(secret)
        ? (secret as { password?: unknown }).password
        : undefined,
  });
  if (!credentials.success) {
    throw new Error("Stored ClickHouse credentials are invalid.");
  }

  return { ...credentials.data, databases: allowedDatabases(credentials.data) };
}

export async function saveClickHouseConnection(
  organizationId: string,
  projectId: string,
  input: ClickHouseConnectionInput,
  cipher?: SecretCipher,
): Promise<ClickHouseConnectionSummary> {
  const now = new Date();
  const databases = allowedDatabases(input);
  // Rotating keeps the connection's existing (opaque) secret ID, but the new
  // ciphertext is always bound to the project, so rotating a migrated secret
  // moves it off its legacy environment context.
  const existing = await db
    .select({
      credentialsSecretId: clickHouseConnections.credentialsSecretId,
      origin: clickHouseConnections.origin,
      maxQuerySeconds: clickHouseConnections.maxQuerySeconds,
    })
    .from(clickHouseConnections)
    .where(eq(clickHouseConnections.projectId, projectId))
    .limit(1);
  // Saved over an upload connection, the customer's password must never land
  // in the upload reader's secret: that would send it to the upload store.
  const reusable = existing[0]?.origin === "upload" ? undefined : existing[0];
  const credentialsSecretId = reusable?.credentialsSecretId ?? clickHouseSecretId(projectId);
  const context = newClickHouseSecretEncryptionContext(organizationId, projectId);
  const encrypted = await (cipher ?? secretCipherForRuntime()).encrypt(
    JSON.stringify({ password: input.password }),
    context,
  );

  // A rotation rewrites the ciphertext and its context, never which secret
  // this is or whose.
  const secretUpdates = {
    encryptionContext: context,
    keyProvider: encrypted.keyProvider,
    keyReference: encrypted.keyReference,
    encryptedDataKey: encrypted.encryptedDataKey,
    keyVersion: encrypted.keyVersion,
    kmsContextVersion: encrypted.kmsContextVersion ?? null,
    iv: encrypted.iv,
    ciphertext: encrypted.ciphertext,
    authTag: encrypted.authTag,
    updatedAt: now,
  };
  const secretValues = {
    id: credentialsSecretId,
    organizationId,
    purpose: SECRET_PURPOSE,
    ...secretUpdates,
  };
  const connectionUpdates = {
    host: input.host,
    database: input.database,
    databases,
    username: input.username,
    credentialsSecretId,
    // Saved over an upload connection (a confirmed switch), it becomes the customer's own.
    origin: "customer" as const,
    // New credentials are a new connection: its user's limits haven't been agreed to.
    unboundedChecksConsent: null,
    unboundedChecksAskedAt: null,
    verifiedAt: now,
    updatedAt: now,
  };
  const connectionValues = { projectId, ...connectionUpdates };

  // One transaction on node-postgres; one transactional batch on neon-http.
  await atomically((executor) => [
    executor.insert(encryptedSecrets).values(secretValues).onConflictDoUpdate({
      target: encryptedSecrets.id,
      set: secretUpdates,
    }),
    executor.insert(clickHouseConnections).values(connectionValues).onConflictDoUpdate({
      target: clickHouseConnections.projectId,
      set: connectionUpdates,
    }),
  ]);

  return {
    host: input.host,
    database: input.database,
    databases,
    username: input.username,
    verifiedAt: now,
    origin: "customer",
    // Not in the upsert's `set`, so new credentials keep the setting.
    maxQuerySeconds: existing[0]?.maxQuerySeconds ?? null,
  };
}

/**
 * Changes only which databases a saved connection reads (decision 0018),
 * keeping its host, user and stored credential. The caller has checked the
 * selection and that the connection still answers.
 */
export async function saveClickHouseDatabases(
  organizationId: string,
  projectId: string,
  selection: { readonly database: string; readonly databases: readonly string[] },
): Promise<ClickHouseConnectionSummary | null> {
  const now = new Date();
  await db
    .update(clickHouseConnections)
    .set({
      database: selection.database,
      databases: allowedDatabases(selection),
      verifiedAt: now,
      updatedAt: now,
    })
    .where(eq(clickHouseConnections.projectId, projectId));
  return getClickHouseConnection(organizationId, projectId);
}

/**
 * Decision 0023: the upload reader's own secret ID. It is never the project's
 * customer credential ID, so saving (or switching back to) the customer's own
 * ClickHouse can't overwrite the reader's password, and the reader's
 * connection can't name a secret holding the customer's password.
 */
export function uploadReaderSecretId(projectId: string): string {
  return clickHouseSecretId(`upload-reader-${projectId}`);
}

/** A sealed upload reader password, written with the upload rows that name it. */
export type SealedUploadReaderSecret = {
  readonly id: string;
  /** The row to insert. */
  readonly values: typeof encryptedSecrets.$inferInsert;
  /** What a conflict rewrites: the ciphertext and its context, never whose secret it is. */
  readonly updates: Omit<typeof encryptedSecrets.$inferInsert, "id" | "organizationId" | "purpose">;
};

/**
 * Decision 0023: seals a new upload reader's password through the same path
 * as a password a member types (`GenerateDataKey` only), under the reader's
 * own secret ID, which the upload connection will name. Only the executor
 * decrypts it. The encryption context still binds it to the project. Nothing
 * is written here: the caller writes it in the transaction that inserts the
 * upload rows carrying its hash (`insertUploadsWithinLimits`).
 */
export async function sealUploadReaderSecret(
  organizationId: string,
  projectId: string,
  password: string,
  cipher?: SecretCipher,
): Promise<SealedUploadReaderSecret> {
  const id = uploadReaderSecretId(projectId);
  const context = newClickHouseSecretEncryptionContext(organizationId, projectId);
  const encrypted = await (cipher ?? secretCipherForRuntime()).encrypt(
    JSON.stringify({ password }),
    context,
  );
  const updates = {
    encryptionContext: context,
    keyProvider: encrypted.keyProvider,
    keyReference: encrypted.keyReference,
    encryptedDataKey: encrypted.encryptedDataKey,
    keyVersion: encrypted.keyVersion,
    kmsContextVersion: encrypted.kmsContextVersion ?? null,
    iv: encrypted.iv,
    ciphertext: encrypted.ciphertext,
    authTag: encrypted.authTag,
    updatedAt: new Date(),
  };
  return { id, values: { id, organizationId, purpose: SECRET_PURPOSE, ...updates }, updates };
}

/**
 * Saves the project's upload reader as its connection once its first file
 * has loaded. Never replaces a connection that exists; true if it saved one.
 */
export async function saveUploadConnection(
  projectId: string,
  connection: {
    readonly host: string;
    readonly database: string;
    readonly username: string;
    readonly credentialsSecretId: string;
  },
): Promise<boolean> {
  const now = new Date();
  const rows = await db
    .insert(clickHouseConnections)
    .values({
      projectId,
      host: connection.host,
      database: connection.database,
      databases: [connection.database],
      username: connection.username,
      credentialsSecretId: connection.credentialsSecretId,
      origin: "upload",
      verifiedAt: now,
    })
    .onConflictDoNothing({ target: clickHouseConnections.projectId })
    .returning({ id: clickHouseConnections.id });
  return rows.length > 0;
}

/** Removes an upload connection after its data is dropped; never a customer's. */
/** A confirmed switch to uploads: the project's own connection goes; its first file makes the upload one. */
export async function deleteCustomerConnection(projectId: string) {
  await db
    .delete(clickHouseConnections)
    .where(
      and(
        eq(clickHouseConnections.projectId, projectId),
        eq(clickHouseConnections.origin, "customer"),
      ),
    );
}

export async function deleteUploadConnection(projectId: string) {
  await db
    .delete(clickHouseConnections)
    .where(
      and(
        eq(clickHouseConnections.projectId, projectId),
        eq(clickHouseConnections.origin, "upload"),
      ),
    );
}

/** Which connection a consent was given for: its host, user and credential. */
export function unboundedChecksIdentity(connection: {
  readonly host: string;
  readonly username: string;
  readonly credentialsSecretId: string;
}) {
  return `${connection.host}|${connection.username}|${connection.credentialsSecretId}`;
}

/** A consent counts only for the connection it was given for. */
export function consentHolds(
  consent: UnboundedChecksConsent | null | undefined,
  connection: {
    readonly host: string;
    readonly username: string;
    readonly credentialsSecretId: string;
  },
) {
  return Boolean(consent && consent.identity === unboundedChecksIdentity(connection));
}

/**
 * Item 22: an Owner or Admin lets checks run on this project's readonly = 1
 * user although its profile sets no limits. The check queries stay as narrow
 * as ever; only the hold is lifted. Null when the project has no connection
 * of the member's own (an upload project never needs it).
 */
export async function recordUnboundedChecksConsent(
  projectId: string,
  userId: string,
  at = new Date(),
): Promise<UnboundedChecksConsent | null> {
  const rows = await db
    .select({
      host: clickHouseConnections.host,
      username: clickHouseConnections.username,
      credentialsSecretId: clickHouseConnections.credentialsSecretId,
      origin: clickHouseConnections.origin,
    })
    .from(clickHouseConnections)
    .where(eq(clickHouseConnections.projectId, projectId))
    .limit(1);
  const connection = rows[0];
  if (!connection || connection.origin !== "customer") return null;
  const consent: UnboundedChecksConsent = {
    userId,
    at: at.toISOString(),
    identity: unboundedChecksIdentity(connection),
  };
  await db
    .update(clickHouseConnections)
    .set({ unboundedChecksConsent: consent, unboundedChecksAskedAt: at, updatedAt: at })
    .where(eq(clickHouseConnections.projectId, projectId));
  return consent;
}

/** The setup chat asked about it (answered either way): it never asks again. */
export async function markUnboundedChecksAsked(projectId: string, at = new Date()) {
  await db
    .update(clickHouseConnections)
    .set({ unboundedChecksAskedAt: at })
    .where(eq(clickHouseConnections.projectId, projectId));
}

/** Whether to ask in chat, and whether consent holds, for the project's connection. */
export async function readUnboundedChecksState(projectId: string) {
  const rows = await db
    .select({
      host: clickHouseConnections.host,
      username: clickHouseConnections.username,
      credentialsSecretId: clickHouseConnections.credentialsSecretId,
      origin: clickHouseConnections.origin,
      consent: clickHouseConnections.unboundedChecksConsent,
      askedAt: clickHouseConnections.unboundedChecksAskedAt,
    })
    .from(clickHouseConnections)
    .where(eq(clickHouseConnections.projectId, projectId))
    .limit(1);
  const connection = rows[0];
  if (!connection || connection.origin !== "customer") return null;
  return {
    allowed: consentHolds(connection.consent, connection),
    asked: connection.askedAt !== null,
  };
}

/**
 * Sets how long one query may run on the project's own ClickHouse, in
 * seconds (30 to 300; null for the default). Returns the value it replaced,
 * or undefined when the project has no ClickHouse connection of its own: an
 * upload connection reads the app's shared store, which keeps the default.
 */
export async function saveMaxQuerySeconds(
  projectId: string,
  seconds: number | null,
): Promise<{ readonly previous: number | null } | undefined> {
  const rows = await db
    .select({
      origin: clickHouseConnections.origin,
      maxQuerySeconds: clickHouseConnections.maxQuerySeconds,
    })
    .from(clickHouseConnections)
    .where(eq(clickHouseConnections.projectId, projectId))
    .limit(1);
  const existing = rows[0];
  if (!existing || existing.origin !== "customer") return undefined;
  await db
    .update(clickHouseConnections)
    .set({ maxQuerySeconds: seconds, updatedAt: new Date() })
    .where(
      and(
        eq(clickHouseConnections.projectId, projectId),
        eq(clickHouseConnections.origin, "customer"),
      ),
    );
  return { previous: existing.maxQuerySeconds ?? null };
}
