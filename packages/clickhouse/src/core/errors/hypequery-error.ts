/**
 * Stable error codes for statements run through the compiled-statement API
 * (`db.query()`, `db.stream()`, `db.streamArrow()`, `db.command()`). Match on
 * `code` instead of driver error classes or message text; the driver's error
 * stays available as `cause`.
 */
export type HypequeryErrorCode =
  | 'ABORTED'
  | 'ACCESS_DENIED'
  | 'CONNECTION_FAILED'
  | 'MEMORY_LIMIT'
  | 'QUERY_FAILED'
  | 'QUERY_TIMEOUT'
  | 'READONLY'
  | 'RESULT_LIMIT'
  | 'SYNTAX_ERROR'
  | 'TYPE_MISMATCH'
  | 'UNKNOWN_IDENTIFIER'
  | 'INVALID_IDENTIFIER'
  | 'INVALID_PARAMETER'
  | 'UNSUPPORTED';

export class HypequeryError extends Error {
  readonly code: HypequeryErrorCode;
  /** The ClickHouse server error code (e.g. 159 for TIMEOUT_EXCEEDED), when there is one. */
  readonly clickhouseCode?: number;

  constructor(code: HypequeryErrorCode, message: string, options: { cause?: unknown; clickhouseCode?: number } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'HypequeryError';
    this.code = code;
    if (options.clickhouseCode !== undefined) this.clickhouseCode = options.clickhouseCode;
  }
}

/** ClickHouse server error codes → hypequery codes. Unlisted codes map to QUERY_FAILED. */
const CLICKHOUSE_CODES: Record<number, HypequeryErrorCode> = {
  16: 'UNKNOWN_IDENTIFIER', // NO_SUCH_COLUMN_IN_TABLE
  43: 'TYPE_MISMATCH', // ILLEGAL_TYPE_OF_ARGUMENT
  46: 'UNKNOWN_IDENTIFIER', // UNKNOWN_FUNCTION
  47: 'UNKNOWN_IDENTIFIER', // UNKNOWN_IDENTIFIER
  53: 'TYPE_MISMATCH', // TYPE_MISMATCH
  60: 'UNKNOWN_IDENTIFIER', // UNKNOWN_TABLE
  62: 'SYNTAX_ERROR', // SYNTAX_ERROR
  81: 'UNKNOWN_IDENTIFIER', // UNKNOWN_DATABASE
  158: 'RESULT_LIMIT', // TOO_MANY_ROWS
  159: 'QUERY_TIMEOUT', // TIMEOUT_EXCEEDED
  164: 'READONLY', // READONLY
  192: 'ACCESS_DENIED', // UNKNOWN_USER
  241: 'MEMORY_LIMIT', // MEMORY_LIMIT_EXCEEDED
  307: 'RESULT_LIMIT', // TOO_MANY_BYTES
  386: 'TYPE_MISMATCH', // NO_COMMON_TYPE
  394: 'ABORTED', // QUERY_WAS_CANCELLED
  396: 'RESULT_LIMIT', // TOO_MANY_ROWS_OR_BYTES
  456: 'INVALID_PARAMETER', // UNKNOWN_QUERY_PARAMETER
  457: 'INVALID_PARAMETER', // BAD_QUERY_PARAMETER
  497: 'ACCESS_DENIED', // ACCESS_DENIED
  516: 'ACCESS_DENIED', // AUTHENTICATION_FAILED
};

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
]);

function serverCode(error: Record<string, unknown>): number | undefined {
  const raw = error.code;
  if (typeof raw === 'number' && Number.isInteger(raw)) return raw;
  if (typeof raw === 'string' && /^\d+$/.test(raw)) return Number(raw);
  return undefined;
}

/**
 * Wraps any error from running a statement in a {@link HypequeryError}. Errors
 * that already are one pass through unchanged.
 *
 * Pass the call's abort signal: once it has fired, the error is reported as
 * `ABORTED` whatever its name, because an abort propagates `signal.reason`,
 * which can be any value (`AbortSignal.abort(new Error('cancelled'))`). The
 * original error, often that reason, is kept as `cause`.
 */
export function toHypequeryError(error: unknown, signal?: AbortSignal): HypequeryError {
  if (error instanceof HypequeryError) return error;
  const message = error instanceof Error ? error.message : String(error);

  if (signal?.aborted) {
    return new HypequeryError('ABORTED', message, { cause: error });
  }
  if (typeof error === 'object' && error !== null) {
    const record = error as Record<string, unknown>;
    if (record.name === 'AbortError') {
      return new HypequeryError('ABORTED', message, { cause: error });
    }
    const clickhouseCode = serverCode(record);
    if (clickhouseCode !== undefined) {
      return new HypequeryError(CLICKHOUSE_CODES[clickhouseCode] ?? 'QUERY_FAILED', message, {
        cause: error,
        clickhouseCode,
      });
    }
    if (typeof record.code === 'string' && CONNECTION_ERROR_CODES.has(record.code)) {
      return new HypequeryError('CONNECTION_FAILED', message, { cause: error });
    }
  }
  return new HypequeryError('QUERY_FAILED', message, { cause: error });
}
