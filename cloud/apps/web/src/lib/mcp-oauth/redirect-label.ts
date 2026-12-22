/** The hosts a native MCP client (Claude Code, Cursor) listens on for its OAuth callback. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Where approving sends the browser, as a person would read it on a consent
 * screen. A loopback redirect is a local app waiting on a random port, which
 * `localhost:63473` doesn't tell anyone; every other destination keeps its real
 * host, because that is the one detail that exposes a client sending the code
 * somewhere it shouldn't.
 */
export function redirectLabel(redirectUri: string): string {
  try {
    const url = new URL(redirectUri);
    if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) {
      return "This computer (a local app)";
    }
    return url.host || redirectUri;
  } catch {
    return "MCP client";
  }
}
