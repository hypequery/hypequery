import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  selectRows: vi.fn(),
  inserts: [] as { values: Record<string, unknown>; set: Record<string, unknown> }[],
  batch: vi.fn(async () => []),
}));

vi.mock("@/db", () => {
  const chain = () => {
    const query = {
      from: () => query,
      innerJoin: () => query,
      leftJoin: () => query,
      where: () => query,
      limit: () => mocks.selectRows(),
    };
    return query;
  };
  return {
    databaseDriver: "neon-http",
    db: {
      select: chain,
      insert: () => ({
        values: (values: Record<string, unknown>) => ({
          onConflictDoUpdate: ({ set }: { set: Record<string, unknown> }) => {
            mocks.inserts.push({ values, set });
            return values;
          },
        }),
      }),
      batch: mocks.batch,
    },
  };
});

import type { SecretCipher } from "@/lib/secrets/cipher";
import {
  decryptStoredConnectionForDevelopment,
  getStoredClickHouseConnection,
  saveClickHouseConnection,
  sealUploadReaderSecret,
  unboundedChecksIdentity,
  uploadReaderSecretId,
} from "./connection-store";

const encrypted = {
  keyProvider: "local",
  keyReference: "key",
  encryptedDataKey: null,
  keyVersion: 1,
  iv: "iv",
  ciphertext: "ciphertext",
  authTag: "tag",
};

function cipher(): SecretCipher & {
  encrypt: ReturnType<typeof vi.fn>;
  decrypt: ReturnType<typeof vi.fn>;
} {
  return {
    encrypt: vi.fn().mockResolvedValue(encrypted),
    decrypt: vi.fn().mockResolvedValue(JSON.stringify({ password: "secret" })),
  } as never;
}

const input = {
  host: "https://example.clickhouse.cloud:8443",
  database: "analytics",
  username: "reader",
  password: "secret",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inserts.length = 0;
});

describe("saveClickHouseConnection", () => {
  it("binds a project's first connection to the project", async () => {
    mocks.selectRows.mockResolvedValue([]);
    const secrets = cipher();

    await saveClickHouseConnection("org", "project-1", input, secrets);

    expect(secrets.encrypt).toHaveBeenCalledWith(
      JSON.stringify({ password: "secret" }),
      "clickhouse-credentials:org:project-1",
    );
    const [secret, connection] = mocks.inserts.map((insert) => insert.values);
    expect(secret).toMatchObject({
      id: "clickhouse-credentials:project-1",
      encryptionContext: "clickhouse-credentials:org:project-1",
    });
    expect(connection).toMatchObject({
      projectId: "project-1",
      credentialsSecretId: "clickhouse-credentials:project-1",
    });
    expect(mocks.batch).toHaveBeenCalledTimes(1);
    // A conflict rewrites the ciphertext and connection, never whose secret it is.
    const [secretSet, connectionSet] = mocks.inserts.map((insert) => insert.set);
    expect(Object.keys(secretSet!).sort()).toEqual(
      Object.keys(secret!)
        .filter((key) => !["id", "organizationId", "purpose"].includes(key))
        .sort(),
    );
    expect(secretSet).toMatchObject({ ciphertext: "ciphertext", updatedAt: secret!.updatedAt });
    expect(Object.keys(connectionSet!).sort()).toEqual(
      Object.keys(connection!)
        .filter((key) => key !== "projectId")
        .sort(),
    );
  });

  it("keeps an existing connection's secret ID but binds the rotated ciphertext to the project", async () => {
    // Written before the project split for the environment that became this project.
    mocks.selectRows.mockResolvedValue([
      { credentialsSecretId: "clickhouse-credentials:old-environment" },
    ]);
    const secrets = cipher();

    await saveClickHouseConnection("org", "project-1", input, secrets);

    expect(secrets.encrypt).toHaveBeenCalledWith(
      expect.any(String),
      "clickhouse-credentials:org:project-1",
    );
    const [secret, connection] = mocks.inserts.map((insert) => insert.values);
    expect(secret).toMatchObject({
      id: "clickhouse-credentials:old-environment",
      encryptionContext: "clickhouse-credentials:org:project-1",
    });
    expect(connection).toMatchObject({
      credentialsSecretId: "clickhouse-credentials:old-environment",
    });
  });
});

