import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { checkGrantSql, quoteClickHouseIdentifier } from "./connection-capabilities";

const binary = process.env.CLICKHOUSE_LOCAL_BINARY;

function query(sql: string) {
  return execFileSync(binary!, ["local", "--readonly", "2", "--query", sql], {
    encoding: "utf8",
    timeout: 20_000,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

describe.runIf(Boolean(binary))("CHECK GRANT on real ClickHouse", () => {
  it("parses and answers 1 for each probed target", () => {
    for (const target of [
      "system.tables",
      "system.columns",
      "system.parts",
      `${quoteClickHouseIdentifier("default")}.*`,
    ])
      expect(query(checkGrantSql(target)).trim()).toBe("1");
  });
});
