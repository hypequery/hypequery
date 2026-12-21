import { createHash, randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { validateCloudSemanticExecutionRequest } from "@hypequery-app/execution-contract";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContract,
} from "@hypequery/protocol";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAesGcmSecretCipher } from "../../web/src/lib/secrets/cipher.js";
import { createSemanticExecutionHandler, type SemanticExecutionHandler } from "./execution.js";
import { ConnectionQueryRefusal, createConnectionQueryHandler } from "./connection-queries.js";
import {
  EXECUTOR_TABLES,
  loadInvocationContext,
  probeStateReadiness,
  TargetNotFoundError,
  ActivationNotCallableError,
  ClickHouseNotConfiguredError,
} from "./state.js";
import { localSecretDecryptorFromEnvironment } from "./secrets.js";

/**
 * The executor boundary from decision 0008, against real Postgres.
 *
 * Two organisations are seeded through the same tables the app writes. Each
 * gets its own fake ClickHouse, which records the SQL and the credentials it
 * receives. Everything between them is the production path: the executor's
 * own SQL, AES-GCM secrets bound to organisation and owner, the real
 * query builder, catalog and connection caches, and the data plane's policy
 * recheck. Nothing is mocked except the ClickHouse server.
 *
 * Runs only through `pnpm test:isolation`, against a migrated database named
 * by `ISOLATION_DATABASE_URL`.
 */

const databaseUrl = process.env.ISOLATION_DATABASE_URL?.trim();
if (!databaseUrl) {
  throw new Error("ISOLATION_DATABASE_URL must name a migrated app database.");
}

const KEY = Buffer.alloc(32, 11).toString("base64");
const cipher = createAesGcmSecretCipher({ "1": KEY }, 1);
const decryptor = localSecretDecryptorFromEnvironment({
  CLICKHOUSE_CREDENTIAL_KEYS: JSON.stringify({ "1": KEY }),
});
const signal = new AbortController().signal;

interface ReceivedQuery {
  readonly user: string;
  readonly password: string;
  readonly database: string | null;
  readonly sql: string;
}

interface FakeClickHouse {
  readonly url: string;
  readonly received: ReceivedQuery[];
  close(): Promise<void>;
}

/**
 * Says whether `user` may read every table the statement names, standing in
 * for ClickHouse grants. Absent: every user may read everything.
 */
type FakeGrants = (user: string, sql: string) => boolean;

