import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import {
  clickHouseConnections,
  embedOidcClients,
  encryptedSecrets,
  legacyEnvironmentBindings,
  projects,
} from "@/db/schema";
import {
  decryptStoredConnectionForDevelopment,
  getStoredClickHouseConnection,
  saveClickHouseConnection,
} from "@/lib/clickhouse/connection-store";
import { saveEmbedJwtIssuer } from "@/lib/embed-jwt/store";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import { SecretContextMismatchError } from "@/lib/secrets/bound-context";
import {
  createAesGcmSecretCipher,
  type EncryptedSecretPayload,
  type SecretCipher,
} from "@/lib/secrets/cipher";
import {
  decryptOidcClientSecret,
  decryptUpstreamRefreshToken,
  encryptUpstreamRefreshToken,
  readTenantSignIn,
  saveEmbedOidcClient,
} from "@/lib/tenant-mcp/oidc-client-store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

const cipher = createAesGcmSecretCipher({ "1": Buffer.alloc(32, 7).toString("base64") }, 1);

/**
 * The web tier's only decrypting reader (decision 0021): local development
 * without an executor. Resolved the way every caller resolves it, by target,
 * then decrypted by the project ID the stored connection carries.
 */
async function getClickHouseRuntimeCredentials(
  target: Parameters<typeof getStoredClickHouseConnection>[0],
  secretCipher: SecretCipher,
) {
  const connection = await getStoredClickHouseConnection(target);
  return connection ? decryptStoredConnectionForDevelopment(connection.stored, secretCipher) : null;
}
const input = {
  host: "https://clickhouse.example",
  database: "analytics",
  username: "reader",
  password: "fixture-password",
};
/** What the runtime reads back: the input plus its allowed databases (decision 0018). */
const stored = (saved: typeof input) => ({ ...saved, databases: [saved.database] });
let acme: SeededOrganisation;
async function cleanup() {
  await db.execute(
    sql`DELETE FROM clickhouse_connection c USING encrypted_secret s WHERE c.credentials_secret_id = s.id AND s.organization_id LIKE 'iso-org-%'`,
  );
  await purgeIsolationRows();
}
beforeEach(async () => {
  await cleanup();
  acme = await seedOrganisation("secret-binding");
});
afterAll(cleanup);

