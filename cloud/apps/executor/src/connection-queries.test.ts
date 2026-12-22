import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CloudConnectionQueryRequest } from "@hypequery-app/execution-contract";
import {
  ConnectionQueryRefusal,
  createConnectionQueryHandler,
  enforcedSettings,
} from "./connection-queries.js";
import { ReadonlyProbeError } from "./readonly-probe.js";
import type { SecretUseEvent } from "./secret-audit.js";
import type { SecretDecryptor } from "./secrets.js";
import type { SqlClient } from "./state.js";

interface Seen {
  readonly url: URL;
  readonly authorization: string | undefined;
  readonly body: string;
}

let server: Server;
let host: string;
let seen: Seen[];
let respond: (
  request: IncomingMessage,
  body: string,
) => {
  status: number;
  body: string;
  headers?: Record<string, string>;
};

beforeEach(async () => {
  seen = [];
  respond = () => ({ status: 200, body: "1\n" });
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      seen.push({
        url: new URL(request.url ?? "/", "http://clickhouse"),
        authorization: request.headers.authorization,
        body,
      });
      const answer = respond(request, body);
      response.writeHead(answer.status, answer.headers ?? {});
      response.end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const secret = {
  keyProvider: "aws-kms",
  keyReference: "key",
  encryptedDataKey: "dk",
  keyVersion: null,
  kmsContextVersion: 2,
  iv: "iv",
  ciphertext: "ct",
  auth_tag: "tag",
};

function fakeSql(
  options: {
    updatedAt?: string;
    database?: string;
    encryptionContext?: string;
    legacyEnvironmentId?: string | null;
  } = {},
): SqlClient {
  return {
    async query<T>(text: string, values: readonly unknown[]) {
      if (text.includes("FROM project WHERE id")) {
        return {
          rows: (values[0] === "proj-1" || values[0] === "proj-bare" ? [{ found: 1 }] : []) as T[],
        };
      }
      if (text.includes("JOIN clickhouse_connection c")) {
        if (values[0] !== "proj-1") return { rows: [] };
        return {
          rows: [
            {
              organization_id: "org-1",
              host,
              database: options.database ?? "analytics",
              username: "cloud",
              secret_id: "clickhouse-credentials:proj-1",
              encryption_context:
                options.encryptionContext ?? "clickhouse-credentials:org-1:proj-1",
              legacy_environment_id: options.legacyEnvironmentId ?? null,
              secret_updated_at: options.updatedAt ?? "2026-11-01T00:00:00.000Z",
              key_version: null,
              kms_context_version: 2,
              key_provider: secret.keyProvider,
              key_reference: secret.keyReference,
              encrypted_data_key: secret.encryptedDataKey,
              iv: secret.iv,
              ciphertext: secret.ciphertext,
              auth_tag: secret.auth_tag,
            },
          ] as T[],
        };
      }
      throw new Error(`unexpected SQL: ${text}`);
    },
  };
}

function decryptor(): SecretDecryptor & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async decrypt(_secret, context) {
      calls.push(context);
      return JSON.stringify({ password: "s3cret" });
    },
  };
}

function request(
  overrides: Partial<CloudConnectionQueryRequest> = {},
): CloudConnectionQueryRequest {
  return {
    requestId: "req-1",
    target: { projectId: "proj-1" },
    sql: "SELECT 1 FORMAT TabSeparated",
    settings: {},
    params: {},
    maxBytes: 8_192,
    timeoutMs: 5_000,
    ...overrides,
  };
}

const signal = () => new AbortController().signal;