/** Records every statement and answers with one row tagged by `label`. */
async function fakeClickHouse(label: string, grants?: FakeGrants): Promise<FakeClickHouse> {
  const received: ReceivedQuery[] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const basic = Buffer.from(
        (request.headers.authorization ?? "").replace(/^Basic /, ""),
        "base64",
      ).toString("utf8");
      const separator = basic.indexOf(":");
      const user = basic.slice(0, separator);
      received.push({
        user,
        password: basic.slice(separator + 1),
        database: new URL(request.url ?? "/", "http://clickhouse").searchParams.get("database"),
        sql: body,
      });
      if (grants && !grants(user, body)) {
        // What ClickHouse answers a user without SELECT on a database.
        response.statusCode = 500;
        response.setHeader("x-clickhouse-exception-code", "497");
        response.setHeader("content-type", "text/plain");
        response.end(`Code: 497. DB::Exception: ${user}: Not enough privileges. (ACCESS_DENIED)\n`);
        return;
      }
      response.setHeader("content-type", "application/x-ndjson");
      response.end(`${JSON.stringify({ status: label, revenue: 1 })}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function contract(table: string) {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: table,
        tenant: { kind: "required", field: "tenant_id" },
        dimensions: [
          {
            name: "status",
            type: "string",
            source: { kind: "column", column: "status" },
            filterable: true,
            groupable: true,
          },
          {
            name: "tenant_id",
            type: "string",
            source: { kind: "column", column: "tenant_id" },
            filterable: false,
            groupable: false,
          },
        ],
        measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
        filters: [],
        relationships: [],
        endpoint: {
          access: { kind: "authenticated", roles: ["analyst"], scopes: [] },
          tenant: { kind: "required", mode: "auto-inject", column: "tenant_id" },
          path: "/api/analytics/datasets/orders/query",
        },
      },
    ],
  };
}

function storedBundle(table: string) {
  const prepared = prepareProtocolDeploymentContract(contract(table));
  const manifest = prepareProtocolDeploymentBundleManifest({
    kind: "hypequery-deployment-bundle",
    version: 1,
    deployment: {
      path: "deployment.json",
      sha256: createHash("sha256").update(prepared.bytes).digest("hex"),
      byteLength: prepared.bytes.byteLength,
      identity: prepared.identity,
    },
    artifacts: [],
  });
  return { identity: manifest.identity, manifest: manifest.manifest, contract: prepared.contract };
}

const hex = () => createHash("sha256").update(randomUUID()).digest("hex");

interface Organisation {
  readonly organizationId: string;
  readonly projectId: string;
  readonly protocolName: string;
  readonly connectionId: string;
  readonly secretId: string;
  readonly revision: string;
  readonly releaseIdentity: string;
  readonly userId: string;
  readonly table: string;
  readonly username: string;
  readonly password: string;
  readonly clickhouse: FakeClickHouse;
}

/** Writes an encrypted ClickHouse secret the way the app does, bound to `bindingId`. */
async function insertSecret(
  sql: pg.Pool,
  input: { organizationId: string; bindingId: string; password: string },
) {
  const secretId = `clickhouse-credentials:${input.bindingId}`;
  const context = `clickhouse-credentials:${input.organizationId}:${input.bindingId}`;
  const encrypted = await cipher.encrypt(JSON.stringify({ password: input.password }), context);
  await sql.query(
    `INSERT INTO encrypted_secret
       (id, organization_id, purpose, encryption_context, key_provider, key_version, iv,
        ciphertext, auth_tag)
     VALUES ($1, $2, 'clickhouse-credentials', $3, $4, $5, $6, $7, $8)`,
    [
      secretId,
      input.organizationId,
      context,
      encrypted.keyProvider,
      encrypted.keyVersion,
      encrypted.iv,
      encrypted.ciphertext,
      encrypted.authTag,
    ],
  );
  return secretId;
}

async function seedOrganisation(sql: pg.Pool, name: string): Promise<Organisation> {
  const run = randomUUID().slice(0, 8);
  const organizationId = `iso-org-${name}-${run}`;
  const userId = `iso-user-${name}-${run}`;
  const projectId = randomUUID();
  const connectionId = randomUUID();
  const protocolName = `iso-${name}-${run}:analytics`;
  const table = `${name}_analytics.orders`;
  const bundle = storedBundle(table);
  const releaseIdentity = hex();
  const revision = hex();
  const username = `reader-${name}`;
  const password = `password-${name}-${run}`;
  const clickhouse = await fakeClickHouse(name);

  await sql.query(
    `INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
     VALUES ($1, $1, $2, true, now(), now())`,
    [userId, `${userId}@isolation.test`],
  );
  await sql.query(
    `INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $1, $1, now())`,
    [organizationId],
  );
  // Both organisations use the same local slug: only the project ID routes.
  await sql.query(
    `INSERT INTO project (id, organization_id, slug, protocol_name, name)
     VALUES ($1, $2, 'analytics', $3, 'Analytics')`,
    [projectId, organizationId, protocolName],
  );
  await sql.query(
    `INSERT INTO deployment_bundle (identity, manifest_json, contract_json)
     VALUES ($1, $2, $3) ON CONFLICT (identity) DO NOTHING`,
    [bundle.identity, JSON.stringify(bundle.manifest), JSON.stringify(bundle.contract)],
  );
  await sql.query(
    `INSERT INTO deployment_release
       (identity, bundle_identity, project_id, envelope_json, canonical_json, created_by_user_id)
     VALUES ($1, $2, $3, '{}', '{}', $4)`,
    [releaseIdentity, bundle.identity, projectId, userId],
  );
  await sql.query(
    `INSERT INTO deployment_activation (revision, project_id, release_identity, activated_at)
     VALUES ($1, $2, $3, now())`,
    [revision, projectId, releaseIdentity],
  );
  await sql.query(`UPDATE project SET current_revision = $1 WHERE id = $2`, [revision, projectId]);
  const secretId = await insertSecret(sql, { organizationId, bindingId: projectId, password });
  await sql.query(
    `INSERT INTO clickhouse_connection
       (id, project_id, host, database, username, credentials_secret_id, verified_at)
     VALUES ($1, $2, $3, $4, $5, $6, now())`,
    [connectionId, projectId, clickhouse.url, `${name}_analytics`, username, secretId],
  );

  return {
    organizationId,
    projectId,
    protocolName,
    connectionId,
    secretId,
    revision,
    releaseIdentity,
    userId,
    table,
    username,
    password,
    clickhouse,
  };
}

/**
 * Deletes every row this suite seeds, including rows left by an aborted run.
 * The connection goes first because it holds the secret without a cascade;
 * deleting the organisation then cascades through projects, drafts, releases,
 * activations and secrets. Users are held by releases, so last.
 */
async function purgeIsolationRows(sql: pg.Pool) {
  await sql.query(
    `DELETE FROM clickhouse_connection
     WHERE credentials_secret_id IN
       (SELECT id FROM encrypted_secret WHERE organization_id LIKE 'iso-org-%')`,
  );
  await sql.query(`DELETE FROM organization WHERE id LIKE 'iso-org-%'`);
  await sql.query(`DELETE FROM "user" WHERE id LIKE 'iso-user-%'`);
}

function invocation(
  organisation: Organisation,
  overrides: {
    tenantId?: string | undefined;
    roles?: readonly string[];
    projectId?: string;
    activationRevision?: string;
    draftId?: string;
  } = {},
) {
  const tenantId = "tenantId" in overrides ? overrides.tenantId : "tenant-1";
  return validateCloudSemanticExecutionRequest({
    kind: "hypequery-cloud-semantic-execution",
    version: 2,
    requestId: randomUUID(),
    target: { projectId: overrides.projectId ?? organisation.projectId },
    activationRevision: overrides.activationRevision ?? organisation.revision,
    principal: {
      subject: `credential-${organisation.organizationId}`,
      roles: overrides.roles ?? ["analyst"],
      scopes: [],
    },
    ...(tenantId === undefined ? {} : { tenantId }),
    ...(overrides.draftId === undefined ? {} : { draftId: overrides.draftId }),
    operation: {
      kind: "dataset",
      dataset: "orders",
      dimensions: ["status"],
      measures: ["revenue"],
    },
  });
}

describe("executor isolation between organisations (real Postgres)", () => {
  const sql = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  let acme: Organisation;
  let globex: Organisation;
  let handle: SemanticExecutionHandler;

  beforeAll(async () => {
    await purgeIsolationRows(sql);
  });

  beforeEach(async () => {
    acme = await seedOrganisation(sql, "acme");
    globex = await seedOrganisation(sql, "globex");
    // The fake ClickHouse servers listen on loopback. This suite is about
    // organisation isolation; the network guard has its own tests.
    // The fakes answer dataset SQL only; the readonly probe has its own tests.
    handle = createSemanticExecutionHandler({
      sql,
      decryptor,
      allowPrivateClickHouse: true,
      probeReadonlyLevel: async () => 0,
    });
  });

  afterEach(async () => {
    await handle.close();
    await acme.clickhouse.close();
    await globex.clickhouse.close();
    await purgeIsolationRows(sql);
  });

  afterAll(async () => {
    await sql.end();
  });

  it("serves two organisations concurrently without target, credential, cache, or pool crossover", async () => {
    const calls = Array.from({ length: 24 }, (_, index) =>
      index % 2 === 0
        ? handle(invocation(acme, { tenantId: `acme-tenant-${index}` }), signal).then((r) => ({
            organisation: acme,
            tenant: `acme-tenant-${index}`,
            response: r,
          }))
        : handle(invocation(globex, { tenantId: `globex-tenant-${index}` }), signal).then((r) => ({
            organisation: globex,
            tenant: `globex-tenant-${index}`,
            response: r,
          })),
    );
    const results = await Promise.all(calls);

    for (const { organisation, response } of results) {
      expect(response.ok).toBe(true);
      if (!response.ok) continue;
      const label = organisation === acme ? "acme" : "globex";
      // Each answer came from the organisation's own ClickHouse.
      expect(response.result.data).toEqual([expect.objectContaining({ status: label })]);
    }

    for (const [own, other] of [
      [acme, globex],
      [globex, acme],
    ] as const) {
      expect(own.clickhouse.received).toHaveLength(12);
      for (const query of own.clickhouse.received) {
        expect(query.user).toBe(own.username);
        expect(query.password).toBe(own.password);
        expect(query.database).toBe(own.table.split(".")[0]);
        expect(query.sql).toContain(own.table);
        expect(query.sql).not.toContain(other.table);
        expect(query.sql).not.toContain(other.password);
      }
    }

    // Every tenant predicate reached its own organisation's database, and
    // only that one.
    for (const { organisation, tenant } of results) {
      const other = organisation === acme ? globex : acme;
      expect(organisation.clickhouse.received.some((q) => q.sql.includes(`'${tenant}'`))).toBe(
        true,
      );
      expect(other.clickhouse.received.some((q) => q.sql.includes(`'${tenant}'`))).toBe(false);
    }
  });

  /**
   * What migration 0073 leaves for a pre-track-X secret: its ID and stored
   * context name the old environment, and legacy_environment_binding maps
   * that environment to the project it became.
   */
  async function migratedSecret(organisation: Organisation, password: string) {
    const legacyBinding = `legacy-environment-${randomUUID()}`;
    const secretId = await insertSecret(sql, {
      organizationId: organisation.organizationId,
      bindingId: legacyBinding,
      password,
    });
    await sql.query(
      `INSERT INTO legacy_environment_binding (environment_id, project_id) VALUES ($1, $2)`,
      [legacyBinding, organisation.projectId],
    );
    return secretId;
  }

  async function pointConnectionAt(organisation: Organisation, secretId: string) {
    await sql.query(`UPDATE clickhouse_connection SET credentials_secret_id = $1 WHERE id = $2`, [
      secretId,
      organisation.connectionId,
    ]);
  }

  it("reads every table it queries in its readiness probe", async () => {
    await expect(probeStateReadiness(sql)).resolves.toBeUndefined();
    expect(EXECUTOR_TABLES).toContain("legacy_environment_binding");
  });

  it("decrypts a migrated secret for the project its environment became", async () => {
    const password = `legacy-${acme.password}`;
    await pointConnectionAt(acme, await migratedSecret(acme, password));

    const response = await handle(invocation(acme, { tenantId: "acme-tenant" }), signal);

    expect(response.ok).toBe(true);
    expect(acme.clickhouse.received[0]?.password).toBe(password);
  });

  /**
   * A second project in Acme's organisation, with its own connection: what a
   * same-organisation swap of `credentials_secret_id` would read from.
   */
  async function siblingProject(organisation: Organisation) {
    const projectId = randomUUID();
    const protocolName = `${organisation.protocolName}-sibling`;
    await sql.query(
      `INSERT INTO project (id, organization_id, slug, protocol_name, name)
       VALUES ($1, $2, 'sibling', $3, 'Sibling')`,
      [projectId, organisation.organizationId, protocolName],
    );
    return projectId;
  }

  it.each(["new", "migrated"] as const)(
    "refuses a sibling project's %s secret re-pointed into this project's connection",
    async (kind) => {
      const siblingId = await siblingProject(acme);
      const stolenPassword = `sibling-${acme.password}`;
      const sibling = { ...acme, projectId: siblingId };
      const siblingSecret =
        kind === "new"
          ? await insertSecret(sql, {
              organizationId: acme.organizationId,
              bindingId: siblingId,
              password: stolenPassword,
            })
          : await migratedSecret(sibling, stolenPassword);
      // Same organisation, purpose and a persisted context: only the owner differs.
      await pointConnectionAt(acme, siblingSecret);

      const response = await handle(invocation(acme, { tenantId: "acme-tenant" }), signal);

      expect(response).toMatchObject({
        ok: false,
        failure: { code: "HQ_EXEC_CONNECTION_UNAVAILABLE" },
      });
      expect(acme.clickhouse.received).toHaveLength(0);
    },
  );

  it("refuses another owner's persisted binding even after the original pool is warm", async () => {
    const first = await handle(invocation(acme, { tenantId: "acme-tenant" }), signal);
    expect(first.ok).toBe(true);
    await sql.query("UPDATE encrypted_secret SET encryption_context = $1 WHERE id = $2", [
      `clickhouse-credentials:${acme.organizationId}:${globex.projectId}`,
      acme.secretId,
    ]);
    const response = await handle(invocation(acme, { tenantId: "acme-tenant" }), signal);
    expect(response).toMatchObject({
      ok: false,
      failure: { code: "HQ_EXEC_CONNECTION_UNAVAILABLE" },
    });
    expect(acme.clickhouse.received).toHaveLength(1);
    expect(globex.clickhouse.received).toHaveLength(0);
  });

  it("refuses one organisation's activation revision addressed to another organisation's project", async () => {
    const response = await handle(
      invocation(acme, { projectId: globex.projectId, activationRevision: acme.revision }),
      signal,
    );

    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.failure.category).toBe("stale-activation");
    expect(acme.clickhouse.received).toHaveLength(0);
    expect(globex.clickhouse.received).toHaveLength(0);
  });

  /** Stores a never-activated release in the organisation's project. */
  async function storeUnactivatedRelease(organisation: Organisation) {
    const identity = hex();
    const source = await sql.query<{ bundle_identity: string }>(
      `SELECT bundle_identity FROM deployment_release WHERE identity = $1`,
      [organisation.releaseIdentity],
    );
    await sql.query(
      `INSERT INTO deployment_release
         (identity, bundle_identity, project_id, envelope_json, canonical_json, created_by_user_id)
       VALUES ($1, $2, $3, '{}', '{}', $4)`,
      [identity, source.rows[0]?.bundle_identity, organisation.projectId, organisation.userId],
    );
    return identity;
  }

  /** A draft in the organisation's project whose saved release is `identity`. */
  async function saveDraft(organisation: Organisation, identity: string) {
    const draftId = randomUUID();
    await sql.query(
      `INSERT INTO deployment_draft
         (id, project_id, name, source, latest_release_identity, created_by_user_id)
       VALUES ($1, $2, $3, 'code', $4, $5)`,
      [draftId, organisation.projectId, `Review ${draftId}`, identity, organisation.userId],
    );
    return draftId;
  }

  // A draft serves its own saved release, never activated, inside its project.
  it("serves a draft's saved release only through that draft", async () => {
    const identity = await storeUnactivatedRelease(acme);
    const draftId = await saveDraft(acme, identity);

    const draft = await handle(invocation(acme, { activationRevision: identity, draftId }), signal);
    const live = await handle(invocation(acme, { activationRevision: identity }), signal);
    const otherDraft = await handle(
      invocation(acme, { activationRevision: identity, draftId: randomUUID() }),
      signal,
    );

    expect(draft.ok).toBe(true);
    expect(live).toMatchObject({ ok: false, failure: { category: "stale-activation" } });
    expect(otherDraft).toMatchObject({ ok: false, failure: { category: "not-found" } });
  });

  it("never serves another organisation's draft or release through this project", async () => {
    const foreignIdentity = await storeUnactivatedRelease(globex);
    const foreignDraft = await saveDraft(globex, foreignIdentity);
    // Corrupt state: acme's own draft names globex's release.
    const corruptDraft = await saveDraft(acme, foreignIdentity);

    for (const draftId of [foreignDraft, corruptDraft]) {
      const response = await handle(
        invocation(acme, { activationRevision: foreignIdentity, draftId }),
        signal,
      );
      expect(response).toMatchObject({ ok: false, failure: { category: "not-found" } });
    }
    expect(acme.clickhouse.received).toHaveLength(0);
    expect(globex.clickhouse.received).toHaveLength(0);
  });

  /**
   * Points `project` at a new activation row. Each argument chooses which
   * project the activation and its release claim to belong to, so a test can
   * break exactly one of the two bindings the executor joins on.
   */
  async function corruptActivation(input: {
    project: Organisation;
    activationProject: Organisation;
    release: Organisation;
  }) {
    const revision = hex();
    await sql.query(
      `INSERT INTO deployment_activation
         (revision, project_id, release_identity, previous_revision, activated_at)
       VALUES ($1, $2, $3, $4, now())`,
      [
        revision,
        input.activationProject.projectId,
        input.release.releaseIdentity,
        input.activationProject.revision,
      ],
    );
    await sql.query(`UPDATE project SET current_revision = $1 WHERE id = $2`, [
      revision,
      input.project.projectId,
    ]);
    return revision;
  }

  it("never serves an activation recorded against another project", async () => {
    // Globex's own release, but through an activation filed under acme.
    const revision = await corruptActivation({
      project: globex,
      activationProject: acme,
      release: globex,
    });

    const response = await handle(invocation(globex, { activationRevision: revision }), signal);

    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.failure.category).toBe("not-found");
    expect(acme.clickhouse.received).toHaveLength(0);
    expect(globex.clickhouse.received).toHaveLength(0);
  });

  it("never serves another project's release through this project's activation", async () => {
    // Globex's activation, but naming acme's release and therefore acme's
    // contract. Served, it would run acme's model on globex's connection.
    const revision = await corruptActivation({
      project: globex,
      activationProject: globex,
      release: acme,
    });

    const response = await handle(invocation(globex, { activationRevision: revision }), signal);

    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.failure.category).toBe("not-found");
    expect(acme.clickhouse.received).toHaveLength(0);
    expect(globex.clickhouse.received).toHaveLength(0);
  });

  it("does not use a ClickHouse secret owned by another organisation", async () => {
    // Corrupt state: globex's connection references a secret acme owns, with
    // a context that would otherwise verify. The connection lookup is bound to
    // the project's organisation, so the secret is never read, let alone
    // decrypted.
    const foreignSecret = await insertSecret(sql, {
      organizationId: acme.organizationId,
      bindingId: randomUUID(),
      password: acme.password,
    });
    await sql.query(`UPDATE clickhouse_connection SET credentials_secret_id = $1 WHERE id = $2`, [
      foreignSecret,
      globex.connectionId,
    ]);

    const response = await handle(invocation(globex), signal);

    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.failure.category).toBe("configuration-invalid");
    expect(acme.clickhouse.received).toHaveLength(0);
    expect(globex.clickhouse.received).toHaveLength(0);
  });

  it("does not decrypt a secret whose ciphertext was bound to another organisation", async () => {
    // A secret row that claims globex but was encrypted for acme's context.
    // AES-GCM authenticates the context, so decryption fails closed.
    const encrypted = await cipher.encrypt(
      JSON.stringify({ password: acme.password }),
      `clickhouse-credentials:${acme.organizationId}:${acme.projectId}`,
    );
    await sql.query(
      `UPDATE encrypted_secret SET iv = $1, ciphertext = $2, auth_tag = $3, updated_at = now()
       WHERE id = $4`,
      [encrypted.iv, encrypted.ciphertext, encrypted.authTag, globex.secretId],
    );

    const response = await handle(invocation(globex), signal);

    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.failure.category).toBe("executor-unavailable");
    expect(globex.clickhouse.received).toHaveLength(0);
  });

  // Decision 0021: the app's own read-only queries through a stored connection.
  describe("stored connection queries", () => {
    const connectionQuery = (projectId: string) => ({
      requestId: randomUUID(),
      target: { projectId },
      sql: "SELECT 1",
      settings: {},
      params: {},
      maxBytes: 4_096,
      timeoutMs: 5_000,
    });
    const queries = () =>
      createConnectionQueryHandler({
        sql,
        decryptor,
        allowPrivateClickHouse: true,
        probeReadonlyLevel: async () => 2,
        audit: () => {},
      });

    it("runs each project's query through its own connection and credential only", async () => {
      const handler = queries();
      const [first, second] = await Promise.all([
        handler.query(connectionQuery(acme.projectId), signal),
        handler.query(connectionQuery(globex.projectId), signal),
      ]);
      expect(first).toMatchObject({ outcome: "answered", status: 200 });
      expect(second).toMatchObject({ outcome: "answered", status: 200 });
      expect(acme.clickhouse.received).toEqual([
        expect.objectContaining({ user: acme.username, password: acme.password }),
      ]);
      expect(globex.clickhouse.received).toEqual([
        expect.objectContaining({ user: globex.username, password: globex.password }),
      ]);
      expect(JSON.stringify([first, second])).not.toContain("password-");
      await handler.close();
    });

    it("refuses an unknown project, and a project with no connection", async () => {
      const handler = queries();
      await expect(handler.query(connectionQuery(randomUUID()), signal)).rejects.toEqual(
        new ConnectionQueryRefusal("HQ_EXEC_TARGET_NOT_FOUND"),
      );
      await sql.query(`DELETE FROM clickhouse_connection WHERE id = $1`, [acme.connectionId]);
      await expect(handler.query(connectionQuery(acme.projectId), signal)).rejects.toEqual(
        new ConnectionQueryRefusal("HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED"),
      );
      expect(acme.clickhouse.received).toHaveLength(0);
    });

    it("does not use a secret owned by another organisation", async () => {
      const foreignSecret = await insertSecret(sql, {
        organizationId: acme.organizationId,
        bindingId: randomUUID(),
        password: acme.password,
      });
      await sql.query(`UPDATE clickhouse_connection SET credentials_secret_id = $1 WHERE id = $2`, [
        foreignSecret,
        globex.connectionId,
      ]);
      await expect(queries().query(connectionQuery(globex.projectId), signal)).rejects.toEqual(
        new ConnectionQueryRefusal("HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED"),
      );
      expect(globex.clickhouse.received).toHaveLength(0);
    });

    it("refuses a sibling project's secret re-pointed to this connection, even when warm", async () => {
      const handler = queries();
      await handler.query(connectionQuery(globex.projectId), signal);
      // Same organisation, another project's binding: the lookup finds it, the
      // owner check refuses it before any key is used.
      const sibling = await insertSecret(sql, {
        organizationId: globex.organizationId,
        bindingId: randomUUID(),
        password: "sibling-password",
      });
      await sql.query(`UPDATE clickhouse_connection SET credentials_secret_id = $1 WHERE id = $2`, [
        sibling,
        globex.connectionId,
      ]);
      await expect(handler.query(connectionQuery(globex.projectId), signal)).rejects.toEqual(
        new ConnectionQueryRefusal("HQ_EXEC_CONNECTION_UNAVAILABLE"),
      );
      expect(globex.clickhouse.received).toHaveLength(1);
      await handler.close();
    });
  });

  it("rechecks the endpoint's roles at the executor", async () => {
    const response = await handle(invocation(acme, { roles: ["viewer"] }), signal);

    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.failure.category).toBe("forbidden");
    expect(acme.clickhouse.received).toHaveLength(0);
  });

  it("refuses a tenant-required dataset without a tenant rather than reading every tenant", async () => {
    const response = await handle(invocation(acme, { tenantId: undefined }), signal);

    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.failure.category).toBe("tenant-required");
    expect(acme.clickhouse.received).toHaveLength(0);
  });

  // Decision 0018: a dataset may read `database.table` from any database its
  // connection's ClickHouse user can read. The executor doesn't filter by
  // database; the `databases` list only scopes the app's discovery and drafts.
  // So the boundary between organisations on one ClickHouse is the caller's
  // own credentials and the server's grants, and this proves both hold.
  describe("qualified sources across databases", () => {
    /** Stores and activates a release whose `orders` dataset reads `source`. */
    async function activateSource(organisation: Organisation, source: string) {
      const bundle = storedBundle(source);
      const releaseIdentity = hex();
      const revision = hex();
      await sql.query(
        `INSERT INTO deployment_bundle (identity, manifest_json, contract_json)
         VALUES ($1, $2, $3) ON CONFLICT (identity) DO NOTHING`,
        [bundle.identity, JSON.stringify(bundle.manifest), JSON.stringify(bundle.contract)],
      );
      await sql.query(
        `INSERT INTO deployment_release
           (identity, bundle_identity, project_id, envelope_json, canonical_json, created_by_user_id)
         VALUES ($1, $2, $3, '{}', '{}', $4)`,
        [releaseIdentity, bundle.identity, organisation.projectId, organisation.userId],
      );
      await sql.query(
        `INSERT INTO deployment_activation
           (revision, project_id, release_identity, previous_revision, activated_at)
         VALUES ($1, $2, $3, $4, now())`,
        [revision, organisation.projectId, releaseIdentity, organisation.revision],
      );
      await sql.query(`UPDATE project SET current_revision = $1 WHERE id = $2`, [
        revision,
        organisation.projectId,
      ]);
      return revision;
    }

    /** Each organisation's ClickHouse user may read only its own `<name>_*` databases. */
    const grants: FakeGrants = (user, statement) => {
      const own = user === "reader-acme" ? "acme" : user === "reader-globex" ? "globex" : null;
      const named = [...statement.matchAll(/\b(acme|globex)_(?:analytics|crm)\./g)].map(
        (match) => match[1],
      );
      return own !== null && named.every((name) => name === own);
    };

    let shared: FakeClickHouse;

    beforeEach(async () => {
      // Both organisations' connections now point at one ClickHouse server,
      // each with its own user, default database and allowed list.
      shared = await fakeClickHouse("shared", grants);
      for (const [organisation, name] of [
        [acme, "acme"],
        [globex, "globex"],
      ] as const) {
        await sql.query(
          `UPDATE clickhouse_connection SET host = $1, databases = $2 WHERE id = $3`,
          [shared.url, [`${name}_analytics`, `${name}_crm`], organisation.connectionId],
        );
      }
    });

    afterEach(async () => {
      await shared.close();
    });

    it("reads the organisation's own second database with its own credentials", async () => {
      const revision = await activateSource(acme, "acme_crm.orders");

      const response = await handle(invocation(acme, { activationRevision: revision }), signal);

      expect(response.ok).toBe(true);
      if (response.ok) {
        expect(response.result.data).toEqual([expect.objectContaining({ status: "shared" })]);
      }
      expect(shared.received).toHaveLength(1);
      expect(shared.received[0]).toMatchObject({
        user: acme.username,
        password: acme.password,
        database: "acme_analytics",
      });
      expect(shared.received[0]?.sql).toContain("acme_crm.orders");
    });

    it("can't read another organisation's database through a qualified source", async () => {
      // Acme's own release, authored to name globex's CRM database.
      const revision = await activateSource(acme, "globex_crm.orders");

      const response = await handle(invocation(acme, { activationRevision: revision }), signal);

      // ClickHouse refused acme's user, and the refusal is all the caller sees:
      // hypequery's own access-denied code and fixed sentence.
      expect(response.ok).toBe(false);
      if (!response.ok) {
        expect(response.failure).toMatchObject({
          category: "configuration-invalid",
          code: "HQ_EXEC_CLICKHOUSE_ACCESS_DENIED",
        });
        // A closed failure: no rows, no provider message, no physical source.
        expect(JSON.stringify(response.failure)).not.toMatch(
          /shared|DB::Exception|Not enough privileges|\(ACCESS_DENIED\)|reader-|globex_crm/,
        );
      }
      expect(shared.received.length).toBeGreaterThan(0);
      for (const query of shared.received) {
        // The query left with acme's credentials and default database, never globex's.
        expect(query.user).toBe(acme.username);
        expect(query.password).toBe(acme.password);
        expect(query.database).toBe("acme_analytics");
        expect(query.sql).toContain("globex_crm.orders");
        expect(query.sql).not.toContain(globex.password);
      }
      // Nothing reached globex's own server either.
      expect(globex.clickhouse.received).toHaveLength(0);
      expect(acme.clickhouse.received).toHaveLength(0);
    });
  });

  describe("project-state reader", () => {
    function projectInput(
      org: Organisation,
      overrides: { activationRevision?: string; draftId?: string } = {},
    ) {
      return {
        target: { projectId: org.projectId },
        activationRevision: org.revision,
        ...overrides,
      };
    }

    it("loads both organizations by exact project ID, even though their local slugs match", async () => {
      for (const org of [acme, globex]) {
        const result = await loadInvocationContext(sql, projectInput(org));
        expect(result.projectId).toBe(org.projectId);
        expect(result.organizationId).toBe(org.organizationId);
        expect(result.protocolName).toBe(org.protocolName);
        expect(result.connection.username).toBe(org.username);
        expect(result.connection.secretId).toBe(org.secretId);
        const plaintext = await decryptor.decrypt(
          result.connection.secret,
          result.connection.encryptionContext,
        );
        expect(plaintext).toContain(org.password);
      }
    });

    it("works with a database role limited to the documented executor grants", async () => {
      const client = await sql.connect();
      const role = `project_reader_${randomUUID().replaceAll("-", "")}`;
      try {
        await client.query("BEGIN");
        await client.query(`CREATE ROLE ${role}`);
        await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
        // The pre-track-X grant list: readiness names the table it lacks.
        await client.query(
          `GRANT SELECT ON ${EXECUTOR_TABLES.filter((t) => t !== "legacy_environment_binding").join(", ")} TO ${role}`,
        );
        await client.query(`SET LOCAL ROLE ${role}`);
        await client.query("SAVEPOINT readiness");
        await expect(probeStateReadiness(client)).rejects.toThrow(/legacy_environment_binding/);
        await client.query("ROLLBACK TO SAVEPOINT readiness");
        await client.query("RESET ROLE");
        await client.query(`GRANT SELECT ON legacy_environment_binding TO ${role}`);
        await client.query(`SET LOCAL ROLE ${role}`);
        // The documented grants are exactly EXECUTOR_TABLES.
        await expect(probeStateReadiness(client)).resolves.toBeUndefined();
        expect((await loadInvocationContext(client, projectInput(acme))).projectId).toBe(
          acme.projectId,
        );
        const identity = hex();
        await client.query("SAVEPOINT reader");
        await expect(client.query(`SELECT * FROM "user" LIMIT 1`)).rejects.toThrow(
          /permission denied/,
        );
        await client.query("ROLLBACK TO SAVEPOINT reader");
        await expect(
          loadInvocationContext(
            client,
            projectInput(acme, { activationRevision: identity, draftId: randomUUID() }),
          ),
        ).rejects.toBeInstanceOf(TargetNotFoundError);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });

    it("refuses a project with no live activation", async () => {
      await sql.query("UPDATE project SET current_revision = NULL WHERE id = $1", [acme.projectId]);
      await expect(loadInvocationContext(sql, projectInput(acme))).rejects.toBeInstanceOf(
        TargetNotFoundError,
      );
    });

    it("refuses missing projects and stale live pins", async () => {
      await expect(
        loadInvocationContext(sql, {
          target: { projectId: randomUUID() },
          activationRevision: acme.revision,
        }),
      ).rejects.toBeInstanceOf(TargetNotFoundError);
      await expect(
        loadInvocationContext(sql, projectInput(acme, { activationRevision: hex() })),
      ).rejects.toBeInstanceOf(ActivationNotCallableError);
    });

    it("refuses a foreign activation even when the project pointer names it", async () => {
      await sql.query("UPDATE project SET current_revision = $1 WHERE id = $2", [
        globex.revision,
        acme.projectId,
      ]);
      await expect(
        loadInvocationContext(sql, projectInput(acme, { activationRevision: globex.revision })),
      ).rejects.toBeInstanceOf(TargetNotFoundError);
    });

    it("refuses a release whose project owner disagrees with its activation", async () => {
      await sql.query("UPDATE deployment_release SET project_id = $1 WHERE identity = $2", [
        globex.projectId,
        acme.releaseIdentity,
      ]);
      await expect(loadInvocationContext(sql, projectInput(acme))).rejects.toBeInstanceOf(
        TargetNotFoundError,
      );
    });

    it("loads only the exact saved release of an owned, open draft, independent of the live pointer", async () => {
      const identity = await storeUnactivatedRelease(acme);
      const draftId = await saveDraft(acme, identity);
      await sql.query("UPDATE project SET current_revision = NULL WHERE id = $1", [acme.projectId]);
      const result = await loadInvocationContext(
        sql,
        projectInput(acme, { draftId, activationRevision: identity }),
      );
      expect(result.releaseIdentity).toBe(identity);
      // Another release of the same project is not callable through this draft.
      await expect(
        loadInvocationContext(
          sql,
          projectInput(acme, { draftId, activationRevision: acme.releaseIdentity }),
        ),
      ).rejects.toBeInstanceOf(TargetNotFoundError);
      await expect(
        loadInvocationContext(
          sql,
          projectInput(acme, { draftId: randomUUID(), activationRevision: identity }),
        ),
      ).rejects.toBeInstanceOf(TargetNotFoundError);
      await sql.query("UPDATE deployment_draft SET archived_at = now() WHERE id = $1", [draftId]);
      await expect(
        loadInvocationContext(sql, projectInput(acme, { draftId, activationRevision: identity })),
      ).rejects.toBeInstanceOf(TargetNotFoundError);
    });

    it("refuses foreign draft IDs and foreign saved releases", async () => {
      const ownedIdentity = await storeUnactivatedRelease(acme);
      const owned = await saveDraft(acme, ownedIdentity);
      const foreignIdentity = await storeUnactivatedRelease(globex);
      const foreign = await saveDraft(globex, foreignIdentity);
      await expect(
        loadInvocationContext(
          sql,
          projectInput(acme, { draftId: foreign, activationRevision: foreignIdentity }),
        ),
      ).rejects.toBeInstanceOf(TargetNotFoundError);
      await sql.query("UPDATE deployment_draft SET latest_release_identity = $1 WHERE id = $2", [
        foreignIdentity,
        owned,
      ]);
      await expect(
        loadInvocationContext(
          sql,
          projectInput(acme, { draftId: owned, activationRevision: foreignIdentity }),
        ),
      ).rejects.toBeInstanceOf(TargetNotFoundError);
    });

    it.each(["contract", "manifest"])(
      "refuses corrupted stored %s content before loading a secret",
      async (field) => {
        const client = await sql.connect();
        try {
          await client.query("BEGIN");
          const stored = await client.query<{
            identity: string;
            contract_json: { datasets: { source: string }[] };
            manifest_json: { deployment: { sha256: string } };
          }>(
            "SELECT b.* FROM deployment_bundle b JOIN deployment_release r ON r.bundle_identity = b.identity WHERE r.project_id = $1",
            [acme.projectId],
          );
          const row = stored.rows[0]!;
          if (field === "contract") {
            row.contract_json.datasets[0]!.source = "tampered.orders";
            await client.query(
              "UPDATE deployment_bundle SET contract_json = $1 WHERE identity = $2",
              [JSON.stringify(row.contract_json), row.identity],
            );
          } else {
            row.manifest_json.deployment.sha256 = "0".repeat(64);
            await client.query(
              "UPDATE deployment_bundle SET manifest_json = $1 WHERE identity = $2",
              [JSON.stringify(row.manifest_json), row.identity],
            );
          }
          await expect(loadInvocationContext(client, projectInput(acme))).rejects.toBeInstanceOf(
            ActivationNotCallableError,
          );
        } finally {
          await client.query("ROLLBACK");
          client.release();
        }
      },
    );

    it.each([
      "missing connection",
      "missing context",
      "empty context",
      "foreign secret",
      "wrong purpose",
    ])("refuses an unusable connection: %s", async (reason) => {
      if (reason === "missing connection")
        await sql.query("DELETE FROM clickhouse_connection WHERE id = $1", [acme.connectionId]);
      if (reason === "missing context" || reason === "empty context")
        await sql.query("UPDATE encrypted_secret SET encryption_context = $1 WHERE id = $2", [
          reason === "missing context" ? null : "",
          acme.secretId,
        ]);
      if (reason === "foreign secret") {
        await sql.query("DELETE FROM clickhouse_connection WHERE id = $1", [globex.connectionId]);
        await sql.query(
          "UPDATE clickhouse_connection SET credentials_secret_id = $1 WHERE id = $2",
          [globex.secretId, acme.connectionId],
        );
      }
      if (reason === "wrong purpose")
        await sql.query("UPDATE encrypted_secret SET purpose = 'other' WHERE id = $1", [
          acme.secretId,
        ]);
      await expect(loadInvocationContext(sql, projectInput(acme))).rejects.toBeInstanceOf(
        ClickHouseNotConfiguredError,
      );
    });
  });
});
