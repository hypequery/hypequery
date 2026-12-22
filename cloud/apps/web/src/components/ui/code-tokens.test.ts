import { describe, expect, it } from "vitest";

import { formatCode, inferCodeLanguage, tokenizeCode, type CodeLanguage } from "./code-tokens";

const kinds = (code: string, language: CodeLanguage) =>
  tokenizeCode(code, language)
    .filter((token) => token.kind)
    .map((token) => [token.kind, token.text]);

describe("tokenizeCode", () => {
  it.each<[CodeLanguage, string]>([
    ["shell", `curl -X POST 'https://x.test/a' \\\n  -H "Authorization: Bearer $KEY" # note`],
    ["typescript", "import { a } from './b.js';\n// hi\nexport const c = d({ e: [], f: 1 });"],
    ["python", 'import shutil\n# note\nx = f"{a}" if b else None  # tail\n'],
    ["json", '{"mcpServers": {"x": {"url": "https://x.test", "on": true}}}'],
    ["yaml", "on:\n  push:\n    branches: [main] # ci\nenv:\n  KEY: ${{ secrets.KEY }}"],
    ["sql", "ALTER USER 'ro' SETTINGS readonly = 1; -- fix"],
    ["plain", "import this from prose"],
  ])("keeps %s text intact", (language, code) => {
    expect(
      tokenizeCode(code, language)
        .map((token) => token.text)
        .join(""),
    ).toBe(code);
  });

  it("colours shell commands, flags, strings and variables", () => {
    expect(kinds(`npx hypequery deploy --env prod`, "shell")).toEqual([
      ["command", "npx"],
      ["flag", "--env"],
    ]);
    expect(kinds(`curl -H "Bearer $KEY" \\\n  -d '{}'`, "shell")).toEqual([
      ["command", "curl"],
      ["flag", "-H"],
      ["string", '"Bearer $KEY"'],
      ["flag", "-d"],
      ["string", "'{}'"],
    ]);
  });

  it("does not treat a URL's slashes as a TypeScript comment inside a string", () => {
    expect(kinds(`const u = "https://x.test";`, "typescript")).toEqual([
      ["keyword", "const"],
      ["string", '"https://x.test"'],
    ]);
  });

  it("colours Python keywords, f-strings and comments, but not a # inside a string", () => {
    expect(kinds(`print(f"Wrote {BUNDLE}")  # done\nreturn None`, "python")).toEqual([
      ["string", 'f"Wrote {BUNDLE}"'],
      ["comment", "# done"],
      ["keyword", "return"],
      ["keyword", "None"],
    ]);
    expect(kinds(`x = "a # b"`, "python")).toEqual([["string", '"a # b"']]);
  });

  it("colours JSON keys separately from values", () => {
    expect(kinds(`{"url": "x"}`, "json")).toEqual([
      ["property", '"url"'],
      ["string", '"x"'],
    ]);
  });

  it("leaves plain text uncoloured", () => {
    expect(kinds("import from new", "plain")).toEqual([]);
  });
});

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