describe("stored connection queries", () => {
  it("runs the query as the stored user, against the stored database, held read-only", async () => {
    const audit: SecretUseEvent[] = [];
    const handler = createConnectionQueryHandler({
      sql: fakeSql(),
      decryptor: decryptor(),
      allowPrivateClickHouse: true,
      probeReadonlyLevel: async () => 0,
      audit: (event) => audit.push(event),
    });
    const result = await handler.query(
      request({ settings: { readonly: 0, max_execution_time: 5 }, params: { table: "events" } }),
      signal(),
    );

    expect(result).toEqual({
      ok: true,
      outcome: "answered",
      status: 200,
      exceptionCode: null,
      body: "1\n",
    });
    const [query] = seen;
    expect(query!.authorization).toBe(`Basic ${Buffer.from("cloud:s3cret").toString("base64")}`);
    expect(query!.url.searchParams.get("database")).toBe("analytics");
    // The caller asked for readonly = 0; the executor holds it at 2.
    expect(query!.url.searchParams.get("readonly")).toBe("2");
    expect(query!.url.searchParams.get("max_execution_time")).toBe("5");
    expect(query!.url.searchParams.get("param_table")).toBe("events");
    expect(audit).toEqual([
      {
        event: "executor_secret_decrypted",
        requestId: "req-1",
        organizationId: "org-1",
        projectId: "proj-1",
        secretId: "clickhouse-credentials:proj-1",
        reason: "connection-query",
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("s3cret");
    await handler.close();
  });

  it("sends no readonly setting to a readonly = 1 user, which would refuse it", () => {
    expect(enforcedSettings(1, { readonly: 2, max_threads: 1 })).toEqual({ max_threads: 1 });
    expect(enforcedSettings(0, { max_threads: 1 })).toEqual({ max_threads: 1, readonly: 2 });
    expect(enforcedSettings(2, { readonly: 0 })).toEqual({ readonly: 2 });
  });

  it("decrypts once per credential generation, and again after rotation", async () => {
    const keys = decryptor();
    let updatedAt = "2026-11-01T00:00:00.000Z";
    const sql: SqlClient = {
      query: (text, values) => fakeSql({ updatedAt }).query(text, values),
    };
    const handler = createConnectionQueryHandler({
      sql,
      decryptor: keys,
      allowPrivateClickHouse: true,
      probeReadonlyLevel: async () => 2,
      audit: () => {},
    });
    await handler.query(request(), signal());
    await handler.query(request(), signal());
    expect(keys.calls).toHaveLength(1);
    updatedAt = "2026-11-02T00:00:00.000Z";
    await handler.query(request(), signal());
    expect(keys.calls).toHaveLength(2);
    await handler.close();
  });

  it("queries the new default database once it changes, though the secret didn't", async () => {
    let database = "analytics";
    const sql: SqlClient = {
      query: (text, values) => fakeSql({ database }).query(text, values),
    };
    const handler = createConnectionQueryHandler({
      sql,
      decryptor: decryptor(),
      allowPrivateClickHouse: true,
      probeReadonlyLevel: async () => 2,
      audit: () => {},
    });
    await handler.query(request(), signal());
    database = "warehouse";
    await handler.query(request(), signal());
    expect(seen.map((query) => query.url.searchParams.get("database"))).toEqual([
      "analytics",
      "warehouse",
    ]);
    await handler.close();
  });

  it("passes ClickHouse's own refusal through when the credential no longer works", async () => {
    respond = () => ({
      status: 516,
      body: "Code: 516. DB::Exception: cloud: Authentication failed",
      headers: { "x-clickhouse-exception-code": "516" },
    });
    const handler = createConnectionQueryHandler({
      sql: fakeSql(),
      decryptor: decryptor(),
      allowPrivateClickHouse: true,
      // ClickHouse answered the probe, but not with a level.
      probeReadonlyLevel: async () => {
        throw new ReadonlyProbeError();
      },
      audit: () => {},
    });
    const result = await handler.query(request(), signal());
    expect(result).toMatchObject({ outcome: "answered", status: 516, exceptionCode: 516 });
    expect(seen[0]!.url.searchParams.get("readonly")).toBe("2");
    await handler.close();
  });

  it.each([
    ["a probe that timed out", () => new ReadonlyProbeError("TIMEOUT"), "TIMEOUT"],
    [
      "a refused socket",
      () => Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
      "ECONNREFUSED",
    ],
    [
      "a host that does not resolve",
      () => Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }),
      "ENOTFOUND",
    ],
  ])("reports %s as unreachable without sending the query", async (_label, failure, code) => {
    const keys = decryptor();
    const probes: Array<number | undefined> = [];
    const handler = createConnectionQueryHandler({
      sql: fakeSql(),
      decryptor: keys,
      allowPrivateClickHouse: true,
      probeReadonlyLevel: async (connection) => {
        probes.push(connection.timeoutMs);
        throw failure();
      },
      audit: () => {},
    });
    await expect(handler.query(request({ timeoutMs: 1_500 }), signal())).resolves.toEqual({
      ok: true,
      outcome: "unreachable",
      code,
    });
    // No second attempt against a host that did not answer the first.
    expect(seen).toEqual([]);
    // The probe is held to what's left of the caller's budget, not its own longer default.
    expect(probes).toHaveLength(1);
    expect(probes[0]).toBeGreaterThan(1_000);
    expect(probes[0]).toBeLessThanOrEqual(1_500);
    // Nothing is cached: the next query probes again.
    await handler.query(request({ timeoutMs: 1_500 }), signal());
    expect(probes).toHaveLength(2);
    await handler.close();
  });

  it("answers within the caller's budget when the host accepts and never replies", async () => {
    const silent = createServer(() => {
      // Accepts the request and never answers, like a host behind a firewall
      // that drops packets.
    });
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const silentHost = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
    const sql = fakeSql();
    const handler = createConnectionQueryHandler({
      sql: {
        async query<T>(text: string, values: readonly unknown[]) {
          const result = await sql.query<Record<string, unknown>>(text, values);
          return { rows: result.rows.map((row) => ({ ...row, host: silentHost })) as T[] };
        },
      },
      decryptor: decryptor(),
      allowPrivateClickHouse: true,
      audit: () => {},
    });

    const startedAt = Date.now();
    const result = await handler.query(request({ timeoutMs: 200 }), signal());
    silent.closeAllConnections();
    await new Promise((resolve) => silent.close(resolve));

    expect(result).toEqual({ ok: true, outcome: "unreachable", code: "TIMEOUT" });
    // One wait of about the budget: not the probe's five seconds, and not the
    // probe followed by the query.
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    await handler.close();
  });

  it("sends nothing for a caller that left while the connection was prepared", async () => {
    const controller = new AbortController();
    const handler = createConnectionQueryHandler({
      sql: fakeSql(),
      decryptor: decryptor(),
      allowPrivateClickHouse: true,
      probeReadonlyLevel: async () => {
        controller.abort();
        return 2;
      },
      audit: () => {},
    });
    await expect(handler.query(request(), controller.signal)).resolves.toEqual({
      ok: true,
      outcome: "unreachable",
      code: "CANCELLED",
    });
    expect(seen).toEqual([]);
    await handler.close();
  });

  it("refuses an unknown target before any decrypt", async () => {
    const keys = decryptor();
    const handler = createConnectionQueryHandler({
      sql: fakeSql(),
      decryptor: keys,
      allowPrivateClickHouse: true,
      audit: () => {},
    });
    await expect(
      handler.query(request({ target: { projectId: "proj-unknown" } }), signal()),
    ).rejects.toEqual(new ConnectionQueryRefusal("HQ_EXEC_TARGET_NOT_FOUND"));
    await expect(
      handler.query(request({ target: { projectId: "proj-bare" } }), signal()),
    ).rejects.toEqual(new ConnectionQueryRefusal("HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED"));
    expect(keys.calls).toEqual([]);
  });

  it("decrypts a migrated secret only under the legacy environment bound to its project", async () => {
    const keys = decryptor();
    const handler = createConnectionQueryHandler({
      sql: fakeSql({
        encryptionContext: "clickhouse-credentials:org-1:env-1",
        legacyEnvironmentId: "env-1",
      }),
      decryptor: keys,
      allowPrivateClickHouse: true,
      probeReadonlyLevel: async () => 2,
      audit: () => {},
    });
    await handler.query(request(), signal());
    expect(keys.calls).toEqual(["clickhouse-credentials:org-1:env-1"]);
    await handler.close();
  });

  it.each([
    "clickhouse-credentials:org-2:proj-1",
    "clickhouse-credentials:org-1:proj-2",
    "clickhouse-credentials:org-1:env-1",
    "embed-oidc-client-secret:proj-1",
  ])("refuses a secret bound to another owner before any decrypt: %s", async (context) => {
    const keys = decryptor();
    const audit: SecretUseEvent[] = [];
    const handler = createConnectionQueryHandler({
      sql: fakeSql({ encryptionContext: context }),
      decryptor: keys,
      allowPrivateClickHouse: true,
      audit: (event) => audit.push(event),
    });
    await expect(handler.query(request(), signal())).rejects.toEqual(
      new ConnectionQueryRefusal("HQ_EXEC_CONNECTION_UNAVAILABLE"),
    );
    expect(keys.calls).toEqual([]);
    expect(audit).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("refuses a private ClickHouse address unless explicitly allowed", async () => {
    const keys = decryptor();
    const handler = createConnectionQueryHandler({
      sql: fakeSql(),
      decryptor: keys,
      audit: () => {},
    });
    await expect(handler.query(request(), signal())).resolves.toEqual({
      ok: true,
      outcome: "unreachable",
      code: "BLOCKED",
    });
    // Refused before the KMS call.
    expect(keys.calls).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("stops reading a response past the caller's ceiling", async () => {
    respond = () => ({ status: 200, body: "x".repeat(10_000) });
    const handler = createConnectionQueryHandler({
      sql: fakeSql(),
      decryptor: decryptor(),
      allowPrivateClickHouse: true,
      probeReadonlyLevel: async () => 2,
      audit: () => {},
    });
    await expect(handler.query(request({ maxBytes: 1_000 }), signal())).resolves.toEqual({
      ok: true,
      outcome: "unreachable",
      code: "TOO_LARGE",
    });
    await handler.close();
  });
});

describe("one budget for a stored connection query", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("counts a slow connection lookup against the budget", async () => {
    const sql = fakeSql();
    const handler = createConnectionQueryHandler({
      sql: {
        async query<T>(text: string, values: readonly unknown[]) {
          await sleep(400);
          return sql.query<T>(text, values);
        },
      },
      decryptor: decryptor(),
      allowPrivateClickHouse: true,
      probeReadonlyLevel: async () => 2,
      audit: () => {},
    });
    const startedAt = Date.now();
    await expect(handler.query(request({ timeoutMs: 100 }), signal())).resolves.toEqual({
      ok: true,
      outcome: "unreachable",
      code: "TIMEOUT",
    });
    expect(Date.now() - startedAt).toBeLessThan(350);
    expect(seen).toEqual([]);
    await sleep(450);
    await handler.close();
  });

  it("gives the query only what the probe left", async () => {
    respond = () => ({ status: 200, body: "1\n" });
    const slow = createServer((_request, response) => {
      setTimeout(() => response.end("1\n"), 250);
    });
    await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
    const slowHost = `http://127.0.0.1:${(slow.address() as AddressInfo).port}`;
    const sql = fakeSql();
    const handler = createConnectionQueryHandler({
      sql: {
        async query<T>(text: string, values: readonly unknown[]) {
          const result = await sql.query<Record<string, unknown>>(text, values);
          return { rows: result.rows.map((row) => ({ ...row, host: slowHost })) as T[] };
        },
      },
      decryptor: decryptor(),
      allowPrivateClickHouse: true,
      probeReadonlyLevel: async () => {
        await sleep(200);
        return 2;
      },
      audit: () => {},
    });
    // Each step alone fits in 300 ms; together they don't.
    const result = await handler.query(request({ timeoutMs: 300 }), signal());
    slow.closeAllConnections();
    await new Promise((resolve) => slow.close(resolve));
    expect(result).toEqual({ ok: true, outcome: "unreachable", code: "TIMEOUT" });
    await handler.close();
  });

  it("stops waiting on another request's preparation when its own budget runs out", async () => {
    const handler = createConnectionQueryHandler({
      sql: fakeSql(),
      decryptor: decryptor(),
      allowPrivateClickHouse: true,
      probeReadonlyLevel: async () => {
        await sleep(300);
        return 2;
      },
      audit: () => {},
    });
    const first = handler.query(request({ timeoutMs: 5_000 }), signal());
    const startedAt = Date.now();
    await expect(
      handler.query(request({ requestId: "req-2", timeoutMs: 100 }), signal()),
    ).resolves.toEqual({ ok: true, outcome: "unreachable", code: "TIMEOUT" });
    expect(Date.now() - startedAt).toBeLessThan(250);
    await expect(first).resolves.toMatchObject({ outcome: "answered", status: 200 });
    expect(seen).toHaveLength(1);
    await handler.close();
  });
});
