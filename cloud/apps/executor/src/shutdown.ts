import type { ExecutorLifecycle } from "./lifecycle.js";

export interface ShutdownService {
  /** The process's lifecycle: drained here, and marked forced past the deadline. */
  readonly lifecycle: Pick<ExecutorLifecycle, "drain" | "force" | "inFlight">;
  close(): Promise<void>;
}

export interface ShutdownServer {
  close(callback: (error?: Error) => void): unknown;
  closeAllConnections(): void;
}

export interface ShutdownRequest {
  abort(reason: DOMException): void;
}

export interface ShutdownOptions {
  readonly service: ShutdownService;
  readonly server: ShutdownServer;
  readonly activeRequests: ReadonlySet<ShutdownRequest>;
  readonly graceMs: number;
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

/**
 * What a shutdown did, for the `executor_shutdown_completed` log line. A
 * `forced` shutdown aborted work that outlived the grace period; the stack
 * alarms on it.
 */
export interface ShutdownReport {
  readonly event: "executor_shutdown_completed";
  /** Accepted execution requests still running when the drain began. */
  readonly inFlightAtDrain: number;
  /** From the drain starting until no work remained or the deadline passed. */
  readonly drainMs: number;
  readonly graceMs: number;
  readonly forced: boolean;
  /**
   * Execution requests aborted at the deadline. Zero unless `forced`. Health
   * and readiness probes still open then are cut too, but aren't counted.
   */
  readonly abortedRequests: number;
}

/** Drains accepted work, then cancels and disconnects anything past the deadline. */
export async function shutdownExecutor(options: ShutdownOptions): Promise<ShutdownReport> {
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ??
    ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const lifecycle = options.service.lifecycle;

  lifecycle.drain();
  const started = now();
  const inFlightAtDrain = lifecycle.inFlight;
  const deadline = started + options.graceMs;
  while (lifecycle.inFlight > 0 && now() < deadline) {
    await sleep(Math.min(50, Math.max(0, deadline - now())));
  }

  const drainMs = Math.max(0, now() - started);
  const abortedRequests = lifecycle.inFlight;
  const forced = abortedRequests > 0;
  if (forced) {
    lifecycle.force();
    for (const request of options.activeRequests) {
      request.abort(new DOMException("Executor is shutting down.", "AbortError"));
    }
  }

  const closed = new Promise<void>((resolve, reject) => {
    options.server.close((error) => (error ? reject(error) : resolve()));
  });
  if (forced) options.server.closeAllConnections();
  await closed;
  await options.service.close();
  return Object.freeze({
    event: "executor_shutdown_completed",
    inFlightAtDrain,
    drainMs,
    graceMs: options.graceMs,
    forced,
    abortedRequests,
  });
}

/**
 * How long past the grace period a shutdown may take to unwind aborted work,
 * close pools and export telemetry before the process exits regardless.
 * Production's grace (90 s) plus this stays inside ECS's 120 s `StopTimeout`,
 * so the process exits on its own terms rather than being killed.
 */
export const SHUTDOWN_HARD_DEADLINE_MARGIN_MS = 15_000;

export interface ShutdownSupervision {
  /** The shutdown itself: drain, report, flush. */
  readonly run: () => Promise<void>;
  readonly graceMs: number;
  readonly exit: (code: number) => void;
  readonly log: (
    level: "error",
    message: string,
    fields: { readonly event: string } & Record<string, unknown>,
  ) => void;
  readonly setTimer?: (callback: () => void, milliseconds: number) => { unref?: () => unknown };
}

/**
 * Runs a shutdown so it can neither hang nor fail silently: a rejection is
 * logged and exits non-zero instead of becoming an unhandled rejection, and a
 * hard deadline after the grace period exits non-zero if anything (a pool
 * that won't close, an exporter that won't flush) holds the process open. The
 * deadline's timer is unref'd: a shutdown that finishes lets the process
 * exit normally, without waiting for it.
 */
export function superviseShutdown(options: ShutdownSupervision): Promise<void> {
  const setTimer =
    options.setTimer ??
    ((callback: () => void, milliseconds: number) => setTimeout(callback, milliseconds));
  const deadlineMs = options.graceMs + SHUTDOWN_HARD_DEADLINE_MARGIN_MS;
  setTimer(() => {
    options.log("error", "Executor shutdown exceeded its hard deadline.", {
      event: "executor_shutdown_deadline_exceeded",
      deadlineMs,
    });
    options.exit(1);
  }, deadlineMs).unref?.();
  return options.run().catch((error: unknown) => {
    options.log("error", "Executor shutdown failed.", {
      event: "executor_shutdown_failed",
      ...(error instanceof Error ? { name: error.name } : {}),
    });
    options.exit(1);
  });
}
