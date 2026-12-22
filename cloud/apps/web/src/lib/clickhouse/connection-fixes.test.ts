import { beforeEach, describe, expect, it, vi } from "vitest";
import { configuredEgressAddresses, connectionFixes } from "./connection-fixes";

const input = { host: "https://db.clickhouse.cloud" };

describe("connection fixes", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });
  it("uses only configured IPs for copyable allowlist guidance", () => {
    expect(configuredEgressAddresses("1.2.3.4,garbage,1.2.3.4,2001:db8::1")).toEqual([
      "1.2.3.4",
      "2001:db8::1",
    ]);
    vi.stubEnv("CLICKHOUSE_EGRESS_IPS", "");
    expect(
      connectionFixes(input.host).find((fix) => fix.title.includes("allowlist"))?.copy,
    ).toBeUndefined();
    vi.stubEnv("CLICKHOUSE_EGRESS_IPS", "1.2.3.4");
    expect(connectionFixes(input.host).find((fix) => fix.title.includes("allowlist"))?.copy).toBe(
      "1.2.3.4",
    );
  });
  it("offers the app HTTPS port without reflecting URL credentials or query secrets", () => {
    const fixes = connectionFixes("https://user:password@db.clickhouse.cloud:9000/?token=secret");
    expect(fixes[0]!.copy).toBe("https://db.clickhouse.cloud:8443/");
    expect(fixes.map((fix) => fix.copy).join()).not.toMatch(/password|secret/);
    expect(connectionFixes("https://self-hosted.example:8123")[0]!.title).toBe(
      "Check the network allowlist",
    );
  });
});
