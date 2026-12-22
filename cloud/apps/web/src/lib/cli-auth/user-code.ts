/**
 * Device sign-in user codes, safe to import in the browser. Eight
 * letters from a 20-consonant alphabet with no vowels or look-alikes
 * (RFC 8628 §6.1), about 34.6 bits, shown as `BCDF-GHJK`.
 */

export const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
export const USER_CODE_LENGTH = 8;
const USER_CODE_PATTERN = new RegExp(`^[${USER_CODE_ALPHABET}]{${USER_CODE_LENGTH}}$`);

/**
 * The canonical form of what someone typed: upper case, without the dash,
 * spaces or other separators. Null when it can't be a user code.
 */
export function normalizeUserCode(input: string): string | null {
  if (input.length > 32) return null;
  const code = input.toUpperCase().replace(/[\s\-_.]/g, "");
  return USER_CODE_PATTERN.test(code) ? code : null;
}

/** `BCDFGHJK` → `BCDF-GHJK`, as shown in the terminal and the browser. */
export function formatUserCode(code: string) {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}