async function secret() {
  const connection = (
    await db
      .select()
      .from(clickHouseConnections)
      .where(eq(clickHouseConnections.projectId, acme.staging.id))
  )[0]!;
  return (
    await db
      .select()
      .from(encryptedSecrets)
      .where(eq(encryptedSecrets.id, connection.credentialsSecretId))
  )[0]!;
}
describe("persisted credential encryption binding", () => {
  it("persists the exact context for new credentials and reads them with real AES-GCM", async () => {
    await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
    expect((await secret()).encryptionContext).toBe(
      `clickhouse-credentials:${acme.organizationId}:${acme.staging.id}`,
    );
    expect(await getClickHouseRuntimeCredentials(acme.staging.target, cipher)).toEqual(
      stored(input),
    );
  });

  it("refuses a row without a persisted context before calling the cipher", async () => {
    // Migration 0037 backfilled every legacy row, so a missing context is tampering.
    await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
    const saved = await secret();
    await db
      .update(encryptedSecrets)
      .set({ encryptionContext: null })
      .where(eq(encryptedSecrets.id, saved.id));
    const decrypt = vi.fn(cipher.decrypt);
    await expect(
      getClickHouseRuntimeCredentials(acme.staging.target, { ...cipher, decrypt }),
    ).rejects.toThrow("no encryption context");
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("requires a unique connection owner for each secret", async () => {
    await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
    const saved = await secret();
    // A sibling project can't share the staging project's secret.
    await expect(
      db.insert(clickHouseConnections).values({
        projectId: acme.production.id,
        host: input.host,
        database: input.database,
        username: input.username,
        credentialsSecretId: saved.id,
        verifiedAt: new Date(),
      }),
    ).rejects.toMatchObject({
      cause: { code: "23505", constraint: "clickhouse_connection_credentials_secret_id_uidx" },
    });
    expect(await getClickHouseRuntimeCredentials(acme.staging.target, cipher)).toEqual(
      stored(input),
    );
    expect(await getClickHouseRuntimeCredentials(acme.production.target, cipher)).toBeNull();
  });

  // A project's secret does not follow its connection row to another project.
  // (Migration 0073's split is covered by the legacy environment binding.)
  it("refuses a project's secret after its connection row moves to another project", async () => {
    await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
    const before = await secret();
    const projectId = randomUUID();
    const protocolName = `${acme.staging.protocolName}-split`;
    await db.insert(projects).values({
      id: projectId,
      organizationId: acme.organizationId,
      name: "Split",
      slug: "split",
      protocolName,
    });
    // What the project split does: the connection row follows its new project.
    await db
      .update(clickHouseConnections)
      .set({ projectId })
      .where(eq(clickHouseConnections.projectId, acme.staging.id));
    const decrypt = vi.fn(cipher.decrypt);
    await expect(
      getClickHouseRuntimeCredentials(projectProtocolTarget(protocolName), {
        ...cipher,
        decrypt,
      }),
    ).rejects.toThrow("owner binding");
    expect(decrypt).not.toHaveBeenCalled();
    expect(
      (await db.select().from(encryptedSecrets).where(eq(encryptedSecrets.id, before.id)))[0],
    ).toEqual(before);
    expect(await getClickHouseRuntimeCredentials(acme.staging.target, cipher)).toBeNull();
  });

  it("keeps credential bytes/context callable after the project is renamed", async () => {
    await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
    const before = await secret();
    const renamed = `${acme.staging.protocolName}-renamed`;
    await db
      .update(projects)
      .set({ protocolName: renamed })
      .where(eq(projects.id, acme.staging.id));
    expect(await getClickHouseRuntimeCredentials(projectProtocolTarget(renamed), cipher)).toEqual(
      stored(input),
    );
    expect(await secret()).toEqual(before);
  });

  it("rotates ciphertext and retains a matching persisted context", async () => {
    await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
    const before = await secret();
    const changed = { ...input, password: "rotated-fixture-password" };
    await saveClickHouseConnection(acme.organizationId, acme.staging.id, changed, cipher);
    const after = await secret();
    expect(after.id).toBe(before.id);
    expect(after.encryptionContext).toBe(before.encryptionContext);
    expect(after.ciphertext).not.toBe(before.ciphertext);
    expect(await getClickHouseRuntimeCredentials(acme.staging.target, cipher)).toEqual(
      stored(changed),
    );
  });

  it.each(["another-org", "another-project"])(
    "refuses persisted %s binding before calling the cipher",
    async (kind) => {
      await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
      const saved = await secret();
      const context =
        kind === "another-org"
          ? `clickhouse-credentials:foreign:${acme.staging.id}`
          : `clickhouse-credentials:${acme.organizationId}:foreign`;
      await db
        .update(encryptedSecrets)
        .set({ encryptionContext: context })
        .where(eq(encryptedSecrets.id, saved.id));
      const decrypt = vi.fn(cipher.decrypt);
      await expect(
        getClickHouseRuntimeCredentials(acme.staging.target, { ...cipher, decrypt }),
      ).rejects.toThrow("owner binding");
      expect(decrypt).not.toHaveBeenCalled();
    },
  );

  it("gives sibling projects' connections separate bindings and encrypted payloads", async () => {
    await saveClickHouseConnection(acme.organizationId, acme.production.id, input, cipher);
    await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
    const staging = await secret();
    const production = (
      await db
        .select()
        .from(encryptedSecrets)
        .where(eq(encryptedSecrets.id, `clickhouse-credentials:${acme.production.id}`))
    )[0]!;
    expect(staging.encryptionContext).toBe(
      `clickhouse-credentials:${acme.organizationId}:${acme.staging.id}`,
    );
    expect(production.encryptionContext).toBe(
      `clickhouse-credentials:${acme.organizationId}:${acme.production.id}`,
    );
    expect(staging.ciphertext).not.toBe(production.ciphertext);
    expect(await getClickHouseRuntimeCredentials(acme.staging.target, cipher)).toEqual(
      stored(input),
    );
    expect(await getClickHouseRuntimeCredentials(acme.production.target, cipher)).toEqual(
      stored(input),
    );
  });
});

/**
 * What migration 0073 leaves for a pre-track-X ClickHouse secret: its ID and
 * context name the old environment, and legacy_environment_binding maps that
 * environment to the project it became.
 */
async function migratedClickHouseSecret(projectId: string, password: string) {
  const environmentId = `legacy-environment-${randomUUID()}`;
  const id = `clickhouse-credentials:${environmentId}`;
  const context = `clickhouse-credentials:${acme.organizationId}:${environmentId}`;
  const encrypted = await cipher.encrypt(JSON.stringify({ password }), context);
  await db.insert(encryptedSecrets).values({
    id,
    organizationId: acme.organizationId,
    purpose: "clickhouse-credentials",
    encryptionContext: context,
    ...encrypted,
  });
  await db.insert(legacyEnvironmentBindings).values({ environmentId, projectId });
  return id;
}

/** Re-points a project's connection at another secret, as a tampered row would. */
async function pointConnectionAt(projectId: string, credentialsSecretId: string) {
  await db
    .update(clickHouseConnections)
    .set({ credentialsSecretId })
    .where(eq(clickHouseConnections.projectId, projectId));
}

describe("ClickHouse credentials are bound to their owning project", () => {
  it("decrypts a migrated secret for the project its environment became", async () => {
    await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
    await pointConnectionAt(
      acme.staging.id,
      await migratedClickHouseSecret(acme.staging.id, "legacy-password"),
    );
    expect(await getClickHouseRuntimeCredentials(acme.staging.target, cipher)).toEqual(
      stored({ ...input, password: "legacy-password" }),
    );
  });

  it("re-encrypts a migrated secret under the project's context when it is rotated", async () => {
    await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
    const legacyId = await migratedClickHouseSecret(acme.staging.id, "legacy-password");
    await pointConnectionAt(acme.staging.id, legacyId);
    await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
    const rotated = await secret();
    expect(rotated.id).toBe(legacyId);
    expect(rotated.encryptionContext).toBe(
      `clickhouse-credentials:${acme.organizationId}:${acme.staging.id}`,
    );
    expect(await getClickHouseRuntimeCredentials(acme.staging.target, cipher)).toEqual(
      stored(input),
    );
  });

  it.each(["new", "migrated"] as const)(
    "refuses a sibling project's %s secret re-pointed into this project's connection",
    async (kind) => {
      await saveClickHouseConnection(acme.organizationId, acme.staging.id, input, cipher);
      let siblingSecretId: string;
      if (kind === "new") {
        await saveClickHouseConnection(acme.organizationId, acme.production.id, input, cipher);
        siblingSecretId = `clickhouse-credentials:${acme.production.id}`;
        // Free the secret from its own connection (one connection per secret).
        await db
          .delete(clickHouseConnections)
          .where(eq(clickHouseConnections.projectId, acme.production.id));
      } else {
        siblingSecretId = await migratedClickHouseSecret(acme.production.id, "sibling-password");
      }
      // Same organisation and purpose, with a persisted context: only the owner differs.
      await pointConnectionAt(acme.staging.id, siblingSecretId);
      const decrypt = vi.fn(cipher.decrypt);
      await expect(
        getClickHouseRuntimeCredentials(acme.staging.target, { ...cipher, decrypt }),
      ).rejects.toThrow("owner binding");
      expect(decrypt).not.toHaveBeenCalled();
    },
  );
});

describe("inline secrets are bound to their owning project", () => {
  const OIDC_PREFIX = "embed-oidc-client-secret:";
  const REFRESH_PREFIX = "tenant-mcp-upstream-refresh:";
  const provider = {
    issuer: "https://login.acme.example/",
    authorizationEndpoint: "https://login.acme.example/authorize",
    tokenEndpoint: "https://login.acme.example/oauth/token",
    jwksUri: "https://login.acme.example/.well-known/jwks.json",
    idTokenAlgorithms: ["RS256"],
    tokenEndpointAuthMethod: "client_secret_basic" as const,
    offlineAccess: true,
  };

  /** Customer sign-in for a project, with its client secret under the project's context. */
  async function configureSignIn(projectId: string, clientSecret: string) {
    await saveEmbedJwtIssuer(
      projectId,
      {
        credentialId: null,
        roles: ["analyst"],
        scopes: [],
        issuer: provider.issuer,
        audience: "https://api.acme.example",
        jwksUri: provider.jwksUri,
        algorithms: ["RS256"],
        subjectClaim: "sub",
        tenantClaim: "org_id",
        permissionSetClaim: null,
        defaultPermissionSetId: null,
        constraintsClaim: null,
        maxTokenLifetimeSeconds: 3_600,
      },
      acme.ownerId,
    );
    await saveEmbedOidcClient(
      projectId,
      { issuer: provider.issuer, clientId: `client-${projectId}`, clientSecret },
      provider,
      acme.ownerId,
      cipher,
    );
  }

  async function storedClientSecret(projectId: string) {
    const [row] = await db
      .select({ clientSecret: embedOidcClients.clientSecret })
      .from(embedOidcClients)
      .where(eq(embedOidcClients.projectId, projectId));
    return row!.clientSecret;
  }

  async function setClientSecret(projectId: string, clientSecret: EncryptedSecretPayload) {
    await db
      .update(embedOidcClients)
      .set({ clientSecret })
      .where(eq(embedOidcClients.projectId, projectId));
  }

  /** A payload as migration 0073 left it: encrypted under the old environment's context. */
  async function legacyPayload(prefix: string, environmentId: string, plaintext: string) {
    const encryptionContext = `${prefix}${environmentId}`;
    return { ...(await cipher.encrypt(plaintext, encryptionContext)), encryptionContext };
  }

  async function bindLegacyEnvironment(projectId: string) {
    const environmentId = `legacy-environment-${randomUUID()}`;
    await db.insert(legacyEnvironmentBindings).values({ environmentId, projectId });
    return environmentId;
  }

  const signInOf = async (project: { target: SeededOrganisation["staging"]["target"] }) =>
    (await readTenantSignIn(project.target))!;

  beforeEach(async () => {
    await configureSignIn(acme.staging.id, "staging-secret");
    await configureSignIn(acme.production.id, "production-secret");
  });

  it("refuses a new OIDC client secret copied into another project's row", async () => {
    expect(await decryptOidcClientSecret(await signInOf(acme.staging), cipher)).toBe(
      "staging-secret",
    );
    await setClientSecret(acme.production.id, await storedClientSecret(acme.staging.id));
    const decrypt = vi.fn(cipher.decrypt);

    await expect(
      decryptOidcClientSecret(await signInOf(acme.production), { ...cipher, decrypt }),
    ).rejects.toBeInstanceOf(SecretContextMismatchError);
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("decrypts a migrated OIDC client secret only for the project its environment became", async () => {
    const stagingEnvironment = await bindLegacyEnvironment(acme.staging.id);
    await bindLegacyEnvironment(acme.production.id);
    const migrated = await legacyPayload(OIDC_PREFIX, stagingEnvironment, "legacy-secret");
    await setClientSecret(acme.staging.id, migrated);

    const staging = await signInOf(acme.staging);
    expect(staging.legacyEnvironmentId).toBe(stagingEnvironment);
    expect(await decryptOidcClientSecret(staging, cipher)).toBe("legacy-secret");

    // Copied to a sibling project, which has its own legacy environment.
    await setClientSecret(acme.production.id, migrated);
    const decrypt = vi.fn(cipher.decrypt);
    await expect(
      decryptOidcClientSecret(await signInOf(acme.production), { ...cipher, decrypt }),
    ).rejects.toBeInstanceOf(SecretContextMismatchError);
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("binds provider refresh tokens to the sign-in's project", async () => {
    const staging = await signInOf(acme.staging);
    const production = await signInOf(acme.production);
    const fresh = await encryptUpstreamRefreshToken(cipher, staging.projectId, "refresh-token");
    expect(await decryptUpstreamRefreshToken(cipher, staging, fresh)).toBe("refresh-token");
    await expect(decryptUpstreamRefreshToken(cipher, production, fresh)).rejects.toBeInstanceOf(
      SecretContextMismatchError,
    );

    const stagingEnvironment = await bindLegacyEnvironment(acme.staging.id);
    const migrated = await legacyPayload(REFRESH_PREFIX, stagingEnvironment, "legacy-refresh");
    expect(await decryptUpstreamRefreshToken(cipher, await signInOf(acme.staging), migrated)).toBe(
      "legacy-refresh",
    );
    await expect(
      decryptUpstreamRefreshToken(cipher, await signInOf(acme.production), migrated),
    ).rejects.toBeInstanceOf(SecretContextMismatchError);
  });
});
