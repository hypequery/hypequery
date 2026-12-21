import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LIST_DATABASES_SQL, parseDatabaseListing } from "./databases";

const binary = process.env.CLICKHOUSE_LOCAL_BINARY;

describe.runIf(Boolean(binary))("listing databases on real ClickHouse", () => {
  it("lists user databases with their table counts and the current one", () => {
    const directory = mkdtempSync(join(tmpdir(), "hq-databases-"));
    try {
      const body = execFileSync(
        binary!,
        [
          "local",
          "--path",
          directory,
          "--multiquery",
          "--query",
          `CREATE DATABASE analytics;
CREATE DATABASE crm;
CREATE DATABASE empty;
CREATE TABLE analytics.events (id UInt64) ENGINE = MergeTree ORDER BY id;
CREATE TABLE analytics.users (id UInt64) ENGINE = MergeTree ORDER BY id;
CREATE TABLE crm.accounts (id UInt64) ENGINE = MergeTree ORDER BY id;
CREATE VIEW crm.active AS SELECT id FROM crm.accounts;
USE analytics;
${LIST_DATABASES_SQL}`,
        ],
        { encoding: "utf8", timeout: 20_000 },
      );
      const listing = parseDatabaseListing(body)!;
      const byName = Object.fromEntries(listing.databases.map((item) => [item.name, item.tables]));
      expect(byName).toMatchObject({ analytics: 2, crm: 2, empty: 0 });
      expect(Object.keys(byName)).not.toContain("system");
      expect(Object.keys(byName)).not.toContain("INFORMATION_SCHEMA");
      expect(Object.keys(byName)).not.toContain("information_schema");
      expect(listing.currentDatabase).toBe("analytics");
      expect(listing.truncated).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
