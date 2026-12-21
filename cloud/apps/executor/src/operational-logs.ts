import type { ProtocolSemanticInvocationFailureCategory } from "@hypequery/protocol";

export interface ExecutorInvocationEvent {
  readonly event: "executor_invocation_completed" | "executor_invocation_failed";
  /** Present for a compilation; an execution leaves it out. */
  readonly operation?: "compile";
  readonly requestId: string;
  readonly traceId: string | null;
  readonly dataset: string;
  readonly activationRevision: string;
  readonly durationMs: number;
  readonly outcomeCategory:
    "success" | ProtocolSemanticInvocationFailureCategory | "unexpected-internal-failure";
  readonly failureCode?: string;
}

export type ExecutorOperationalLogger = (event: ExecutorInvocationEvent) => void;

export type OperationalLogLevel = "info" | "warn" | "error";

/**
 * One operational event as a single line of JSON.
 *
 * Log collectors read stdout and stderr line by line, and their filters match
 * JSON fields.
 * `console.info(message, object)` would print the object over several lines,
 * which no filter can read as one event. Callers pass only allow-listed
 * fields: identifiers the app owns, closed categories, counts and durations.
 */
export function formatOperationalLog<E extends { readonly event: string }>(
  level: OperationalLogLevel,
  message: string,
  event: E,
): string {
  return JSON.stringify({ level, message, ...event });
}

export function writeOperationalLog<E extends { readonly event: string }>(
  level: OperationalLogLevel,
  message: string,
  event: E,
): void {
  const line = formatOperationalLog(level, message, event);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

export const consoleExecutorOperationalLogger: ExecutorOperationalLogger = (event) => {
  writeOperationalLog(
    event.event === "executor_invocation_failed" ? "error" : "info",
    "Executor invocation lifecycle.",
    event,
  );
};
