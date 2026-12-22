import { redactedText } from "./redact-secrets";

/**
 * Credentials never enter a prompt, transcript or log line (decision 0014 §5).
 * The assistant's tools reach the customer's ClickHouse, whose errors are
 * returned to the model (`check_join`) and whose failures are logged; this
 * removes credentials from that text first.
 *
 * The generic formats (URL passwords, `password=` pairs, API keys, tokens) are
 * `redactSecrets`, shared with pasted chat text. This adds what only a
 * ClickHouse error carries: the connection's own password, an HTTP
 * `Authorization` header, a bare `token`/`X-ClickHouse-Key` pair and URL
 * userinfo without a password.
 */

const REDACTED = "[redacted]";

/** `scheme://user@host` (no password): the userinfo goes, the host stays. */
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@:[]+@/gi;
/** `token: …`, `X-ClickHouse-Key=…`, quoted or bare. */
const CLICKHOUSE_PAIR = /\b(token|x-clickhouse-key)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&;,"']+)/gi;
/** `Authorization: Basic …` / `Bearer …`. */
const AUTHORIZATION = /\b(basic|bearer)\s+[a-z0-9._~+/=-]{8,}/gi;

/**
 * `text` with credentials removed: every occurrence of the known `secrets`
 * (raw and URL-encoded), such as the connection's password, then the shared
 * credential formats and the ClickHouse-specific ones above.
 */
export function redactCredentials(text: string, secrets: readonly string[] = []): string {
  let result = text;
  for (const secret of secrets) {
    // A very short secret would redact ordinary words; the patterns still apply.
    if (secret.length < 4) continue;
    for (const form of new Set([secret, encodeURIComponent(secret)]))
      result = result.split(form).join(REDACTED);
  }
  return redactedText(result)
    .replace(URL_USERINFO, `$1${REDACTED}@`)
    .replace(CLICKHOUSE_PAIR, `$1$2${REDACTED}`)
    .replace(AUTHORIZATION, `$1 ${REDACTED}`);
}

/** An error made safe to log: its name, and its message and stack redacted. */
export function redactedError(error: unknown, secrets: readonly string[] = []) {
  if (!(error instanceof Error)) return { name: typeof error };
  return {
    name: error.name,
    message: redactCredentials(error.message, secrets),
    ...(error.stack ? { stack: redactCredentials(error.stack, secrets) } : {}),
  };
}

/**
 * Runs `work`, rethrowing any failure with the `secrets` and credential
 * patterns removed from its message and stack, so a caller that shows or logs
 * the error can't leak them. The error keeps its class, for `instanceof`.
 */
export async function withoutCredentials<T>(
  secrets: readonly string[],
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Error) {
      error.message = redactCredentials(error.message, secrets);
      if (error.stack) error.stack = redactCredentials(error.stack, secrets);
    }
    throw error;
  }
}
