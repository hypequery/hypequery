/** Node socket and DNS failures, and what the database drivers report for the same thing. */
const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  // HypequeryError from @hypequery/clickhouse
  'CONNECTION_FAILED',
  // Postgres: shutting down, crashed, starting up
  '57P01',
  '57P02',
  '57P03',
]);

/** What node-postgres raises when a connection drops or can't be opened. These errors have no code. */
const CONNECTION_MESSAGES = new Set([
  'Connection terminated',
  'Connection terminated unexpectedly',
  'Connection terminated due to connection timeout',
  'Client has encountered a connection error and is not queryable',
  'timeout exceeded when trying to connect',
]);

/** Errors that came from running a dataset or metric query. */
const connectionErrors = new WeakSet<object>();

function isConnectionFailure(error: unknown): error is object {
  for (let current = error, depth = 0; typeof current === 'object' && current !== null && depth < 5; depth += 1) {
    const { code, message, cause } = current as { code?: unknown; message?: unknown; cause?: unknown };
    // Class 08 is Postgres's "connection exception".
    if (typeof code === 'string' && (CONNECTION_CODES.has(code) || /^08[0-9A-Z]{3}$/.test(code))) return true;
    if (code === undefined && typeof message === 'string' && CONNECTION_MESSAGES.has(message)) return true;
    current = cause;
  }
  return false;
}

/**
 * Runs a query the endpoint planned, remembering an error that means the
 * database could not be reached. The error itself is rethrown unchanged, so
 * hooks and logs see what the driver raised. Only our own queries go through
 * here: the same socket error from a handler may be about another service.
 */
export async function runDatabaseQuery<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isConnectionFailure(error)) connectionErrors.add(error);
    throw error;
  }
}

/** True for an error `runDatabaseQuery` found to be a connection failure. */
export function isDatabaseUnreachable(error: unknown): boolean {
  return typeof error === 'object' && error !== null && connectionErrors.has(error);
}
