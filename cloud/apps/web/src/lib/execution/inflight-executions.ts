import type { CloudSemanticExecutionResponse } from "@hypequery-app/execution-contract";
import {
  executionCancelled,
  invokeExecutionService,
  type ExecutorClientDependencies,
  type ExecutorInvocationInput,
} from "./executor-client";

/**
 * In-flight deduplication (decision 0016): identical executions that arrive
 * while one is already running share it, instead of each running the same
 * query on the customer's ClickHouse. A dashboard refreshed twice, a tile
 * repeated on a page, or several components asking for the same numbers cost
 * one execution.
 *
 * "Identical" is everything the executor receives except the request id:
 * target, activation, principal (subject included, so a result is only ever
 * shared with the caller it was computed for), tenant, draft and the whole
 * operation, constraints and all. Each caller still gets its own response,
 * request record and trace; only the executor call is shared.
 *
 * Process-local: requests on different gateway instances don't share. A
 * waiter that goes away leaves the rest running; the shared execution is
 * cancelled only when every waiter has.
 */

type Inflight = {
  readonly result: Promise<CloudSemanticExecutionResponse>;
  readonly controller: AbortController;
  waiters: number;
};

const inflight = new Map<string, Inflight>();

/** Object keys sorted at every level, so equal requests give equal keys. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  return value;
}

/** The sharing key: the execution request without its request id. */
export function executionKey(request: ExecutorInvocationInput["request"]): string {
  const rest: Record<string, unknown> = { ...(request as unknown as Record<string, unknown>) };
  delete rest.requestId;
  return JSON.stringify(canonical(rest));
}

export type SharedInvocation = {
  readonly result: CloudSemanticExecutionResponse;
  /** Another request was already running this execution; this one joined it. */
  readonly shared: boolean;
};

/**
 * Runs an execution, or joins the identical one already running. The first
 * caller's trace carries the executor span; joiners record that they shared.
 */
export async function invokeExecutionServiceShared(
  input: ExecutorInvocationInput,
  dependencies: ExecutorClientDependencies = {},
): Promise<SharedInvocation> {
  // A caller that has already gone starts nothing, so nothing is left to cancel.
  if (input.signal?.aborted) return { result: executionCancelled(), shared: false };
  const key = executionKey(input.request);
  const existing = inflight.get(key);
  const entry: Inflight =
    existing ??
    (() => {
      const controller = new AbortController();
      const created: Inflight = {
        controller,
        waiters: 0,
        result: invokeExecutionService(
          { ...input, signal: controller.signal },
          dependencies,
        ).finally(() => {
          if (inflight.get(key) === created) inflight.delete(key);
        }),
      };
      inflight.set(key, created);
      return created;
    })();

  entry.waiters += 1;
  let left = false;
  const leave = () => {
    if (left) return;
    left = true;
    entry.waiters -= 1;
    // The last one out cancels; anyone still waiting keeps it running. A
    // request arriving after that starts afresh rather than joining a
    // cancelled execution.
    if (entry.waiters === 0) {
      if (inflight.get(key) === entry) inflight.delete(key);
      entry.controller.abort(input.signal?.reason);
    }
  };
  input.signal?.addEventListener("abort", leave, { once: true });
  try {
    const result = await raceAbort(entry.result, input.signal);
    return { result, shared: existing !== undefined };
  } finally {
    input.signal?.removeEventListener("abort", leave);
    if (!left) {
      left = true;
      entry.waiters -= 1;
    }
  }
}

/**
 * The shared result, or, if this caller goes away first, the same "cancelled"
 * result the executor client gives a caller that disconnects.
 */
function raceAbort(
  promise: Promise<CloudSemanticExecutionResponse>,
  signal: AbortSignal | undefined,
): Promise<CloudSemanticExecutionResponse> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(executionCancelled());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** For tests: how many distinct executions are running. */
export function inflightExecutionCount() {
  return inflight.size;
}
