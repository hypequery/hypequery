import { describe, expect, it, vi } from "vitest";
import { createExecutorLifecycle } from "./lifecycle.js";
import {
  SHUTDOWN_HARD_DEADLINE_MARGIN_MS,
  shutdownExecutor,
  superviseShutdown,
  type ShutdownService,
} from "./shutdown.js";

/** A service holding `inFlight` execution requests; `finish` lets them complete. */
function service(inFlight: number) {
  const lifecycle = createExecutorLifecycle();
  const held = Array.from({ length: inFlight }, () => lifecycle.enter());
  return {
    lifecycle,
    close: vi.fn(async () => undefined),
    finish: () => {
      for (const admission of held) if (admission.admitted) admission.leave();
    },
  } satisfies ShutdownService & { finish(): void };
}

function server() {
  return {
    close: vi.fn((callback: (error?: Error) => void) => callback()),
    closeAllConnections: vi.fn(),
  };
}

describe("executor shutdown", () => {
  it("lets accepted work finish inside the grace period", async () => {
    const executor = service(1);
    const listener = server();
    const request = { abort: vi.fn() };
    let clock = 0;

    const report = await shutdownExecutor({
      service: executor,
      server: listener,
      activeRequests: new Set([request]),
      graceMs: 100,
      now: () => clock,
      sleep: async (milliseconds) => {
        clock += milliseconds;
        executor.finish();
      },
    });

    expect(report).toMatchObject({ inFlightAtDrain: 1, drainMs: 50, forced: false });
    expect(report.abortedRequests).toBe(0);

    expect(executor.lifecycle.phase).toBe("draining");
    expect(executor.lifecycle.forced).toBe(false);
    expect(request.abort).not.toHaveBeenCalled();
    expect(listener.closeAllConnections).not.toHaveBeenCalled();
    expect(executor.close).toHaveBeenCalledOnce();
  });

  it("aborts and disconnects work that exceeds the grace period", async () => {
    const executor = service(1);
    const listener = server();
    const request = { abort: vi.fn() };
    let clock = 0;

    const report = await shutdownExecutor({
      service: executor,
      server: listener,
      activeRequests: new Set([request]),
      graceMs: 100,
      now: () => clock,
      sleep: async (milliseconds) => {
        clock += milliseconds;
      },
    });

    expect(report).toEqual({
      event: "executor_shutdown_completed",
      inFlightAtDrain: 1,
      drainMs: 100,
      graceMs: 100,
      forced: true,
      abortedRequests: 1,
    });
    expect(executor.lifecycle.forced).toBe(true);
    expect(request.abort).toHaveBeenCalledWith(expect.objectContaining({ name: "AbortError" }));
    expect(listener.closeAllConnections).toHaveBeenCalledOnce();
    expect(executor.close).toHaveBeenCalledOnce();
  });

  it("counts only execution requests as aborted, not probes open at the deadline", async () => {
    const executor = service(1);
    const execution = { abort: vi.fn() };
    const probes = [{ abort: vi.fn() }, { abort: vi.fn() }];
    let clock = 0;

    const report = await shutdownExecutor({
      service: executor,
      server: server(),
      activeRequests: new Set([execution, ...probes]),
      graceMs: 100,
      now: () => clock,
      sleep: async (milliseconds) => {
        clock += milliseconds;
      },
    });

    expect(report.abortedRequests).toBe(1);
    expect(execution.abort).toHaveBeenCalledOnce();
  });
});

describe("shutdown supervision", () => {
  function supervised(run: () => Promise<void>) {
    const exit = vi.fn();
    const log = vi.fn();
    let fire: (() => void) | undefined;
    let delay: number | undefined;
    const unref = vi.fn();
    const done = superviseShutdown({
      run,
      graceMs: 1_000,
      exit,
      log,
      setTimer: (callback, milliseconds) => {
        fire = callback;
        delay = milliseconds;
        return { unref };
      },
    });
    return { done, exit, log, unref, fire: () => fire?.(), delay: () => delay };
  }

  it("logs a failed shutdown and exits non-zero instead of rejecting", async () => {
    const shutdown = supervised(async () => {
      throw new Error("pool.end failed");
    });

    await expect(shutdown.done).resolves.toBeUndefined();
    expect(shutdown.exit).toHaveBeenCalledWith(1);
    expect(shutdown.log).toHaveBeenCalledWith(
      "error",
      expect.any(String),
      expect.objectContaining({ event: "executor_shutdown_failed" }),
    );
  });

  it("exits non-zero at a hard deadline after the grace period, without holding the process open", async () => {
    const shutdown = supervised(() => new Promise<void>(() => undefined));

    expect(shutdown.delay()).toBe(1_000 + SHUTDOWN_HARD_DEADLINE_MARGIN_MS);
    expect(shutdown.unref).toHaveBeenCalledOnce();
    expect(shutdown.exit).not.toHaveBeenCalled();
    shutdown.fire();
    expect(shutdown.exit).toHaveBeenCalledWith(1);
    expect(shutdown.log).toHaveBeenCalledWith(
      "error",
      expect.any(String),
      expect.objectContaining({ event: "executor_shutdown_deadline_exceeded" }),
    );
  });

  it("leaves a shutdown that finishes to exit on its own", async () => {
    const shutdown = supervised(async () => undefined);

    await shutdown.done;
    expect(shutdown.exit).not.toHaveBeenCalled();
  });
});
