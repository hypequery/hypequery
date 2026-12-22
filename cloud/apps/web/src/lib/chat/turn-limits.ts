/**
 * How long a chat turn may run and how long a thread lives, for every stored
 * chat: the app's assistant chats and the embedded chat. No server imports.
 */

/**
 * The chat routes' `maxDuration`, in seconds. Next needs the literal in each
 * route file, so they repeat it; `turn-limits.test.ts` checks they match.
 */
export const CHAT_ROUTE_MAX_SECONDS = 300;

/**
 * A turn stops itself this long after its request started, before the
 * platform ends the request, so it is stored as failed and its claim is freed.
 */
export const TURN_DEADLINE_MS = (CHAT_ROUTE_MAX_SECONDS - 20) * 1_000;

/** A turn claim older than this is abandoned: beyond any chat route's maximum duration. */
export const TURN_CLAIM_MS = 10 * 60 * 1_000;

/** How often a running turn checks it still holds its claim, so Stop takes effect. */
export const CLAIM_CHECK_MS = 2_000;

/** Threads untouched this long are gone; opening or replying resets the clock. */
export const CHAT_THREAD_RETENTION_MS = 90 * 24 * 60 * 60 * 1_000;

/** Why a turn's deadline signal fired rather than a Stop: AbortSignal.timeout's reason. */
export const isDeadline = (signal: AbortSignal | undefined) =>
  Boolean(signal?.aborted) &&
  signal!.reason instanceof DOMException &&
  signal!.reason.name === "TimeoutError";
