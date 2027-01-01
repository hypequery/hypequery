import { describe, expect, it } from "vitest";

import { formatCode, inferCodeLanguage } from "./code-format";

describe("inferCodeLanguage", () => {
  it.each([
    ["Terminal", "$ ", "shell"],
    ["analytics/cloud.ts", undefined, "typescript"],
    ["analytics/cloud.py", undefined, "python"],
    [".github/workflows/deploy.yml", undefined, "yaml"],
    ["MCP server URL", undefined, "plain"],
  ] as const)("%s → %s", (label, prefix, expected) => {
    expect(inferCodeLanguage(label, prefix)).toBe(expected);
  });
  it.each([
    ["curl -X POST 'https://x.test/a'", "shell"],
    ["GRANT SELECT ON db.* TO user", "sql"],
    ['// src/a.tsx\n"use client";', "typescript"],
    ["type EventsResponse = { data: string[] };", "typescript"],
    ['{ "mcpServers": {} }', "json"],
    ["https://acme.hypequery.app/mcp", "plain"],
  ] as const)("names no file: %s → %s", (code, expected) => {
    expect(inferCodeLanguage("Try it", undefined, code)).toBe(expected);
  });
});

describe("formatCode", () => {
  // The file's first sql-formatter call builds its ClickHouse grammar: about a
  // second alone, past the default 5 s when the whole suite runs in parallel.
  it("lays out one-line SQL clause by clause, as ClickHouse writes it", () => {
    const sql =
      "SELECT toString(sum(b.`amount`)) AS value FROM (SELECT * FROM `orders` WHERE `tenant_id` = CAST('acme', 'String')) AS b ALL LEFT JOIN `customers` AS t ON b.`customer_id` = t.`id` FORMAT JSONEachRow";
    const formatted = formatCode(sql, "sql");
    expect(formatted.split("\n").length).toBeGreaterThan(5);
    expect(formatted).toMatch(/^SELECT\n/);
    expect(formatted).toContain("ALL LEFT JOIN");
    // Nothing but whitespace changes.
    expect(formatted.replace(/\s+/g, "")).toBe(sql.replace(/\s+/g, ""));
  }, 20_000);
  it("pretty-prints one-line JSON, and leaves what is already laid out or doesn't parse", () => {
    expect(formatCode('{"a":1}', "json")).toBe('{\n  "a": 1\n}');
    expect(formatCode("SELECT\n  1", "sql")).toBe("SELECT\n  1");
    expect(formatCode("{not json", "json")).toBe("{not json");
  });
});
