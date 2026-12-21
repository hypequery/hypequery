import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseAccessProfile } from "./access-profile";
import {
  databaseSelectionError,
  LIST_DATABASES_SQL,
  listClickHouseDatabases,
  MAX_LISTED_DATABASES,
  parseDatabaseListing,
} from "./databases";
import type { ClickHouseQuery } from "./clickhouse-query";

const queryClickHouse = vi.fn<ClickHouseQuery>();

const input = { host: "https://db.clickhouse.cloud", database: "", username: "u", password: "p" };
const row = (name: string, tables: number, current = 0) =>
  JSON.stringify({ name, tables, current });

describe("listing databases", () => {
  beforeEach(() => vi.resetAllMocks());

  it("is bounded fixed SQL that leaves out ClickHouse's own databases", () => {
    expect(LIST_DATABASES_SQL).toContain(`LIMIT ${MAX_LISTED_DATABASES + 1}`);
    expect(LIST_DATABASES_SQL).toContain("NOT is_temporary");
    expect(LIST_DATABASES_SQL).toContain(
      "d.name NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema')",
    );
    expect(LIST_DATABASES_SQL).not.toContain("{");
  });

  it("parses names, table counts and the user's current database", () => {
    const body = [row("analytics", 12, 1), row("crm", 0), row("system", 90), ""].join("\n");
    expect(parseDatabaseListing(body)).toEqual({
      databases: [
        { name: "analytics", tables: 12 },
        { name: "crm", tables: 0 },
      ],
      currentDatabase: "analytics",
      truncated: false,
    });
  });

  it("keeps names with quotes and tabs intact", () => {
    expect(parseDatabaseListing(row("we'ird\tname", 1))!.databases[0]!.name).toBe("we'ird\tname");
  });

  it("refuses an unexpected answer", () => {
    expect(parseDatabaseListing("analytics\t12\t1")).toBeNull();
    expect(parseDatabaseListing(JSON.stringify({ name: "a", tables: -1, current: 0 }))).toBeNull();
    expect(parseDatabaseListing(JSON.stringify({ tables: 1 }))).toBeNull();
  });

  it("says when there were more databases than it lists", () => {
    const body = Array.from({ length: MAX_LISTED_DATABASES + 1 }, (_, index) =>
      row(`db${String(index).padStart(3, "0")}`, 1, index === MAX_LISTED_DATABASES ? 1 : 0),
    ).join("\n");
    const listing = parseDatabaseListing(body)!;
    expect(listing.databases).toHaveLength(MAX_LISTED_DATABASES);
    expect(listing.truncated).toBe(true);
    // The current database fell past the limit: it isn't offered.
    expect(listing.currentDatabase).toBeNull();
  });

  it("queries with a small budget and the profile's read-only settings", async () => {
    vi.mocked(queryClickHouse).mockResolvedValue(row("analytics", 2, 1));
    const profile = parseAccessProfile("0\tfalse\tfalse\t0\tthrow\t4\t0\t0\t0\tthrow")!;
    const listing = await listClickHouseDatabases(input, queryClickHouse, profile);
    expect(listing.currentDatabase).toBe("analytics");
    const [connection, sql, options] = vi.mocked(queryClickHouse).mock.calls[0]!;
    expect(connection).toBe(input);
    expect(sql).toBe(LIST_DATABASES_SQL);
    expect(options.maxBytes).toBeLessThanOrEqual(64_000);
    expect(options.timeoutMs).toBeLessThanOrEqual(8_000);
    expect(options.settings?.readonly).toBe("2");
  });

  it("throws a connection error for a malformed answer", async () => {
    vi.mocked(queryClickHouse).mockResolvedValue("<html>");
    await expect(listClickHouseDatabases(input, queryClickHouse)).rejects.toThrow(
      "expected format",
    );
  });
});

describe("database selection", () => {
  it("needs at least one, at most 20, and no system database", () => {
    expect(databaseSelectionError(["analytics", "crm"])).toBeNull();
    expect(databaseSelectionError([])).toMatch(/at least one/);
    expect(databaseSelectionError(Array.from({ length: 21 }, (_, i) => `d${i}`))).toMatch(
      /at most 20/,
    );
    expect(databaseSelectionError(["analytics", "INFORMATION_SCHEMA"])).toMatch(/system database/);
  });
});
