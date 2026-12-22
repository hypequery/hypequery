/**
 * Stands in for this instance's address in a command or URL drawn before the
 * real one is known: a client component's server-rendered first paint, before
 * the browser has reported its origin. `example.com` is reserved, so a
 * command copied in that instant fails plainly instead of reaching a real
 * host.
 */
export const PLACEHOLDER_APP_ORIGIN = "https://hypequery.example.com";
