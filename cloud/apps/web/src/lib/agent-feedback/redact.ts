/**
 * Strips secret-shaped strings, email addresses and literal filter values
 * from agent feedback before it is stored (plans/agent-surface.md
 * "Feedback"). A report is written by a model that may have pasted a token, a
 * connection string or a customer's filter values into it; none of those may
 * reach the table, the digest or a founder's inbox.
 *
 * It works on shapes, so it is not a promise: customer data in plain prose
 * or in a SQL literal that isn't an email address is stored as written.
 *
 * Patterns run in order, so the broad ones (a whole DSN, a `Bearer` header)
 * are replaced before the narrow ones could leave half of them behind. Each
 * replacement names what was removed, so a reader still sees the report's
 * shape.
 */

type Rule =
  | { readonly kind: string; readonly pattern: RegExp; readonly keep?: number }
  | { readonly kind: string; readonly replace: (text: string, marker: string) => string };

/** Where the quoted string opening at `start` ends; an unclosed one runs to the end of its line. */
function stringEnd(text: string, start: number): number {
  const quote = text[start];
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] === "\\") index += 1;
    else if (text[index] === quote) return index + 1;
    else if (text[index] === "\n") return index;
  }
  return text.length;
}

/**
 * Where the literal at `start` ends: a string, a number, a boolean, or an
 * array or object with whatever it nests. `start` itself when there is none;
 * the end of the text for an array or object that never closes.
 */
function literalEnd(text: string, start: number): number {
  const first = text[start];
  if (first === '"' || first === "'" || first === "`") return stringEnd(text, start);
  if (first !== "[" && first !== "{") {
    const scalar = /-?\d+(?:\.\d+)?|true|false/y;
    scalar.lastIndex = start;
    return scalar.test(text) ? scalar.lastIndex : start;
  }
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"' || character === "'" || character === "`") {
      index = stringEnd(text, index) - 1;
    } else if (character === "[" || character === "{") {
      depth += 1;
    } else if (character === "]" || character === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return text.length;
}

/** Replaces the literal after every `value:` / `values:` key, quoted or not. */
function redactFilterValues(text: string, marker: string): string {
  const key = /["']?\bvalues?\b["']?\s*:\s*/g;
  let result = "";
  let copied = 0;
  for (let match = key.exec(text); match; match = key.exec(text)) {
    const start = match.index + match[0].length;
    const end = literalEnd(text, start);
    if (end === start) continue;
    result += text.slice(copied, start) + marker;
    copied = end;
    key.lastIndex = end;
  }
  return result + text.slice(copied);
}

const RULES: readonly Rule[] = [
  // Private keys pasted whole.
  {
    kind: "private-key",
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  },
  // URLs and DSNs with credentials: clickhouse://user:pass@host, https://u:p@host, postgres://…
  // The password runs to the last `@` of the URL, since a pasted one may hold
  // `/` or `@` unencoded; `host:8443/…` is a port, not a password.
  {
    kind: "credentials",
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:"'`]*:(?!\d{1,5}[/?#])[^\s"'`]*@/gi,
    keep: 1,
  },
  // Authorization headers and bearer tokens, whatever the token looks like. A
  // token has a digit or symbol in it, so "bearer authentication" is prose.
  {
    kind: "token",
    pattern: /\b(Bearer\s+|Basic\s+)(?=[A-Za-z0-9._~+/=-]*[0-9._~+/=-])[A-Za-z0-9._~+/=-]{8,}/gi,
    keep: 1,
  },
  // hypequery's own tokens: hqmt_v1_, hqemb_v1_, hqmcu_, hqmcp_, hqdp_v1_, hqgw_v1_, hqcl_, …
  {
    kind: "hypequery-token",
    pattern: /\bhq(?:mt|emb|mc[a-z]|dp|gw|cl|ac)_(?:v\d+_)?[A-Za-z0-9_-]{6,}/g,
  },
  // JSON Web Tokens (customer-issued and app-minted).
  {
    kind: "jwt",
    pattern: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{0,}/g,
  },
  // Common third-party keys: Anthropic/OpenAI, Resend, Stripe, GitHub, Slack, AWS, Google.
  {
    kind: "api-key",
    pattern:
      /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|re_[A-Za-z0-9_]{16,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})/g,
  },
  // key=value and "key": "value" pairs whose key names a secret.
  {
    kind: "secret",
    pattern:
      /\b((?:password|passwd|pwd|secret|client_secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|private[_-]?key|credential)s?["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&"'}]+)/gi,
    keep: 1,
  },
  // Literal filter values a query carried: `"value": …`, `values: […]`, nested or not,
  // in pasted JSON or JavaScript.
  { kind: "filter-value", replace: redactFilterValues },
  // Email addresses, wherever they are: a SQL literal, an error message, prose.
  // The last label is letters, so `package@1.2.3` stays.
  {
    kind: "email",
    pattern: /\b[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b/g,
  },
  // Long opaque strings (40+ characters mixing letters and digits) are almost always a secret.
  {
    kind: "secret",
    pattern: /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{40,}={0,2}/g,
  },
];

/** Replaces every secret-shaped substring of `text` with `[redacted:<kind>]`. */
export function redactSecrets(text: string): string {
  let result = text;
  for (const rule of RULES) {
    const marker = `[redacted:${rule.kind}]`;
    result =
      "replace" in rule
        ? rule.replace(result, marker)
        : result.replace(rule.pattern, (...match: string[]) => {
            const prefix = rule.keep ? (match[rule.keep] ?? "") : "";
            return `${prefix}${marker}`;
          });
  }
  return result;
}

/** `redactSecrets` for an optional field; empty after trimming is absent. */
export function redactOptional(text: string | null | undefined): string | null {
  if (text == null) return null;
  const trimmed = text.trim();
  return trimmed ? redactSecrets(trimmed) : null;
}
