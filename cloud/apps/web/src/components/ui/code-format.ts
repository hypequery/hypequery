import type { CodeLanguage } from "@hypequery/embed/internal/ui";
import { clickhouse, formatDialect } from "sql-formatter";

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
