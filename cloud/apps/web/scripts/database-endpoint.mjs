/**
 * Which Neon endpoint a connection string names.
 *
 * Neon's pooled endpoint is the compute's endpoint id with `-pooler`
 * appended to its first DNS label (`ep-…-pooler.<region>.aws.neon.tech`). It
 * runs PgBouncer in transaction mode, which is right for the web runtime and
 * the executor and wrong for schema migrations: Neon directs migrations,
 * `pg_dump` and session-level work to the direct endpoint.
 */

export function isPooledDatabaseUrl(connectionString) {
  let hostname;
  try {
    ({ hostname } = new URL(connectionString));
  } catch {
    return false;
  }
  const [label = ""] = hostname.toLowerCase().split(".");
  return label.endsWith("-pooler");
}

/**
 * Refuses a pooled endpoint, naming the variable and the fix. Migrations run
 * many statements over one session; through a transaction-mode pooler that
 * session is not guaranteed, and a failure there is hard to diagnose.
 */
export function requireDirectDatabaseUrl(connectionString, variable) {
  if (isPooledDatabaseUrl(connectionString)) {
    throw new Error(
      `${variable} names Neon's pooled endpoint (a "-pooler" host). Migrations need the direct endpoint: use the same host without "-pooler".`,
    );
  }
  return connectionString;
}
