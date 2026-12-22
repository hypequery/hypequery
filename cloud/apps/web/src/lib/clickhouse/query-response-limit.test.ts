import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { lookup, port } = vi.hoisted(() => ({ lookup: vi.fn(), port: { value: 0 } }));
vi.mock("node:dns/promises", () => ({ lookup }));
// The address check refuses loopback, so the pinned public address is rerouted to the test server.
vi.mock("node:http", async (original) => {
  const http = await original<typeof import("node:http")>();
  return {
    ...http,
    request: (options: Record<string, unknown>, callback: never) =>
      http.request({ ...options, hostname: "127.0.0.1", port: port.value }, callback),
  };
});
import { queryClickHouse } from "./test-connection";

let server: Server;
beforeAll(async () => {
  server = createServer((_, response) => {
    response.writeHead(200);
    // Several chunks, so the cap is crossed after the response has started.
    for (let index = 0; index < 20; index++) response.write("x".repeat(1024));
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port.value = (server.address() as AddressInfo).port;
  lookup.mockResolvedValue([{ address: "1.1.1.1", family: 4 }]);
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("response size limit", () => {
  it("rejects an oversized response instead of throwing an uncaught error", async () => {
    const uncaught = vi.fn();
    process.on("uncaughtException", uncaught);
    try {
      await expect(
        queryClickHouse(
          { host: "http://ch.example.com:8123", database: "db", username: "u", password: "p" },
          "SELECT 1",
          { maxBytes: 2048, timeoutMs: 2000 },
        ),
      ).rejects.toThrow("unexpectedly large response");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(uncaught).not.toHaveBeenCalled();
    } finally {
      process.off("uncaughtException", uncaught);
    }
  });
});
