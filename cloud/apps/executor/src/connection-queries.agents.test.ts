import { Agent, createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The network guard refuses loopback, where the fake ClickHouse listens. Its
// own tests cover it; here a plain agent stands in so the agents' lifecycle
// (shared sockets, eviction, rotation) runs for real.
const agents: Agent[] = [];
vi.mock("./network-guard.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./network-guard.js")>()),
  createGuardedAgent: (_host: string, maxSockets: number) => {
    const agent = new Agent({ keepAlive: true, maxSockets });
    agents.push(agent);
    return agent;
  },
}));

import { createConnectionQueryHandler } from "./connection-queries.js";
import type { SqlClient } from "./state.js";

let server: Server;
let host: string;
let delayMs: number;

beforeEach(async () => {
  agents.length = 0;
  delayMs = 150;
  server = createServer((request, response) => {
    request.resume();
    request.on("end", () => setTimeout(() => response.end("1\n"), delayMs));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function fakeSql(updatedAt: () => string): SqlClient {
  return {
    async query<T>(text: string) {
      if (!text.includes("JOIN clickhouse_connection c")) return { rows: [{ found: 1 }] as T[] };
      return {
        rows: [
          {
            organization_id: "org-1",
            host,
            database: "analytics",
            username: "cloud",
            secret_id: "clickhouse-credentials:proj-1",
            encryption_context: "clickhouse-credentials:org-1:proj-1",
            legacy_environment_id: null,
            secret_updated_at: updatedAt(),
            key_version: null,
            kms_context_version: 2,
            key_provider: "aws-kms",
            key_reference: "key",
            encrypted_data_key: "dk",
            iv: "iv",
            ciphertext: "ct",
            auth_tag: "tag",
          },
        ] as T[],
      };
    },
  };
}

const request = (requestId: string) => ({
  requestId,
  target: { projectId: "proj-1" },
  sql: "SELECT 1",
  settings: {},
  params: {},
  maxBytes: 8_192,
  timeoutMs: 5_000,
});
const signal = () => new AbortController().signal;
const answered = { ok: true, outcome: "answered", status: 200, exceptionCode: null, body: "1\n" };

describe("stored connection agents", () => {
  it("answers a burst of first queries, decrypting once", async () => {
    let decrypts = 0;
    let probes = 0;
    const handler = createConnectionQueryHandler({
      sql: fakeSql(() => "2026-11-01T00:00:00.000Z"),
      decryptor: {
        async decrypt() {
          decrypts += 1;
          return JSON.stringify({ password: "s3cret" });
        },
      },
      // Each later probe answers later, so each later request finishes
      // preparing while the earlier ones are mid-query.
      probeReadonlyLevel: async () => {
        probes += 1;
        await new Promise((resolve) => setTimeout(resolve, probes * 40));
        return 2;
      },
      audit: () => {},
    });

    const results = await Promise.all(
      ["a", "b", "c"].map((id) => handler.query(request(id), signal())),
    );

    expect(results).toEqual([answered, answered, answered]);
    expect(decrypts).toBe(1);
    expect(agents).toHaveLength(1);
    await handler.close();
  });

  it("lets a query in flight finish when its credential is rotated or its entry expires", async () => {
    let updatedAt = "2026-11-01T00:00:00.000Z";
    let now = 0;
    const handler = createConnectionQueryHandler({
      sql: fakeSql(() => updatedAt),
      decryptor: { decrypt: async () => JSON.stringify({ password: "s3cret" }) },
      probeReadonlyLevel: async () => 2,
      cacheTtlMs: 1_000,
      now: () => now,
      audit: () => {},
    });

    const first = handler.query(request("a"), signal());
    await new Promise((resolve) => setTimeout(resolve, 40));
    updatedAt = "2026-11-02T00:00:00.000Z";
    const second = handler.query(request("b"), signal());
    await new Promise((resolve) => setTimeout(resolve, 40));
    now = 5_000;
    const third = handler.query(request("c"), signal());

    expect(await Promise.all([first, second, third])).toEqual([answered, answered, answered]);
    await handler.close();
    // Every superseded agent is closed once its last query has finished.
    expect(agents).toHaveLength(3);
    for (const agent of agents) expect(Object.keys(agent.sockets)).toEqual([]);
  });
});
