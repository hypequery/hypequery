import { describe, expect, it } from "vitest";

import { tokenizeCode, type CodeLanguage } from "./code-tokens";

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

  it("colours a query's clauses, functions, quoted names and numbers", () => {
    expect(
      kinds(
        "SELECT COUNT(DISTINCT id) AS `order by`\nGROUP BY day\nORDER BY day ASC\nLIMIT 12",
        "sql",
      ),
    ).toEqual([
      ["keyword", "SELECT"],
      ["command", "COUNT"],
      ["keyword", "DISTINCT"],
      ["keyword", "AS"],
      ["property", "`order by`"],
      ["keyword", "GROUP"],
      ["keyword", "BY"],
      ["keyword", "ORDER"],
      ["keyword", "BY"],
      ["keyword", "ASC"],
      ["keyword", "LIMIT"],
      ["number", "12"],
    ]);
  });
});
