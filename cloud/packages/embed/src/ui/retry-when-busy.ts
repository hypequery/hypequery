/**
 * Asking again when the gateway was busy. A dashboard's tiles queue behind
 * each other at the gateway, which waits a while for a free slot and then
 * refuses with a 429 marked `busy`. A slot frees up as soon as a running
 * query ends, so the tile waits and asks again, still loading, rather than
 * showing the refusal. Rate and quota refusals aren't marked `busy`: only
 * time resets them, so they show at once.
 */

/** Further tries after a busy refusal, before it is shown. */
export const BUSY_RETRIES = 3;
/** The longest wait between tries, whatever `Retry-After` says. */
export const MAX_BUSY_WAIT_MS = 5_000;

/**
 * How long to wait before asking again, when `error` is a busy refusal: its
 * `Retry-After` (1 s when it has none), at most `MAX_BUSY_WAIT_MS`. Null for
 * any other error. The host's error says `busy` and `retryAfterSeconds`
 * (`EmbedRequestError`, the app's `fetchTile`).
 */
export function busyRetryAfterMs(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const { busy, retryAfterSeconds } = error as { busy?: unknown; retryAfterSeconds?: unknown };
  if (busy !== true) return null;
  const seconds =
    typeof retryAfterSeconds === "number" && retryAfterSeconds > 0 ? retryAfterSeconds : 1;
  return Math.min(seconds * 1_000, MAX_BUSY_WAIT_MS);
}

/** Waits `ms`, or rejects as soon as `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("The query was cancelled.", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}

/**
 * Runs `run`, and after a busy refusal waits and runs it again, up to
 * `retries` more times; the last refusal, or any other error, is thrown. An
 * abort (`signal`) stops the wait at once.
 */
export async function retryWhenBusy<T>(
  run: () => Promise<T>,
  signal: AbortSignal,
  {
    retries = BUSY_RETRIES,
    wait = pause,
  }: {
    readonly retries?: number;
    readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  } = {},
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      const ms = busyRetryAfterMs(error);
      if (ms === null || attempt >= retries || signal.aborted) throw error;
      // A little jitter, so tiles refused together don't all ask again in step.
      await wait(ms + Math.round(Math.random() * 250), signal);
    }
  }
}
