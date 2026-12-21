import { describe, expect, it } from "vitest";

import {
  clickHouseNetworkPolicy,
  isBlockedNetworkAddress,
  isNeverAllowedNetworkAddress,
  PUBLIC_ONLY_NETWORK_POLICY,
} from "./network.js";

const METADATA = [
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "fd00:ec2::254",
  "fe80::1",
  "0.0.0.0",
  "::",
];

describe("ClickHouse network policy (decision 0034 §7)", () => {
  it("is public-only with no allowlist, as our hosted deployment is", () => {
    const policy = clickHouseNetworkPolicy({});
    expect(policy).toBe(PUBLIC_ONLY_NETWORK_POLICY);
    expect(policy.opensPrivateAddresses).toBe(false);
    expect(policy.permits("clickhouse.example.com", "1.1.1.1")).toBe(true);
    for (const address of ["10.0.0.5", "127.0.0.1", "192.168.1.2", "fd12::1", ...METADATA]) {
      expect(policy.permits("clickhouse.example.com", address)).toBe(false);
    }
  });

  it("lets a listed host resolve to a private address, and no other host", () => {
    const policy = clickHouseNetworkPolicy({
      HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS: "clickhouse, ClickHouse.Internal.example.com.",
    });
    expect(policy.opensPrivateAddresses).toBe(true);
    expect(policy.permits("clickhouse", "172.18.0.4")).toBe(true);
    expect(policy.permits("CLICKHOUSE.internal.example.com", "10.1.2.3")).toBe(true);
    expect(policy.permits("clickhouse", "127.0.0.1")).toBe(true);
    expect(policy.permits("clickhouse", "::1")).toBe(true);
    expect(policy.permits("other.internal.example.com", "10.1.2.3")).toBe(false);
    expect(policy.permits("evil-clickhouse", "172.18.0.4")).toBe(false);
    expect(policy.permits("other.example.com", "1.1.1.1")).toBe(true);
  });

  it("lets any host land inside a listed range, and nowhere else private", () => {
    const policy = clickHouseNetworkPolicy({
      HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES: "10.20.0.0/16, 192.168.1.10, fd12:3456::/32",
    });
    expect(policy.permits("db.example.com", "10.20.4.4")).toBe(true);
    expect(policy.permits("db.example.com", "::ffff:10.20.4.4")).toBe(true);
    expect(policy.permits("10.20.4.4", "10.20.4.4")).toBe(true);
    expect(policy.permits("db.example.com", "192.168.1.10")).toBe(true);
    expect(policy.permits("db.example.com", "fd12:3456::9")).toBe(true);
    expect(policy.permits("db.example.com", "10.21.0.1")).toBe(false);
    expect(policy.permits("db.example.com", "192.168.1.11")).toBe(false);
  });

  it("never opens link-local or metadata addresses, whatever is listed", () => {
    const policy = clickHouseNetworkPolicy({
      HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS: "metadata.google.internal,169.254.169.254",
      HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES:
        "0.0.0.0/0, ::/0, 100.64.0.0/10, 169.254.0.0/16, fd00:ec2::/32",
    });
    for (const address of [
      ...METADATA,
      "::ffff:169.254.169.254",
      "64:ff9b::a9fe:a9fe",
      "64:ff9b:1::a9fe:a9fe",
      "::ffff:0:a9fe:a9fe",
      "2002:a9fe:a9fe::1",
      "2001:0:4136:e378:8000:63bf:5601:5601",
      "::169.254.169.254",
      "224.0.0.1",
      "not-an-address",
    ]) {
      expect(policy.permits("metadata.google.internal", address)).toBe(false);
      expect(policy.permits(address, address)).toBe(false);
      expect(isNeverAllowedNetworkAddress(address)).toBe(true);
    }
    // The rest of what the operator opened is open.
    expect(policy.permits("db", "10.0.0.5")).toBe(true);
    expect(policy.permits("db", "fd00:ec2::1")).toBe(true);
    expect(policy.permits("db", "100.100.100.201")).toBe(true);
  });

  it("is refused on our hosted deployment", () => {
    for (const allowlist of [
      { HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS: "clickhouse" },
      { HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES: "10.0.0.0/8" },
    ]) {
      expect(() => clickHouseNetworkPolicy({ ...allowlist, HYPEQUERY_CLOUD_REGION: "eu" })).toThrow(
        /are for self-hosted instances/,
      );
    }
    expect(clickHouseNetworkPolicy({ HYPEQUERY_CLOUD_REGION: "eu" })).toBe(
      PUBLIC_ONLY_NETWORK_POLICY,
    );
  });

  it("refuses a malformed allowlist at startup", () => {
    for (const hosts of ["https://clickhouse", "clickhouse:8123", "click house", "*.internal"]) {
      expect(() => clickHouseNetworkPolicy({ HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS: hosts })).toThrow(
        /HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS must list hostnames/,
      );
    }
    for (const ranges of [
      "10.0.0.0/33",
      "10.0.0.0/8/8",
      "clickhouse",
      "10.0.0.0/-1",
      "fd00::/129",
    ]) {
      expect(() =>
        clickHouseNetworkPolicy({ HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES: ranges }),
      ).toThrow(/HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES must list/);
    }
    expect(() =>
      clickHouseNetworkPolicy({
        HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS: Array.from({ length: 65 }, (_, i) => `h${i}`).join(","),
      }),
    ).toThrow(/at most 64/);
  });

  it("leaves the public-only rule as it was", () => {
    expect(isBlockedNetworkAddress("10.0.0.1")).toBe(true);
    expect(isBlockedNetworkAddress("1.1.1.1")).toBe(false);
  });
});
