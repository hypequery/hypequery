import type { ClickHouseTarget } from "./connection-input";

/**
 * What went wrong: ClickHouse couldn't be reached (`connection`), refused the
 * user (`access`), or answered with an error for this query (`query`). Only a
 * connection failure is worth retrying unchanged.
 */
export type ClickHouseFailureKind = "connection" | "access" | "query";

export class ClickHouseConnectionError extends Error {
  /** ClickHouse's numeric exception code, when it sent one. */
  readonly exceptionCode?: number;
  readonly kind: ClickHouseFailureKind;
  constructor(message: string, exceptionCode?: number, kind: ClickHouseFailureKind = "connection") {
    super(message);
    this.name = "ClickHouseConnectionError";
    this.kind = kind;
    if (exceptionCode !== undefined) this.exceptionCode = exceptionCode;
  }
}

export type ClickHouseQueryOptions = {
  readonly maxBytes: number;
  readonly timeoutMs: number;
  /** Absolute wall-clock deadline, including DNS, address retries and streamed responses. */
  readonly deadlineMs?: number;
  /** Sent as URL parameters, which ClickHouse applies as per-query settings. */
  readonly settings?: Readonly<Record<string, string | number>>;
  /** ClickHouse query parameters (`{name:Type}` in the SQL), sent as `param_<name>`; never interpolated. */
  readonly params?: Readonly<Record<string, string>>;
};

/**
 * How the engine reaches ClickHouse: runs one query and returns the raw body.
 * The engine never opens a connection itself; the app passes its SSRF-guarded
 * transport (direct, or through its execution service for a stored
 * credential) and the CLI passes its own. A failure ClickHouse reports should
 * be thrown as a `ClickHouseConnectionError` with its `kind`.
 *
 * `C` is the caller's own connection type. The engine reads only the
 * `ClickHouseTarget` part and hands the whole value back unchanged, so a
 * caller's function receives exactly what it passed in.
 */
export type ClickHouseQuery<C extends ClickHouseTarget = ClickHouseTarget> = (
  input: C,
  sql: string,
  options: ClickHouseQueryOptions,
) => Promise<string>;

/** An `Array(String)` query parameter value: `['a','b']`, quotes and backslashes escaped. */
export function arrayParam(values: readonly string[]) {
  return `[${values.map((value) => `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`).join(",")}]`;
}
