/**
 * Per-instance admission for semantic executions.
 *
 * The data-plane plan requires layered limits and bounded queueing. This is the
 * worker's share of that: a cap on the instance, a cap per organisation, and a
 * cap per project, with a short, bounded wait for a slot. Everything past
 * that is a closed, retryable refusal rather than memory, socket, or ClickHouse
 * exhaustion.
 *
 * It deliberately does not know about plans or rates. Commercial allowances are
 * the gateway's; these numbers only protect the process and keep one tenant
 * from holding every slot on it.
 */

export interface AdmissionLimits {
  /** Executions running at once on this instance, across every organisation. */
  readonly maxConcurrent: number;
  readonly maxConcurrentPerOrganization: number;
  readonly maxConcurrentPerProject: number;
  /** Requests waiting for a slot on this instance. Zero disables waiting. */
  readonly maxQueued: number;
  /**
   * Waiters one organisation may hold. Without this, one organisation at its
   * cap could fill the queue and turn its own saturation into everyone's.
   */
  readonly maxQueuedPerOrganization: number;
  readonly maxQueueWaitMs: number;
}

/**
 * Beta safety defaults, sized so a dashboard's burst of parallel queries for
 * one project is admitted while no organisation can hold more than half
 * an instance. Decision 0010 keeps them until there is load-test evidence.
 */
export const DEFAULT_ADMISSION_LIMITS: AdmissionLimits = Object.freeze({
  maxConcurrent: 32,
  maxConcurrentPerOrganization: 16,
  maxConcurrentPerProject: 8,
  maxQueued: 64,
  maxQueuedPerOrganization: 16,
  maxQueueWaitMs: 2_000,
});

export interface AdmissionKey {
  readonly organizationId: string;
  readonly projectId: string;
}

export type AdmissionRefusalReason = "queue-full" | "queue-timeout" | "cancelled";

export type AdmissionResult =
  | { readonly admitted: true; readonly waitedMs: number; release(): void }
  | {
      readonly admitted: false;
      readonly reason: AdmissionRefusalReason;
      readonly waitedMs: number;
    };

export interface AdmissionSnapshot {
  readonly inFlight: number;
  readonly queued: number;
}

export interface AdmissionController {
  /**
   * Resolves with a lease or a refusal; never rejects, and never waits longer
   * than `maxQueueWaitMs`.
   *
   * A lease is released by calling `release()` or by `signal` aborting,
   * whichever comes first. Releasing on abort is what makes a cancelled request
   * free its slot immediately rather than when the data plane unwinds.
   */
  acquire(key: AdmissionKey, signal?: AbortSignal): Promise<AdmissionResult>;
  snapshot(): AdmissionSnapshot;
}

interface Waiter {
  readonly key: AdmissionKey;
  readonly enqueuedAt: number;
  readonly signal?: AbortSignal;
  settle(result: AdmissionResult): void;
}

function positiveInteger(value: number, name: string, allowZero = false) {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) {
    throw new Error(`Admission limit ${name} is invalid.`);
  }
}

export function createAdmissionController(
  limits: AdmissionLimits,
  now: () => number = Date.now,
): AdmissionController {
  positiveInteger(limits.maxConcurrent, "maxConcurrent");
  positiveInteger(limits.maxConcurrentPerOrganization, "maxConcurrentPerOrganization");
  positiveInteger(limits.maxConcurrentPerProject, "maxConcurrentPerProject");
  positiveInteger(limits.maxQueued, "maxQueued", true);
  positiveInteger(limits.maxQueuedPerOrganization, "maxQueuedPerOrganization", true);
  positiveInteger(limits.maxQueueWaitMs, "maxQueueWaitMs", true);

  let inFlight = 0;
  const byOrganization = new Map<string, number>();
  const byProject = new Map<string, number>();
  const queuedByOrganization = new Map<string, number>();
  const queue: Waiter[] = [];

  const increment = (map: Map<string, number>, key: string) =>
    map.set(key, (map.get(key) ?? 0) + 1);
  const decrement = (map: Map<string, number>, key: string) => {
    const next = (map.get(key) ?? 0) - 1;
    if (next > 0) map.set(key, next);
    else map.delete(key);
  };

  function fits(key: AdmissionKey) {
    return (
      inFlight < limits.maxConcurrent &&
      (byOrganization.get(key.organizationId) ?? 0) < limits.maxConcurrentPerOrganization &&
      (byProject.get(key.projectId) ?? 0) < limits.maxConcurrentPerProject
    );
  }

  function lease(key: AdmissionKey, waitedMs: number, signal?: AbortSignal): AdmissionResult {
    inFlight += 1;
    increment(byOrganization, key.organizationId);
    increment(byProject, key.projectId);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal?.removeEventListener("abort", release);
      inFlight -= 1;
      decrement(byOrganization, key.organizationId);
      decrement(byProject, key.projectId);
      admitWaiting();
    };
    signal?.addEventListener("abort", release, { once: true });
    return { admitted: true, waitedMs, release };
  }

  /**
   * Admits every waiter that now fits, oldest first.
   *
   * A scan rather than a head-of-line pop: a waiter blocked only by its own
   * organisation's cap must not hold up another organisation's waiter behind
   * it once an instance slot is free.
   */
  function admitWaiting() {
    for (let index = 0; index < queue.length;) {
      const waiter = queue[index]!;
      if (!fits(waiter.key)) {
        index += 1;
        continue;
      }
      queue.splice(index, 1);
      decrement(queuedByOrganization, waiter.key.organizationId);
      waiter.settle(lease(waiter.key, now() - waiter.enqueuedAt, waiter.signal));
    }
  }

  function dequeue(waiter: Waiter) {
    const index = queue.indexOf(waiter);
    if (index === -1) return false;
    queue.splice(index, 1);
    decrement(queuedByOrganization, waiter.key.organizationId);
    return true;
  }

  return {
    acquire(key, signal) {
      if (signal?.aborted) {
        return Promise.resolve({ admitted: false, reason: "cancelled", waitedMs: 0 });
      }
      if (fits(key)) return Promise.resolve(lease(key, 0, signal));
      if (
        queue.length >= limits.maxQueued ||
        (queuedByOrganization.get(key.organizationId) ?? 0) >= limits.maxQueuedPerOrganization
      ) {
        return Promise.resolve({ admitted: false, reason: "queue-full", waitedMs: 0 });
      }

      return new Promise<AdmissionResult>((resolve) => {
        const enqueuedAt = now();
        const refuse = (reason: AdmissionRefusalReason) => {
          if (!dequeue(waiter)) return;
          cleanup();
          resolve({ admitted: false, reason, waitedMs: now() - enqueuedAt });
        };
        const onAbort = () => refuse("cancelled");
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
        };
        const waiter: Waiter = {
          key,
          enqueuedAt,
          ...(signal ? { signal } : {}),
          settle(result) {
            cleanup();
            resolve(result);
          },
        };
        queue.push(waiter);
        increment(queuedByOrganization, key.organizationId);
        // Armed before the abort listener, so `cleanup` can never see it unset.
        const timer = setTimeout(() => refuse("queue-timeout"), limits.maxQueueWaitMs);
        timer.unref?.();
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },

    snapshot() {
      return { inFlight, queued: queue.length };
    },
  };
}
