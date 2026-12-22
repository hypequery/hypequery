import type { Agent as HttpAgent } from "node:http";
import type { Agent as HttpsAgent } from "node:https";
import { BlockedAddressError } from "./network-guard.js";

/**
 * One retry for a query ClickHouse never answered.
 *
 * The first request to an idle ClickHouse Cloud service, or one sent on a
 * pooled socket the other end has already dropped, can fail before
 * ClickHouse returns anything; the same query straight afterwards succeeds.
 * The executor retries such a query once, immediately, on a fresh socket.
 *
 * Only failures that show nothing came back qualify: a refused, reset or
 * timed-out connection, or a socket closed before any response. Never a query
 * ClickHouse refused or stopped (every ClickHouse exception carries its code,
 * e.g. 159 for time, 241 for memory, 158 for rows), never a response cut off
 * part-way (Node reports that as `aborted`), never a host the network guard
 * refused, and never past the request's deadline.
 */

/** Node socket codes that mean the request got no response at all. */
const NOTHING_CAME_BACK = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "ECONNABORTED",
]);

/** How deep to look through `cause` for the socket error. */
const MAX_CAUSE_DEPTH = 5;

/** A retry needs at least this much of the request's deadline left to be worth sending. */
export const MIN_RETRY_BUDGET_MS = 1_000;

/**
 * Whether `error` shows the query never got a response from ClickHouse.
 * A ClickHouse exception (an error with a numeric code) is never one, nor is
 * a response that broke off mid-body.
 */
export function failedBeforeResponse(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth++) {
    if (current instanceof BlockedAddressError) return false;
    const code = (current as { code?: unknown }).code;
    // ClickHouse's own refusal: `code` is its numeric error code.
    if (typeof code === "number" || (typeof code === "string" && /^\d+$/.test(code))) {
      return false;
    }
    if (typeof code === "string" && NOTHING_CAME_BACK.has(code)) {
      // Node's marker for a response that started and was then cut off.
      const message = (current as { message?: unknown }).message;
      return message !== "aborted";
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** The socket error's code, for the retry log: never its message. */
export function failureCode(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return "UNKNOWN";
}

/**
 * Whether a failed query should be sent once more: nothing came back, the
 * caller is still waiting, and the request's deadline leaves room for it.
 * The retry still runs under the same abort signal, so the deadline bounds it.
 */
export function shouldRetry(
  error: unknown,
  signal: AbortSignal | undefined,
  deadlineAt: number | undefined,
  now: number,
): boolean {
  if (signal?.aborted) return false;
  if (deadlineAt !== undefined && deadlineAt - now < MIN_RETRY_BUDGET_MS) return false;
  return failedBeforeResponse(error);
}

/**
 * Closes a pool's idle sockets, so the retry opens a fresh connection rather
 * than taking another socket that may be just as dead. Sockets carrying a
 * query are left alone.
 */
export function dropIdleSockets(agent: HttpAgent | HttpsAgent): void {
  for (const sockets of Object.values(agent.freeSockets)) {
    for (const socket of sockets ?? []) socket.destroy();
  }
}
