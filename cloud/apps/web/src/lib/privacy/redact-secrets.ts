/**
 * Credentials a person pastes into chat (docs/data-retention.md). The
 * text a member or end user types is stored with the thread for up to 90
 * days and sent to the model provider, and neither needs a credential, so
 * recognised ones are replaced before either sees the text. Detection is by
 * format and is not exhaustive: it narrows what a paste can leak, nothing
 * more.
 */

type Rule = {
  readonly kind: string;
  readonly pattern: RegExp;
  /** Keeps the label around a value (`password: `) and replaces only the value. */
  readonly keep?: "label";
};

const RULES: readonly Rule[] = [
  {
    kind: "private key",
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  },
  // hypequery's own keys and tokens: `hqgw_v1_…`, `hqemb_…`, `hqmcp_…`, `hqdp_…`.
  { kind: "hypequery key", pattern: /\bhq[a-z]{2,5}_[A-Za-z0-9_-]{20,}/g },
  { kind: "token", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  {
    kind: "API key",
    pattern:
      /\b(?:sk-ant-|sk-|sk_live_|sk_test_|rk_live_|ghp_|gho_|ghs_|github_pat_|xox[abpr]-|AIza)[A-Za-z0-9_-]{16,}/g,
  },
  { kind: "access key", pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  // `https://user:secret@host`, `clickhouse://default:secret@host:8443`.
  {
    kind: "password",
    pattern: /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+(?=@)/gi,
    keep: "label",
  },
  {
    kind: "password",
    pattern:
      /(\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,
    keep: "label",
  },
  { kind: "password", pattern: /(--password(?:\s+|=))[^\s]+/g, keep: "label" },
];

export type Redaction = {
  readonly text: string;
  /** What was replaced, each kind once, in order of the rules; empty when nothing was. */
  readonly kinds: readonly string[];
};

/** Replaces recognised credentials with `[redacted <kind>]`. */
export function redactSecrets(text: string): Redaction {
  const kinds = new Set<string>();
  let out = text;
  for (const rule of RULES) {
    out = out.replace(rule.pattern, (match, label?: string) => {
      kinds.add(rule.kind);
      const replacement = `[redacted ${rule.kind}]`;
      return rule.keep === "label" && typeof label === "string" ? label + replacement : replacement;
    });
  }
  return { text: out, kinds: [...kinds] };
}

/** The redacted text alone, for request schemas (`z.string().transform(redactedText)`). */
export const redactedText = (text: string) => redactSecrets(text).text;
