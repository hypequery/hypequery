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

const SQL_KEYWORDS = [
  "SELECT|DISTINCT|FROM|FINAL|SAMPLE|PREWHERE|WHERE|GROUP|BY|HAVING|ORDER|ASC|DESC|NULLS|LIMIT|OFFSET|FORMAT",
  "JOIN|LEFT|RIGHT|INNER|FULL|OUTER|CROSS|ALL|ANY|SEMI|ANTI|ASOF|ON|USING|UNION|EXCEPT|INTERSECT",
  "AND|OR|NOT|IN|IS|NULL|LIKE|ILIKE|BETWEEN|EXISTS|CASE|WHEN|THEN|ELSE|END|AS|WITH|INTERVAL|OVER|PARTITION",
  "GRANT|REVOKE|TO|CREATE|ALTER|DROP|TABLE|INSERT|INTO|VALUES|USER|ROLE|SETTINGS|PROFILE|SET|DEFAULT|READONLY|IDENTIFIED",
].join("|");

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
    ["comment", String.raw`--[^\n]*|\/\*[\s\S]*?\*\/`],
    ["string", SINGLE],
    // A quoted name is one name, whatever word is inside.
    ["property", TEMPLATE],
    ["keyword", String.raw`\b(?:${SQL_KEYWORDS})\b`],
    ["command", String.raw`\b[A-Za-z_]\w*(?=\()`],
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