describe("the upload reader's secret (decision 0023)", () => {
  it("is sealed under its own ID, never the project's customer credential", async () => {
    const sealed = await sealUploadReaderSecret("org", "project-1", "reader-password", cipher());
    const { id } = sealed;

    expect(id).toBe(uploadReaderSecretId("project-1"));
    expect(id).not.toBe("clickhouse-credentials:project-1");
    expect(sealed.values).toMatchObject({
      id,
      purpose: "clickhouse-credentials",
      encryptionContext: "clickhouse-credentials:org:project-1",
    });
  });

  it("is not overwritten when the customer's own connection replaces an upload one", async () => {
    mocks.selectRows.mockResolvedValue([
      { credentialsSecretId: uploadReaderSecretId("project-1"), origin: "upload" },
    ]);

    await saveClickHouseConnection("org", "project-1", input, cipher());

    const [secret, connection] = mocks.inserts.map((insert) => insert.values);
    expect(secret).toMatchObject({ id: "clickhouse-credentials:project-1" });
    expect(connection).toMatchObject({
      credentialsSecretId: "clickhouse-credentials:project-1",
      origin: "customer",
    });
  });
});

describe("getStoredClickHouseConnection", () => {
  it("returns the saved connection without a password, addressed by its project ID", async () => {
    mocks.selectRows.mockResolvedValue([
      {
        projectId: "project-1",
        host: input.host,
        database: input.database,
        databases: ["raw"],
        username: input.username,
      },
    ]);

    const connection = await getStoredClickHouseConnection({
      project: "acme:analytics",
      environment: "production",
    });

    expect(connection).toEqual({
      host: input.host,
      database: "analytics",
      databases: ["analytics", "raw"],
      username: "reader",
      stored: { projectId: "project-1" },
    });
    expect(JSON.stringify(connection)).not.toMatch(/password|ciphertext/);
  });

  it("marks only an upload-origin connection as the hosted upload reader", async () => {
    const row = {
      projectId: "project-1",
      host: input.host,
      database: "up_a6bf706ecb1e4711b9ed1b66d41325a7",
      databases: null,
      username: "up_a6bf706ecb1e4711b9ed1b66d41325a7",
    };
    const target = { project: "acme:analytics", environment: "production" } as const;
    mocks.selectRows.mockResolvedValueOnce([{ ...row, origin: "upload" }]);
    expect(await getStoredClickHouseConnection(target)).toMatchObject({ hostedUpload: true });
    mocks.selectRows.mockResolvedValueOnce([{ ...row, origin: "customer" }]);
    expect(await getStoredClickHouseConnection(target)).not.toHaveProperty("hostedUpload");
  });

  it("addresses nothing for a target that is not an app project target", async () => {
    await expect(
      getStoredClickHouseConnection({ project: "acme:analytics", environment: "staging" }),
    ).resolves.toBeNull();
    expect(mocks.selectRows).not.toHaveBeenCalled();
  });
});

