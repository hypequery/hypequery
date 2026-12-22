import { getStoredClickHouseConnection } from "@/lib/clickhouse/connection-store";
import {
  ClickHouseConnectionError,
  queryClickHouse,
  savedConnectionUnusable,
} from "@/lib/clickhouse/test-connection";
import { ExecutorConnectionError } from "@/lib/execution/executor-connection-client";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";

/**
 * What one ping of a project's ClickHouse found:
 * - `ok`: ClickHouse answered (an idle ClickHouse Cloud service is awake now).
 * - `unreachable`: ClickHouse didn't answer: host, network or a service that
 *   didn't wake in time.
 * - `rejected`: ClickHouse answered but refused the saved user, or the saved
 *   connection couldn't be opened.
 * - `unavailable`: hypequery's execution service couldn't run the ping, so
 *   ClickHouse wasn't tried.
 * - `not-configured`: nothing is saved; `skipped`: the hosted upload store,
 *   which hypequery runs and never idles.
 */
export type ConnectionWakeStatus =
  "ok" | "unreachable" | "rejected" | "unavailable" | "not-configured" | "skipped";

export type ConnectionWakeOutcome = {
  readonly status: ConnectionWakeStatus;
  readonly message?: string;
};

/**
 * Long enough for an idle ClickHouse Cloud service to resume (usually well
 * under 30 s), under the executor's 60 s cap for one connection query.
 */
export const WAKE_TIMEOUT_MS = 45_000;
/** A project that just answered isn't pinged again for this long. */
const FRESH_MS = 60_000;

type Entry = { readonly at: number; readonly outcome: Promise<ConnectionWakeOutcome> };
const recent = new Map<string, Entry>();

export type WakeDependencies = {
  readonly now?: () => number;
  readonly query?: typeof queryClickHouse;
  readonly stored?: typeof getStoredClickHouseConnection;
};

/**
 * Pings the project's saved ClickHouse with `SELECT 1`, which also resumes a
 * ClickHouse Cloud service that has gone idle. Pings for one project share a
 * query while it runs (several tabs opening at once), and an answer is reused
 * for a minute; a failure is never reused, so a retry always tries again.
 */
export function wakeProjectConnection(
  target: ProvisionedDeploymentTarget,
  dependencies: WakeDependencies = {},
): Promise<ConnectionWakeOutcome> {
  const now = dependencies.now ?? Date.now;
  const key = target.project.id;
  const cached = recent.get(key);
  if (cached && now() - cached.at < FRESH_MS) return cached.outcome;

  const outcome: Promise<ConnectionWakeOutcome> = ping(target, dependencies).then(
    (result) => {
      // A slower, older ping never replaces a newer one's entry.
      if (recent.get(key)?.outcome !== outcome) return result;
      if (result.status !== "ok") recent.delete(key);
      else recent.set(key, { at: now(), outcome });
      return result;
    },
    (error: unknown) => {
      // The saved connection couldn't be read: the next ping reads it again.
      if (recent.get(key)?.outcome === outcome) recent.delete(key);
      throw error;
    },
  );
  // In flight: a second ping for this project waits on the same query.
  recent.set(key, { at: now(), outcome });
  return outcome;
}

/** Forgets every remembered ping (tests). */
export function resetConnectionWakeCache() {
  recent.clear();
}

async function ping(
  target: ProvisionedDeploymentTarget,
  dependencies: WakeDependencies,
): Promise<ConnectionWakeOutcome> {
  const stored = await (dependencies.stored ?? getStoredClickHouseConnection)(target.target);
  if (!stored) return { status: "not-configured" };
  if (stored.hostedUpload) return { status: "skipped" };

  try {
    await (dependencies.query ?? queryClickHouse)(stored, "SELECT 1", {
      maxBytes: 1_024,
      timeoutMs: WAKE_TIMEOUT_MS,
    });
    return { status: "ok" };
  } catch (error) {
    return classify(error);
  }
}

function classify(error: unknown): ConnectionWakeOutcome {
  if (!(error instanceof ClickHouseConnectionError)) {
    return { status: "unavailable", message: "hypequery couldn't check ClickHouse." };
  }
  const message = error.message;
  if (savedConnectionUnusable(error)) return { status: "rejected", message };
  // The execution service refused or wasn't reached: ClickHouse wasn't tried.
  if (error.cause instanceof ExecutorConnectionError) return { status: "unavailable", message };
  if (error.kind === "access") return { status: "rejected", message };
  // ClickHouse answered `SELECT 1` with an error of its own: it is reachable.
  if (error.kind === "query") return { status: "ok" };
  return { status: "unreachable", message };
}
