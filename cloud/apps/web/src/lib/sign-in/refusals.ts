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
