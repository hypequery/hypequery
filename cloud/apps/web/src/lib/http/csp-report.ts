/** One CSP violation, reduced to what's safe to log: no query strings, fragments or userinfo. */
export type CspViolation = {
  readonly directive: string;
  readonly blocked: string;
  readonly documentPath: string;
  readonly source?: string;
  readonly line?: number;
  readonly disposition: "enforce" | "report";
};

/** Reports kept from one request; browsers batch, attackers can too. */
const MAX_VIOLATIONS = 10;
/** Directive names: lowercase words and hyphens (`script-src-elem`). */
const DIRECTIVE = /^[a-z]+(?:-[a-z]+){0,3}$/;
/** What browsers report in place of a URL for content that has none. */
const BLOCKED_KEYWORDS = new Set([
  "inline",
  "eval",
  "wasm-eval",
  "self",
  "trusted-types-policy",
  "trusted-types-sink",
]);

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.length <= max ? value : undefined;

/**
 * An http(s) URL's origin, or origin and path, without its query, fragment
 * or userinfo, which can carry tokens; any other scheme as just the scheme
 * (`data:`, `chrome-extension:`). Unparseable values give nothing.
 */
function safeUrl(value: unknown, keep: "origin" | "path"): string | undefined {
  const raw = text(value, 4_000);
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return url.protocol;
  return keep === "origin" ? url.origin : `${url.origin}${url.pathname}`.slice(0, 300);
}

function violation(fields: {
  directive: unknown;
  blocked: unknown;
  document: unknown;
  source: unknown;
  line: unknown;
  disposition: unknown;
}): CspViolation | null {
  const directive = text(fields.directive, 40);
  const document = safeUrl(fields.document, "path");
  if (!directive || !DIRECTIVE.test(directive) || !document) return null;
  const blockedKeyword = text(fields.blocked, 32);
  const source = safeUrl(fields.source, "path");
  return {
    directive,
    blocked:
      blockedKeyword && BLOCKED_KEYWORDS.has(blockedKeyword)
        ? blockedKeyword
        : (safeUrl(fields.blocked, "origin") ?? "unknown"),
    documentPath: document.includes("://")
      ? document.replace(/^https?:\/\/[^/]+/, "") || "/"
      : document,
    ...(source ? { source } : {}),
    ...(typeof fields.line === "number" && Number.isInteger(fields.line) && fields.line >= 0
      ? { line: fields.line }
      : {}),
    disposition: fields.disposition === "enforce" ? "enforce" : "report",
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Violations from a browser's report: the Reporting API's
 * `application/reports+json` array, or the older `application/csp-report`
 * object. Malformed entries are skipped; anything else gives none.
 */
export function parseCspReports(body: string): CspViolation[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  const found: CspViolation[] = [];
  if (Array.isArray(parsed)) {
    for (const report of parsed.slice(0, MAX_VIOLATIONS)) {
      if (!isObject(report) || report.type !== "csp-violation" || !isObject(report.body)) continue;
      const entry = violation({
        directive: report.body.effectiveDirective,
        blocked: report.body.blockedURL,
        document: report.body.documentURL ?? report.url,
        source: report.body.sourceFile,
        line: report.body.lineNumber,
        disposition: report.body.disposition,
      });
      if (entry) found.push(entry);
    }
  } else if (isObject(parsed) && isObject(parsed["csp-report"])) {
    const report = parsed["csp-report"];
    const entry = violation({
      directive: report["effective-directive"] ?? report["violated-directive"],
      blocked: report["blocked-uri"],
      document: report["document-uri"],
      source: report["source-file"],
      line: report["line-number"],
      disposition: report.disposition,
    });
    if (entry) found.push(entry);
  }
  return found;
}
