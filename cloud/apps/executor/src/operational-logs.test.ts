import { afterEach, describe, expect, it, vi } from "vitest";
import {
  consoleExecutorOperationalLogger,
  formatOperationalLog,
  writeOperationalLog,
} from "./operational-logs.js";

describe("operational logs", () => {
  afterEach(() => vi.restoreAllMocks());

  it("formats one event as a single JSON line", () => {
    const line = formatOperationalLog("warn", "Executor admission refused.", {
      event: "executor_admission_refused",
      reason: "queue-full",
      queued: 64,
    });

    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({
      level: "warn",
      message: "Executor admission refused.",
      event: "executor_admission_refused",
      reason: "queue-full",
      queued: 64,
    });
  });

  it("writes each level to the matching console stream", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    writeOperationalLog("info", "a", { event: "a" });
    writeOperationalLog("warn", "b", { event: "b" });
    writeOperationalLog("error", "c", { event: "c" });

    expect(info).toHaveBeenCalledWith(JSON.stringify({ level: "info", message: "a", event: "a" }));
    expect(warn).toHaveBeenCalledWith(JSON.stringify({ level: "warn", message: "b", event: "b" }));
    expect(error).toHaveBeenCalledWith(
      JSON.stringify({ level: "error", message: "c", event: "c" }),
    );
  });

  it("logs failed invocations at error level and completed ones at info", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const base = {
      requestId: "r",
      traceId: null,
      dataset: "orders",
      activationRevision: "a".repeat(64),
      durationMs: 3,
    } as const;

    consoleExecutorOperationalLogger({
      ...base,
      event: "executor_invocation_completed",
      outcomeCategory: "success",
    });
    consoleExecutorOperationalLogger({
      ...base,
      event: "executor_invocation_failed",
      outcomeCategory: "unexpected-internal-failure",
    });

    expect(JSON.parse(String(info.mock.calls[0]![0]))).toMatchObject({
      event: "executor_invocation_completed",
      outcomeCategory: "success",
    });
    expect(JSON.parse(String(error.mock.calls[0]![0]))).toMatchObject({
      level: "error",
      event: "executor_invocation_failed",
      outcomeCategory: "unexpected-internal-failure",
    });
  });
});
