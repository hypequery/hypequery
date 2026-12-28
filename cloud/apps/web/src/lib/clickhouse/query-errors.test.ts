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
import {
  ClickHouseConnectionError,
  clickHouseMessage,
  hostNotAllowed,
  queryClickHouse,
} from "./test-connection";

const UNKNOWN_IDENTIFIER =
  "Code: 47. DB::Exception: Unknown expression identifier `undefined` in scope SELECT undefined. (UNKNOWN_IDENTIFIER) (version 25.8.1.1)\n";
let server: Server;
beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url?.includes("query-error")) {
      response.writeHead(404, { "X-ClickHouse-Exception-Code": "47" });
      response.end(UNKNOWN_IDENTIFIER);
    } else if (request.url?.includes("denied")) {
      response.writeHead(403, { "X-ClickHouse-Exception-Code": "497" });
      response.end("Code: 497. DB::Exception: hypequery: Not enough privileges. (ACCESS_DENIED)");
    } else {
      response.writeHead(404);
      response.end("Not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port.value = (server.address() as AddressInfo).port;
  lookup.mockResolvedValue([{ address: "1.1.1.1", family: 4 }]);
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const failure = async (path: string) => {
  try {
    await queryClickHouse(
      { host: `http://ch.example.com:8123/${path}`, database: "db", username: "u", password: "p" },
      "SELECT 1",
      { maxBytes: 8192, timeoutMs: 2000 },
    );
  } catch (error) {
    return error as ClickHouseConnectionError;
  }
  throw new Error("Expected a failure.");
};

describe("ClickHouse failures say what happened", () => {
  it("keeps ClickHouse's message for a query error, even when it arrives as HTTP 404", async () => {
    const error = await failure("query-error");
    expect(error).toMatchObject({ kind: "query", exceptionCode: 47 });
    expect(error.message).toBe(
      "Unknown expression identifier `undefined` in scope SELECT undefined. (UNKNOWN_IDENTIFIER)",
    );
  });
  it("reads a 404 without ClickHouse's error header as a wrong host or port", async () => {
    const error = await failure("elsewhere");
    expect(error.kind).toBe("connection");
    expect(error.message).toMatch(/HTTP endpoint was not found/);
  });
  it("calls a refused user an access problem", async () => {
    expect(await failure("denied")).toMatchObject({ kind: "access", exceptionCode: 497 });
  });
  it("trims long messages and the server version", () => {
    expect(clickHouseMessage("Code: 1. DB::Exception: Oops. (version 1)")).toBe("Oops.");
    expect(
      clickHouseMessage(
        "Code: 60. DB::Exception: Unknown table expression identifier 'x'. (UNKNOWN_TABLE) (version 26.6.2.20 (official build))",
      ),
    ).toBe("Unknown table expression identifier 'x'. (UNKNOWN_TABLE)");
    expect(clickHouseMessage(`Code: 1. ${"x".repeat(400)}`)).toHaveLength(300);
  });
});

// Security assessment 2026-12: as the executor does, one blocked address in
// the answer refuses the host, rather than dialling the public ones.
describe("a host whose DNS answer mixes public and private addresses", () => {
  it("is refused before anything is dialled", async () => {
    lookup.mockResolvedValueOnce([
      { address: "1.1.1.1", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ]);
    const error = await failure("query-error");
    expect(error.message).toBe("The ClickHouse host must resolve to a public network address.");
    expect(hostNotAllowed(error)).toBe(true);
    expect(hostNotAllowed(new ClickHouseConnectionError("Connection was refused."))).toBe(false);
  });
});
