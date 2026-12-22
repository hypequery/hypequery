const INTERNAL_ORIGIN = "https://internal-callback.invalid";

/**
 * Where sign-in lands without a callback: the root page, which sends each
 * member to their home by role (`workspaceHome`: the chat for everyone who
 * can use it) or to onboarding when they have no organisation yet.
 */
export const SIGNED_IN_HOME = "/";

/**
 * Mirrors the relative-path rule Better Auth applies to callbackURL in
 * `matchesOriginPattern`. Better Auth decodes the value twice before testing
 * it, so anything that survives one decode into a character outside this set —
 * a colon from `%3A`, most obviously — passes sign-in but is rejected at
 * magic-link verification. Falling back here keeps a link we already know to be
 * dead out of the email.
 */
const BETTER_AUTH_RELATIVE_CALLBACK = /^\/(?!\/|\\|%2f|%5c)[\w\-.+/@]*(?:\?[\w\-.+/=&%@]*)?$/;

function decodeOnce(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function safeCallbackUrl(input: string | null) {
  if (!input) return SIGNED_IN_HOME;
  if (/[\u0000-\u001F\u007F\\]/.test(input)) return SIGNED_IN_HOME;
  try {
    const parsed = new URL(input, INTERNAL_ORIGIN);
    if (parsed.origin !== INTERNAL_ORIGIN) return SIGNED_IN_HOME;
    const callback = `${parsed.pathname}${parsed.search}`;
    const decoded = decodeOnce(callback);
    if (decoded === null || !BETTER_AUTH_RELATIVE_CALLBACK.test(decoded)) {
      return SIGNED_IN_HOME;
    }
    return callback;
  } catch {
    return SIGNED_IN_HOME;
  }
}
