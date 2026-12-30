import { Agent, createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { compiled, createQueryBuilder } from "@hypequery/clickhouse";
import { afterEach, describe, expect, it } from "vitest";
import { clickHouseNetworkPolicy } from "@hypequery-app/execution-contract/network";
import {
  BlockedAddressError,
  createGuardedAgent,
  guardedLookup,
  type AddressResolver,
} from "./network-guard.js";

const resolving =
  (...addresses: string[]): AddressResolver =>
  (_hostname, callback) =>
    callback(
      null,
      addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
    );

function lookupOnce(resolver: AddressResolver, options: Record<string, unknown> = {}) {
  return new Promise<{ error: Error | null; address: unknown; family?: number }>((resolve) =>
    guardedLookup(resolver)("clickhouse.example.com", options as never, (error, address, family) =>
      resolve({ error, address, family }),
    ),
  );
}

describe("executor network guard", () => {
  let server: Server | undefined;

  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  it("connects to a public address", async () => {
    await expect(lookupOnce(resolving("93.184.216.34"))).resolves.toEqual({
      error: null,
      address: "93.184.216.34",
      family: 4,
    });
  });

  // Node's socket connect asks for every address when it may try more than one.
  it("returns every permitted address when Node asks for all of them", async () => {
    const { error, address } = await lookupOnce(resolving("93.184.216.34", "2606:4700::1111"), {
      all: true,
    });

    expect(error).toBeNull();
    expect(address).toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700::1111", family: 6 },
    ]);
  });

  it.each([
    ["the ECS credentials endpoint", "169.254.170.2"],
    ["instance metadata", "169.254.169.254"],
    ["a VPC address", "10.0.3.4"],
    ["loopback", "127.0.0.1"],
    ["IPv6 loopback", "::1"],
    ["an IPv4-mapped private address", "::ffff:192.168.1.10"],
    ["an IPv4-compatible loopback address", "::127.0.0.1"],
    ["a NAT64 VPC address", "64:ff9b::a00:304"],
    // Security assessment 2026-12: IPv6 transition forms that embed an IPv4
    // address (here the metadata server or a VPC address).
    ["an IPv4-mapped metadata address in hex", "::ffff:a9fe:a9fe"],
    ["a SIIT-translated metadata address", "::ffff:0:a9fe:a9fe"],
    ["a local-use NAT64 VPC address", "64:ff9b:1::a00:304"],
    ["a 6to4 metadata address", "2002:a9fe:a9fe::1"],
    ["a Teredo address", "2001:0:4136:e378:8000:63bf:3fff:fdd2"],
    ["the IPv6 discard prefix", "100::1"],
    ["a deprecated site-local address", "fec0::1"],
    ["the 6to4 relay anycast", "192.88.99.1"],
  ])("refuses a hostname that resolves to %s", async (_label, address) => {
    const { error } = await lookupOnce(resolving(address));

    expect(error).toBeInstanceOf(BlockedAddressError);
  });

  // Mixed records would otherwise let the connection land on the private one.
  it("refuses when any resolved address is blocked", async () => {
    const { error } = await lookupOnce(resolving("93.184.216.34", "10.0.3.4"));

    expect(error).toBeInstanceOf(BlockedAddressError);
  });

  it("refuses a blocked IP literal before any socket, since lookup never sees one", () => {
    expect(() => createGuardedAgent("http://169.254.170.2:8123", 4)).toThrow(BlockedAddressError);
    expect(() => createGuardedAgent("https://[::1]:8443", 4)).toThrow(BlockedAddressError);
    // WHATWG URLs rewrite these literals to hex (`::ffff:a9fe:aa02`).
    expect(() => createGuardedAgent("http://[::ffff:169.254.170.2]:8123", 4)).toThrow(
      BlockedAddressError,
    );
    expect(() => createGuardedAgent("http://[64:ff9b::10.0.3.4]:8123", 4)).toThrow(
      BlockedAddressError,
    );
    expect(() => createGuardedAgent("https://93.184.216.34:8443", 4)).not.toThrow();
  });

  it("carries the pool's socket cap, which the client ignores with a custom agent", () => {
    expect(createGuardedAgent("https://clickhouse.example.com:8443", 6).maxSockets).toBe(6);
  });

  // End to end through the real ClickHouse client: a hostname that passed the
  // connection test and now resolves to loopback is refused, and nothing
  // reaches the server behind it.
  it("stops the ClickHouse client connecting to a rebound hostname", async () => {
    let requests = 0;
    server = createServer((_request, response) => {
      requests += 1;
      response.end("1\n");
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const host = `http://clickhouse.customer.test:${port}`;
    const queryBuilder = createQueryBuilder({
      url: host,
      username: "reader",
      password: "secret",
      http_agent: createGuardedAgent(host, 2, resolving("127.0.0.1")),
    } as never);

    const outcome = await queryBuilder.query(compiled`SELECT 1`).then(
      () => "connected",
      (error: unknown) => error,
    );

    expect(outcome).not.toBe("connected");
    expect(requests).toBe(0);
    await queryBuilder.close?.();
  });

  describe("with a self-hosted operator's allowlist (decision 0034 §7)", () => {
    const policy = clickHouseNetworkPolicy({
      HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS: "clickhouse.customer.test",
      HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES: "10.20.0.0/16",
    });
    const lookupAs = (hostname: string, resolver: AddressResolver) =>
      new Promise<Error | null>((resolve) =>
        guardedLookup(resolver, policy)(hostname, {} as never, (error) => resolve(error)),
      );

    it("reaches a listed host on a private address, through the real client", async () => {
      let requests = 0;
      server = createServer((_request, response) => {
        requests += 1;
        response.end("1\n");
      });
      await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      const host = `http://clickhouse.customer.test:${port}`;
      const queryBuilder = createQueryBuilder({
        url: host,
        username: "reader",
        password: "secret",
        http_agent: createGuardedAgent(host, 2, resolving("127.0.0.1"), policy),
      } as never);

      await queryBuilder.query(compiled`SELECT 1`).catch(() => undefined);

      expect(requests).toBeGreaterThan(0);
      await queryBuilder.close?.();
    });

    it("still refuses an unlisted host on a private address outside the ranges", async () => {
      expect(await lookupAs("other.customer.test", resolving("127.0.0.1"))).toBeInstanceOf(
        BlockedAddressError,
      );
      expect(await lookupAs("other.customer.test", resolving("10.20.3.4"))).toBeNull();
      expect(() => createGuardedAgent("http://10.20.3.4:8123", 4, undefined, policy)).not.toThrow();
      expect(() => createGuardedAgent("http://10.21.3.4:8123", 4, undefined, policy)).toThrow(
        BlockedAddressError,
      );
    });

    it("never reaches link-local or metadata addresses, even through a listed host", async () => {
      for (const address of ["169.254.169.254", "169.254.170.2", "fd00:ec2::254", "fe80::1"]) {
        expect(await lookupAs("clickhouse.customer.test", resolving(address))).toBeInstanceOf(
          BlockedAddressError,
        );
      }
      // A listed host with one bad record is refused whole.
      expect(
        await lookupAs("clickhouse.customer.test", resolving("10.0.0.5", "169.254.169.254")),
      ).toBeInstanceOf(BlockedAddressError);
      expect(() => createGuardedAgent("http://169.254.169.254:8123", 4, undefined, policy)).toThrow(
        BlockedAddressError,
      );
    });
  });

  // The control for the test above: without the guard, the same client and
  // the same DNS answer do reach the server.
  it("is what makes the difference: an unguarded agent reaches the server", async () => {
    let requests = 0;
    server = createServer((_request, response) => {
      requests += 1;
      response.end("");
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const unguarded = new Agent({
      // Node asks for every address (`all: true`) when it may try more than one.
      lookup: ((
        _hostname: string,
        options: { all?: boolean },
        callback: (...args: unknown[]) => void,
      ) =>
        options.all
          ? callback(null, [{ address: "127.0.0.1", family: 4 }])
          : callback(null, "127.0.0.1", 4)) as never,
    });
    const queryBuilder = createQueryBuilder({
      url: `http://clickhouse.customer.test:${port}`,
      username: "reader",
      password: "secret",
      http_agent: unguarded,
    } as never);

    await queryBuilder.query(compiled`SELECT 1`).catch(() => undefined);

    expect(requests).toBe(1);
    await queryBuilder.close?.();
  });
});
