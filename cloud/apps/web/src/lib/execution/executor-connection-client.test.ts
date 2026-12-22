import { describe, expect, it } from "vitest";
import { queryStoredConnection } from "./executor-connection-client";

const pool = { name: "test", url: new URL("https://executor.test/"), token: "t".repeat(32) };
const target = { projectId: "project-1" } as never;
const query = { sql: "SELECT 1", maxBytes: 1_024, timeoutMs: 1_000 };
const run = (respond: () => Promise<Response>) =>
  queryStoredConnection(target, query, { pool, fetch: respond as typeof fetch });

describe("queryStoredConnection", () => {
  it("returns what ClickHouse answered", async () => {
    const answer = {
      ok: true,
      outcome: "answered",
      status: 200,
      exceptionCode: null,
      body: "1\n",
    };
    await expect(run(async () => Response.json(answer))).resolves.toEqual(answer);
  });

  it("names an executor it can't reach", async () => {
    await expect(run(() => Promise.reject(new TypeError("fetch failed")))).rejects.toMatchObject({
      name: "ExecutorConnectionError",
      code: "HQ_CLOUD_EXECUTOR_UNREACHABLE",
    });
  });

  it("names an answer that stops partway the same way", async () => {
    const cutOff = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"ok":true'));
        controller.error(new DOMException("The operation timed out.", "TimeoutError"));
      },
    });
    await expect(run(async () => new Response(cutOff))).rejects.toMatchObject({
      name: "ExecutorConnectionError",
      code: "HQ_CLOUD_EXECUTOR_UNREACHABLE",
    });
  });
});
