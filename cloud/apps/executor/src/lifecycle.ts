/**
 * Where an executor process is in its life, and the work it holds.
 *
 *   serving ──drain()──▶ draining ──close()──▶ closed
 *
 * `serving` admits execution requests. `draining` (SIGTERM) refuses new ones
 * and `/readyz` fails, while accepted ones finish. `forced` records that the
 * grace period ended with work still running and that work was aborted.
 * `closed`: pools and the state database are shut. Transitions only move
 * forward, so a late `drain()` can't reopen a closed process.
 *
 * `inFlight` counts execution requests only (invocations and stored-connection
 * queries), from before their body is read until their response is built:
 * the work a shutdown waits for and, past the deadline, aborts. Health and
 * readiness probes are never counted.
 */
export type ExecutorPhase = "serving" | "draining" | "closed";

export type ExecutionAdmission =
  | { readonly admitted: true; readonly leave: () => void }
  | { readonly admitted: false; readonly reason: "draining" | "in-flight-limit" };

export interface ExecutorLifecycle {
  readonly phase: ExecutorPhase;
  readonly forced: boolean;
  readonly inFlight: number;
  /** Admits one execution request, or says why not. `leave` is idempotent. */
  enter(maxInFlight?: number): ExecutionAdmission;
  /** Stops admitting new work; accepted work continues. */
  drain(): void;
  /** The grace period passed with work still running, which is being aborted. */
  force(): void;
  close(): void;
}

export function createExecutorLifecycle(): ExecutorLifecycle {
  let phase: ExecutorPhase = "serving";
  let forced = false;
  let inFlight = 0;
  return {
    get phase() {
      return phase;
    },
    get forced() {
      return forced;
    },
    get inFlight() {
      return inFlight;
    },
    enter(maxInFlight = Number.POSITIVE_INFINITY) {
      if (phase !== "serving") return { admitted: false, reason: "draining" };
      if (inFlight >= maxInFlight) return { admitted: false, reason: "in-flight-limit" };
      inFlight += 1;
      let left = false;
      return {
        admitted: true,
        leave() {
          if (left) return;
          left = true;
          inFlight -= 1;
        },
      };
    },
    drain() {
      if (phase === "serving") phase = "draining";
    },
    force() {
      forced = true;
    },
    close() {
      phase = "closed";
    },
  };
}
