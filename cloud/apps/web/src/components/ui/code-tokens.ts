import { clickhouse, formatDialect } from "sql-formatter";

/**
 * A small syntax colourer for copyable snippets (commands, short TypeScript,
 * JSON, YAML, SQL). It only splits text into coloured spans; the output joined
 * back together is always exactly the input, so copying is unaffected.
 */
export type CodeLanguage = "shell" | "typescript" | "python" | "json" | "yaml" | "sql" | "plain";

export type CodeTokenKind =
  "comment" | "string" | "keyword" | "number" | "command" | "flag" | "variable" | "property";

export type CodeToken = { text: string; kind?: CodeTokenKind };

const SINGLE = String.raw`'(?:\\.|[^'\\\n])*'`;
const DOUBLE = String.raw`"(?:\\.|[^"\\\n])*"`;
const TEMPLATE = String.raw`\`(?:\\.|[^\`\\])*\``;
const NUMBER = String.raw`\b\d+(?:\.\d+)?\b`;

/** Ordered rules: at any position the first rule that matches wins. */
const RULES: Record<Exclude<CodeLanguage, "plain">, [CodeTokenKind, string][]> = {
  shell: [
    ["comment", String.raw`(?<=^|\s)#[^\n]*`],
    ["string", `${SINGLE}|${DOUBLE}`],
    ["variable", String.raw`\$\{?[A-Za-z_]\w*\}?`],
    ["flag", String.raw`(?<=^|\s)--?[A-Za-z][\w-]*`],
    ["command", String.raw`(?<=^[ \t]*)[\w./@-]+`],
  ],
  typescript: [
    ["comment", String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`],
    ["string", `${SINGLE}|${DOUBLE}|${TEMPLATE}`],
    [
      "keyword",
      String.raw`\b(?:import|from|export|default|const|let|var|function|return|await|async|new|if|else|type|interface|as|true|false|null|undefined)\b`,
    ],
    ["property", String.raw`\b[A-Za-z_$][\w$]*(?=\??:\s)`],
    ["number", NUMBER],
  ],
  python: [
    ["comment", String.raw`#[^\n]*`],
    ["string", String.raw`(?<!\w)[rRbBuUfF]{0,2}(?:'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*")`],
    [
      "keyword",
      String.raw`\b(?:import|from|def|return|if|elif|else|for|while|in|not|and|or|is|as|with|class|lambda|try|except|finally|raise|pass|yield|async|await|None|True|False)\b`,
    ],
    ["number", NUMBER],
  ],
  json: [
    ["property", `${DOUBLE}(?=\\s*:)`],
    ["string", DOUBLE],
    ["keyword", String.raw`\b(?:true|false|null)\b`],
    ["number", NUMBER],
  ],
  yaml: [
    ["comment", String.raw`(?<=^|\s)#[^\n]*`],
    ["variable", String.raw`\$\{\{[^}\n]*\}\}`],
    ["string", `${SINGLE}|${DOUBLE}`],
    ["property", String.raw`(?<=^[ \t]*(?:- )?)[\w./-]+(?=:(?:\s|$))`],
    ["keyword", String.raw`\b(?:true|false|null)\b`],
  ],
  sql: [
    ["comment", String.raw`--[^\n]*`],
    ["string", SINGLE],
    [
      "keyword",
      String.raw`\b(?:SELECT|FROM|WHERE|AND|OR|NOT|AS|ON|TO|GRANT|REVOKE|CREATE|ALTER|DROP|USER|ROLE|SETTINGS|PROFILE|SET|DEFAULT|READONLY|IDENTIFIED|BY|WITH|IN|IS|NULL)\b`,
    ],
    ["number", NUMBER],
  ],
};

const COMPILED = new Map<CodeLanguage, { pattern: RegExp; kinds: CodeTokenKind[] }>();

function compiled(language: Exclude<CodeLanguage, "plain">) {
  let entry = COMPILED.get(language);
  if (!entry) {
    const rules = RULES[language];
    entry = {
      pattern: new RegExp(
        rules.map(([, source]) => `(${source})`).join("|"),
        language === "sql" ? "gim" : "gm",
      ),
      kinds: rules.map(([kind]) => kind),
    };
    COMPILED.set(language, entry);
  }
  return entry;
}

export function tokenizeCode(code: string, language: CodeLanguage): CodeToken[] {
  if (language === "plain" || !code) return code ? [{ text: code }] : [];
  const { pattern, kinds } = compiled(language);
  const tokens: CodeToken[] = [];
  let last = 0;
  for (const match of code.matchAll(pattern)) {
    const text = match[0];
    if (!text) continue;
    const index = match.index;
    if (index > last) tokens.push({ text: code.slice(last, index) });
    const group = match.findIndex((value, i) => i > 0 && value !== undefined);
    tokens.push({ text, kind: kinds[group - 1] });
    last = index + text.length;
  }
  if (last < code.length) tokens.push({ text: code.slice(last) });
  return tokens;
}

/** Picks a language from the block's label when the caller does not name one. */
export function inferCodeLanguage(label: string, prefix?: string, code = ""): CodeLanguage {
  if (prefix?.trim() === "$") return "shell";
  if (/\.(?:[cm]?[jt]sx?)$/i.test(label)) return "typescript";
  if (/\.py$/i.test(label)) return "python";
  if (/\.ya?ml$/i.test(label)) return "yaml";
  if (/\.json$/i.test(label)) return "json";
  if (/\.sql$/i.test(label)) return "sql";
  return languageOfCode(code);
}

/** A label that names no file: what the code itself starts with. */
function languageOfCode(code: string): CodeLanguage {
  const start = code.trimStart();
  if (/^(?:curl|npm|npx|pnpm|yarn|pip|uv|hypequery|export [A-Z_]+=)\b/.test(start)) return "shell";
  if (/^(?:GRANT|REVOKE|CREATE|ALTER|SELECT|SET)\b/i.test(start)) return "sql";
  if (
    /^(?:import|export|const|let|async|function|type|interface|declare)\b|^"use client"|^\/\/ /.test(
      start,
    )
  )
    return "typescript";
  if (/^[{[]/.test(start)) {
    try {
      JSON.parse(start);
      return "json";
    } catch {
      /* not JSON */
    }
  }
  return "plain";
}

/**
 * Code as it should be read: JSON pretty-printed and SQL laid out clause by
 * clause (ClickHouse's dialect) when it arrives on one line. Anything else is
 * shown as written, and so is a value that doesn't parse.
 */
export function formatCode(code: string, language: CodeLanguage): string {
  if (code.includes("\n")) return code;
  try {
    if (language === "json") return JSON.stringify(JSON.parse(code), null, 2);
    if (language === "sql")
      return (
        formatDialect(code, { dialect: clickhouse, tabWidth: 2, keywordCase: "preserve" })
          // The formatter ends a line on a join's strictness (ALL LEFT JOIN); keep it with its join.
          .replace(
            / (ALL|ANY|SEMI|ANTI|ASOF)\n(\s*)((?:LEFT|RIGHT|INNER|FULL|CROSS)\b[^\n]*?JOIN)/g,
            "\n$2$1 $3",
          )
      );
  } catch {
    /* Shown as written. */
  }
  return code;
}