describe("decryptStoredConnectionForDevelopment", () => {
  const stored = {
    organizationId: "org",
    projectId: "project-1",
    legacyEnvironmentId: "old-environment",
    encryptionContext: "clickhouse-credentials:org:old-environment",
    host: input.host,
    database: input.database,
    databases: [],
    username: input.username,
    ...encrypted,
  };
  const project = { projectId: "project-1" };
  const development = { NODE_ENV: "development" };

  it("decrypts a migrated secret under the legacy environment bound to its project", async () => {
    mocks.selectRows.mockResolvedValue([stored]);
    const secrets = cipher();

    const credentials = await decryptStoredConnectionForDevelopment(project, secrets, development);

    expect(credentials).toMatchObject({ host: input.host, password: "secret" });
    expect(secrets.decrypt).toHaveBeenCalledWith(
      expect.objectContaining({ ciphertext: "ciphertext" }),
      "clickhouse-credentials:org:old-environment",
    );
  });

  it("decrypts a new secret under its project's context", async () => {
    mocks.selectRows.mockResolvedValue([
      {
        ...stored,
        legacyEnvironmentId: null,
        encryptionContext: "clickhouse-credentials:org:project-1",
      },
    ]);
    const secrets = cipher();

    await decryptStoredConnectionForDevelopment(project, secrets, development);
    expect(secrets.decrypt).toHaveBeenCalledWith(
      expect.anything(),
      "clickhouse-credentials:org:project-1",
    );
  });

  it.each([
    // Another project's secret, re-pointed to this connection.
    ["another project", { encryptionContext: "clickhouse-credentials:org:project-2" }],
    // A migrated secret whose environment became another project.
    ["another project's legacy environment", { legacyEnvironmentId: null }],
    ["another organisation", { encryptionContext: "clickhouse-credentials:other:project-1" }],
    ["no stored context", { encryptionContext: null }],
  ])("refuses %s before calling the cipher", async (_, change) => {
    mocks.selectRows.mockResolvedValue([{ ...stored, ...change }]);
    const secrets = cipher();

    await expect(
      decryptStoredConnectionForDevelopment(project, secrets, development),
    ).rejects.toThrow();
    expect(secrets.decrypt).not.toHaveBeenCalled();
  });

  // The web tier never decrypts a saved credential outside local development,
  // whatever cipher or keys it has been handed (decision 0021).
  it.each([
    ["production", { NODE_ENV: "production" }],
    [
      "production holding local keys",
      {
        NODE_ENV: "production",
        CLICKHOUSE_CREDENTIAL_KEYS: JSON.stringify({ "1": Buffer.alloc(32, 7).toString("base64") }),
        CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION: "1",
      },
    ],
    ["a deployment holding a KMS key", { NODE_ENV: "development", CLICKHOUSE_KMS_KEY_ID: "key" }],
    ["a preview deployment", { NODE_ENV: "development", VERCEL_ENV: "preview" }],
    ["an unset NODE_ENV", {}],
  ])("refuses in %s before reading the secret", async (_, environment) => {
    mocks.selectRows.mockResolvedValue([stored]);
    const secrets = cipher();

    await expect(
      decryptStoredConnectionForDevelopment(project, secrets, environment),
    ).rejects.toThrow("read only by the execution service");
    expect(mocks.selectRows).not.toHaveBeenCalled();
    expect(secrets.decrypt).not.toHaveBeenCalled();
  });
});

describe("consent to run checks without limits (item 22)", () => {
  const saved = {
    projectId: "project-1",
    host: input.host,
    database: input.database,
    databases: [],
    username: input.username,
    credentialsSecretId: "secret-1",
  };
  const consent = {
    userId: "owner",
    at: "2026-11-23T00:00:00.000Z",
    identity: unboundedChecksIdentity(saved),
  };
  const target = { project: "acme:analytics", environment: "production" } as const;

  it("reaches the checks on the connection it was given for", async () => {
    mocks.selectRows.mockResolvedValue([{ ...saved, unboundedChecksConsent: consent }]);
    const connection = await getStoredClickHouseConnection(target);
    expect(connection?.unboundedChecksConsent).toBe(true);
  });

  it("lapses once the host, user or credential changes", async () => {
    mocks.selectRows.mockResolvedValue([
      { ...saved, username: "other", unboundedChecksConsent: consent },
    ]);
    expect((await getStoredClickHouseConnection(target))?.unboundedChecksConsent).toBeUndefined();
    mocks.selectRows.mockResolvedValue([{ ...saved, unboundedChecksConsent: null }]);
    expect((await getStoredClickHouseConnection(target))?.unboundedChecksConsent).toBeUndefined();
  });

  it("is cleared, with the chat's question, when new credentials are saved", async () => {
    mocks.selectRows.mockResolvedValue([{ credentialsSecretId: "secret-1" }]);
    await saveClickHouseConnection("org-1", "project-1", input, cipher());
    const connection = mocks.inserts.find((insert) => "username" in insert.set)!;
    expect(connection.set).toMatchObject({
      unboundedChecksConsent: null,
      unboundedChecksAskedAt: null,
    });
  });
});
