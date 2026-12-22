/**
 * Why a sign-in or sign-up was refused, in a module the browser can import
 * (`./new-accounts` reads the database).
 */

/** The `error` a refused sign-up returns to the sign-in page with. */
export const SIGNUP_DISABLED = "SIGNUP_DISABLED";
export const SIGNUP_DISABLED_MESSAGE =
  "New accounts are by invitation on this instance. Ask an admin to invite you.";
export const SSO_REQUIRED = "SSO_REQUIRED";
export const SSO_REQUIRED_MESSAGE = "Sign in with your organisation's single sign-on.";

/** Better Auth's codes for an emailed link that is expired, used or not one it sent. */
const SPENT_LINK = new Set(["INVALID_TOKEN", "EXPIRED_TOKEN", "TOKEN_EXPIRED"]);

/** What the sign-in page says for the `error` a sign-in came back with. */
export function signInRefusalMessage(code: string | null): string | null {
  if (!code) return null;
  if (code === SIGNUP_DISABLED) return SIGNUP_DISABLED_MESSAGE;
  if (code === SSO_REQUIRED) return SSO_REQUIRED_MESSAGE;
  if (SPENT_LINK.has(code)) return "That link has expired or was already used. Ask for a new one.";
  return "Try again.";
}
