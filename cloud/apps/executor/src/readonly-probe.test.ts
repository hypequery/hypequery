import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { BlockedAddressError, createGuardedAgent } from "./network-guard.js";
import { probeReadonlyLevel, ReadonlyProbeError } from "./readonly-probe.js";

let server: Server | undefined;
const received: Array<{ url: string; body: string; authorization?: string }> = [];

async function clickhouse(status: number, body: string) {
  server = createServer((request: IncomingMessage, response) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      received.push({
        url: request.url ?? "",
        body: text,
        authorization: request.headers.authorization,
      });
      response.writeHead(status, { "content-type": "text/tab-separated-values" });
      response.end(body);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const credentials = { database: "analytics", username: "reader", password: "secret" };

afterEach(async () => {
  received.length = 0;
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

describe("probeReadonlyLevel", () => {
  it.each(["0", "1", "2"])("reads readonly = %s", async (level) => {
    const host = await clickhouse(200, `${level}\n`);

    await expect(probeReadonlyLevel({ host, ...credentials })).resolves.toBe(Number(level));
  });

  it("asks with no settings attached, so it works at every level", async () => {
    const host = await clickhouse(200, "1\n");

    await probeReadonlyLevel({ host, ...credentials });

    expect(received[0]!.body).toBe("SELECT getSetting('readonly') FORMAT TabSeparated");
    const url = new URL(received[0]!.url, host);
    expect([...url.searchParams.keys()]).toEqual(["database"]);
    expect(url.searchParams.get("database")).toBe("analytics");
    expect(received[0]!.authorization).toBe(
      `Basic ${Buffer.from("reader:secret").toString("base64")}`,
    );
  });

  it.each([
    ["an authentication failure", 401, "Code: 516. Authentication failed"],
    ["an unexpected answer", 200, "readonly\n"],
    ["an oversized answer", 200, "1".repeat(1_000)],
  ])("rejects %s without echoing it", async (_label, status, body) => {
    const host = await clickhouse(status, body);

    const error = await probeReadonlyLevel({ host, ...credentials }).catch((caught) => caught);

    expect(error).toBeInstanceOf(ReadonlyProbeError);
    // ClickHouse answered: not a transport failure.
    expect((error as ReadonlyProbeError).transportCode).toBeUndefined();
    expect(String(error)).not.toMatch(/Authentication|516/);
  });

  it("names a host that never answers as a timeout, within the caller's bound", async () => {
    server = createServer(() => {
      // Accepts the request and never answers.
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const startedAt = Date.now();
    const error = await probeReadonlyLevel({ host, ...credentials, timeoutMs: 100 }).catch(
      (caught) => caught,
    );
    server.closeAllConnections();

    expect(error).toBeInstanceOf(ReadonlyProbeError);
    expect((error as ReadonlyProbeError).transportCode).toBe("TIMEOUT");
    // Well under the probe's own five-second default.
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it("asks once more, with more time, when an idle service didn't answer the first probe", async () => {
    // Like ClickHouse Cloud waking from idle: the first request hangs, the next is answered.
    let requests = 0;
    server = createServer((request, response) => {
      requests++;
      if (requests === 1) return;
      request.resume();
      request.on("end", () => response.end("2\n"));
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await expect(probeReadonlyLevel({ host, ...credentials, timeoutMs: 8_000 })).resolves.toBe(2);
    server.closeAllConnections();
    expect(requests).toBe(2);
  }, 10_000);

  it("doesn't ask again after a refusal, only when nothing answered", async () => {
    const host = await clickhouse(401, "Code: 516. Authentication failed");
    await expect(probeReadonlyLevel({ host, ...credentials })).rejects.toBeInstanceOf(
      ReadonlyProbeError,
    );
    expect(received).toHaveLength(1);
  });

  it("rejects a refused socket with Node's own error code", async () => {
    const host = await clickhouse(200, "2\n");
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;

    const error = await probeReadonlyLevel({ host, ...credentials }).catch((caught) => caught);

    expect(error).not.toBeInstanceOf(ReadonlyProbeError);
    expect((error as { code?: string }).code).toBe("ECONNREFUSED");
  });

  // The probe opens a socket before any query does, so it must go through the
  // same network guard: a rebound hostname is refused here too.
  it("goes through the pool's guarded agent", async () => {
    const host = await clickhouse(200, "2\n");
    const port = new URL(host).port;
    const agent = createGuardedAgent(`http://clickhouse.example.com:${port}`, 2, (_name, done) =>
      done(null, [{ address: "127.0.0.1", family: 4 }]),
    );

    const error = await probeReadonlyLevel({
      host: `http://clickhouse.example.com:${port}`,
      ...credentials,
      agent,
    }).catch((caught) => caught);
    agent.destroy();

    expect(error).toBeInstanceOf(BlockedAddressError);
    expect(received).toHaveLength(0);
  });
});
