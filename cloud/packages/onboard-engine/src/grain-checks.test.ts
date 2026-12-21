import { describe, expect, it } from "vitest";
import { runGrainChecks } from "./grain-checks";
import type { DiscoveredSchema, DiscoveredTable } from "./introspection";

const columns = (...names: string[]) =>
  names.map((name) => ({ name, supported: true, comment: "", type: "UInt64" }));

// Outside the connection's default database a table's key is `database.name`
// (decision 0018). The checks quote it like any other source.
const versioned: DiscoveredTable = {
  name: "hq_retail.users",
  comment: "",
  supported: true,
  engine: "ReplacingMergeTree",
  engineMetadata: { family: "ReplacingMergeTree", versionColumn: "version" },
  sortingKey: "id",
  columns: columns("id", "version"),
};
const events: DiscoveredTable = {
  name: "hq_retail.events",
  comment: "",
  supported: true,
  engine: "MergeTree",
  engineMetadata: { family: "MergeTree" },
  sortingKey: "event_id",
  columns: columns("event_id", "amount"),
};
const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [versioned, events],
};

describe("grain checks on a table outside the default database", () => {
  it("runs G2, G3 and M6 against the qualified table", async () => {
    const sql: string[] = [];
    const results = await runGrainChecks(schema, [versioned.name, events.name], async (text) => {
      sql.push(text);
      throw new Error("no server in this test");
    });

    for (const id of ["G2", "G3", "M6"]) {
      const result = results.find((item) => item.id === id);
      expect(result?.reason).not.toBe("Unsupported table.");
    }
    expect(sql.some((text) => text.includes("FROM `hq_retail`.`users`"))).toBe(true);
    expect(sql.some((text) => text.includes("FROM `hq_retail`.`events`"))).toBe(true);
  });

  it("still refuses a source that is not a safe identifier", async () => {
    const unsafe = { ...versioned, name: "hq_retail.users; DROP" };
    const sql: string[] = [];
    const results = await runGrainChecks(
      { ...schema, tables: [unsafe] },
      [unsafe.name],
      async (text) => {
        sql.push(text);
        return "";
      },
    );
    expect(results.every((item) => item.reason === "Unsupported table.")).toBe(true);
    expect(sql).toEqual([]);
  });
});
