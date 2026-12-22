export type DatabaseDriver = "node-postgres" | "neon-http";

/**
 * Neon's HTTP driver only speaks to Neon. Every other Postgres (a developer's
 * own, a self-hosted instance's, a managed one) is reached over the wire
 * protocol.
 */
export function databaseDriverFor(databaseURL: string): DatabaseDriver {
  try {
    const hostname = new URL(databaseURL).hostname.toLowerCase();
    return hostname.endsWith(".neon.tech") ? "neon-http" : "node-postgres";
  } catch {
    return "node-postgres";
  }
}
