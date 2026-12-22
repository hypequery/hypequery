import type { CloudGatewayExecutionPermit } from "../limits/execution-limiter";
import type { GatewayExecutionLimiter, GatewayLimiterScope } from "../limits/shared-limiter";

/** How long a request waits for a concurrency slot before it is refused. */
export const MAX_SLOT_WAIT_MS = 10_000;

/**
 * Acquires a permit, waiting for a concurrency slot when every one is taken:
 * a slot frees up as soon as a running query ends, so a burst (a dashboard,
 * a chat with several answers) queues instead of failing. Rate and quota
 * refusals return at once, since only time resets them. Gives up after
 * `maxWaitMs`, or when `signal` aborts (the caller went away).
 */
export async function acquireWithWait(
  limiter: GatewayExecutionLimiter,
  scope: GatewayLimiterScope,
  options: {
    readonly signal?: AbortSignal;
    readonly maxWaitMs?: number;
    readonly sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<CloudGatewayExecutionPermit> {
  const deadline = Date.now() + (options.maxWaitMs ?? MAX_SLOT_WAIT_MS);
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let delay = 100;
  for (;;) {
    const permit = await limiter.acquire(scope);
    if (permit.allowed || !permit.busy || options.signal?.aborted) return permit;
    const left = deadline - Date.now();
    if (left <= 0) return permit;
    // Jittered and growing, so waiters don't all retry in step.
    await sleep(Math.min(left, delay * (0.75 + Math.random() / 2)));
    // Asking again could be granted, spending a gone caller's quota on nothing.
    if (options.signal?.aborted) return permit;
    delay = Math.min(delay * 1.5, 1_000);
  }
}
