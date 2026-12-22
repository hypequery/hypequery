import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseAccessProfile } from "./access-profile";
import {
  checkConnectionCapabilities,
  checkGrantSql,
  quoteClickHouseIdentifier,
} from "./connection-capabilities";
import type { ClickHouseQuery } from "./clickhouse-query";
const queryClickHouse = vi.fn<ClickHouseQuery>();
const input = {
  host: "https://db.clickhouse.cloud",
  database: "analytics",
  username: "reader",
  password: "secret",
};
const profile = parseAccessProfile("0\tfalse\tfalse\t0\tthrow\t4\t0\t0\t0\tthrow")!;

describe("connection capabilities", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  it("checks effective grants without reading any table contents or query history", async () => {
    vi.mocked(queryClickHouse).mockResolvedValue("1\n");
    const report = await checkConnectionCapabilities(input, queryClickHouse, profile);
    expect(report.map((item) => item.status)).toEqual([
      "available",
      "available",
      "available",
      "available",
      "not-requested",
    ]);
    expect(queryClickHouse).toHaveBeenCalledTimes(4);
    for (const [connection, sql, options] of vi.mocked(queryClickHouse).mock.calls) {
      expect(connection).toBe(input);
      expect(sql).toMatch(/^CHECK GRANT SELECT ON /);
      // ClickHouse rejects FORMAT on CHECK GRANT, which made every probe report "unknown".
      expect(sql).not.toMatch(/\bFORMAT\b/i);
      expect(sql).not.toContain("query_log");
      expect(options.settings?.readonly).toBe("2");
      expect(options.deadlineMs).toBeGreaterThan(Date.now());
    }
  });
  it("only probes the optional query-log grant after explicit opt-in", async () => {
    vi.mocked(queryClickHouse).mockResolvedValue("0\n");
    const report = await checkConnectionCapabilities(
      input,
      queryClickHouse,
      { ...profile, readonly: 1 },
      { includeQueryLog: true },
    );
    expect(report[4]).toMatchObject({
      status: "missing",
      fix: "GRANT SELECT ON system.query_log TO `reader`;",
    });
    expect(report[4]!.disabledChecks.join()).toContain("not enabled");
    expect(vi.mocked(queryClickHouse).mock.calls[4]![1]).toBe(
      "CHECK GRANT SELECT ON system.query_log",
    );
    expect(vi.mocked(queryClickHouse).mock.calls[4]![2].settings).toBeUndefined();
  });
  it("distinguishes unsupported/failed probes from missing grants", async () => {
    vi.mocked(queryClickHouse)
      .mockRejectedValueOnce(new Error("server private response"))
      .mockResolvedValueOnce("oops")
      .mockResolvedValue("0");
    const report = await checkConnectionCapabilities(input, queryClickHouse, profile);
    expect(report.map((item) => item.status)).toEqual([
      "unknown",
      "unknown",
      "missing",
      "missing",
      "not-requested",
    ]);
    expect(JSON.stringify(report)).not.toContain("server private response");
    expect(report[2]!.disabledChecks.join()).toContain("Last-write");
    expect(report[3]!.disabledChecks.join()).toContain("table-specific grants");
  });
  it("quotes database and username so backslashes cannot escape a closing delimiter", async () => {
    vi.mocked(queryClickHouse).mockResolvedValue("0");
    const database = "data\\`; DROP TABLE x; --";
    const username = "user\\`name";
    const report = await checkConnectionCapabilities(
      { ...input, database, username },
      queryClickHouse,
      profile,
    );
    expect(quoteClickHouseIdentifier("x\\`y")).toBe("`x\\\\\\`y`");
    expect(report[3]!.fix).toBe(
      `GRANT SELECT ON ${quoteClickHouseIdentifier(database)}.* TO ${quoteClickHouseIdentifier(username)};`,
    );
    expect(vi.mocked(queryClickHouse).mock.calls[3]![1]).toBe(
      `CHECK GRANT SELECT ON ${quoteClickHouseIdentifier(database)}.*`,
    );
  });
  it("checks SELECT once per allowed database, default first", async () => {
    vi.mocked(queryClickHouse).mockResolvedValue("1");
    const report = await checkConnectionCapabilities(
      { ...input, databases: ["crm", "analytics", "billing"] },
      queryClickHouse,
      profile,
    );
    const databases = report.filter((item) => item.id === "database");
    expect(databases.map((item) => item.target)).toEqual([
      "`analytics`.*",
      "`crm`.*",
      "`billing`.*",
    ]);
    expect(databases[1]!.disabledChecks.join()).toContain("verification in crm");
    expect(databases[1]!.fix).toBe("GRANT SELECT ON `crm`.* TO `reader`;");
    expect(vi.mocked(queryClickHouse).mock.calls.map((call) => call[1])).toContain(
      "CHECK GRANT SELECT ON `billing`.*",
    );
    expect(report.at(-1)!.id).toBe("query-log");
  });
  it("keeps the single-database report unchanged when only the default is listed", async () => {
    vi.mocked(queryClickHouse).mockResolvedValue("1");
    const bare = await checkConnectionCapabilities(input, queryClickHouse, profile);
    const listed = await checkConnectionCapabilities(
      { ...input, databases: ["analytics"] },
      queryClickHouse,
      profile,
    );
    expect(JSON.stringify(listed)).toBe(JSON.stringify(bare));
    expect(bare[3]!.disabledChecks).toEqual([
      "Database-wide profiling, grain and measure verification (table-specific grants may still allow selected tables)",
    ]);
  });
  it("checks no database grant before a database is chosen", async () => {
    vi.mocked(queryClickHouse).mockResolvedValue("1");
    const report = await checkConnectionCapabilities(
      { ...input, database: "" },
      queryClickHouse,
      profile,
    );
    expect(report.map((item) => item.id)).toEqual(["tables", "columns", "parts", "query-log"]);
  });
  it("builds CHECK GRANT without a FORMAT clause", () => {
    expect(checkGrantSql("system.tables")).toBe("CHECK GRANT SELECT ON system.tables");
    expect(vi.mocked(queryClickHouse)).not.toHaveBeenCalled();
  });
});
