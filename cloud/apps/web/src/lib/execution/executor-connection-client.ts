import { randomUUID } from "node:crypto";
import {
  CLOUD_CONNECTION_QUERY_PATH,
  MAX_CONNECTION_QUERY_RESPONSE_BYTES,
  validateCloudConnectionQueryResponse,
  type CloudConnectionQueryResponse,
  type CloudConnectionRefusalCode,
  type CloudConnectionTarget,
} from "@hypequery-app/execution-contract";
import { resolveExecutionPool, type ExecutionPool } from "./executor-destination";

/**
 * The app's own read-only queries through a saved connection, sent to the
 * executor, which alone can decrypt the credential (decision 0021).
 */
type ExecutorConnectionErrorCode = CloudConnectionRefusalCode | "HQ_CLOUD_EXECUTOR_UNREACHABLE";

/**
 * The executor couldn't use the saved connection itself, so it never tried
 * ClickHouse: saying ClickHouse "could not be reached" would send people to
 * check the wrong thing.
 */
const SAVED_CONNECTION_UNUSABLE: Partial<Record<ExecutorConnectionErrorCode, string>> = {
  HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED: "No ClickHouse connection has been saved.",
  HQ_EXEC_TARGET_NOT_FOUND: "hypequery couldn't find this project's saved ClickHouse connection.",
  HQ_EXEC_CONNECTION_UNAVAILABLE:
    "hypequery couldn't open this project's saved ClickHouse connection. Save it again under Settings › Connection.",
};

const BUSY = "The execution service is busy. Try again shortly.";
const UNREACHABLE =
  "hypequery couldn't reach ClickHouse through the execution service. Try again shortly.";

function messageFor(code: ExecutorConnectionErrorCode): string {
  if (code === "HQ_EXEC_DRAINING" || code === "HQ_EXEC_SATURATED") return BUSY;
  return SAVED_CONNECTION_UNUSABLE[code] ?? UNREACHABLE;
}

export class ExecutorConnectionError extends Error {
  constructor(readonly code: ExecutorConnectionErrorCode) {
    super(messageFor(code));
    this.name = "ExecutorConnectionError";
  }

  /** True when ClickHouse was never tried because the saved connection couldn't be used. */
  get savedConnectionUnusable(): boolean {
    return this.code in SAVED_CONNECTION_UNUSABLE;
  }
}

export interface ExecutorConnectionDependencies {
  readonly pool?: ExecutionPool;
  readonly fetch?: typeof globalThis.fetch;
}

async function post(
  path: string,
  target: CloudConnectionTarget,
  body: unknown,
  timeoutMs: number,
  dependencies: ExecutorConnectionDependencies,
): Promise<unknown> {
  const pool = dependencies.pool ?? resolveExecutionPool(target);
  const doFetch = dependencies.fetch ?? globalThis.fetch;
  const endpoint = new URL(path.replace(/^\//, ""), `${pool.url.href.replace(/\/?$/, "/")}`);
  let text: string;
  try {
    const response = await doFetch(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${pool.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      // The destination is resolved server-side; a redirect is never followed.
      redirect: "error",
    });
    // Bounded at the source: the executor stops reading ClickHouse at `maxBytes`.
    // The timeout still runs here, so an answer that stalls is unreachable too.
    text = await response.text();
  } catch {
    throw new ExecutorConnectionError("HQ_CLOUD_EXECUTOR_UNREACHABLE");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ExecutorConnectionError("HQ_CLOUD_EXECUTOR_UNREACHABLE");
  }
}

export async function queryStoredConnection(
  target: CloudConnectionTarget,
  query: {
    readonly sql: string;
    readonly settings?: Readonly<Record<string, string | number>>;
    readonly params?: Readonly<Record<string, string>>;
    readonly maxBytes: number;
    readonly timeoutMs: number;
  },
  dependencies: ExecutorConnectionDependencies = {},
): Promise<Extract<CloudConnectionQueryResponse, { ok: true }>> {
  const raw = await post(
    CLOUD_CONNECTION_QUERY_PATH,
    target,
    {
      requestId: randomUUID(),
      target,
      sql: query.sql,
      settings: query.settings ?? {},
      params: query.params ?? {},
      maxBytes: Math.min(query.maxBytes, MAX_CONNECTION_QUERY_RESPONSE_BYTES),
      timeoutMs: query.timeoutMs,
    },
    // The executor's own timeout answers first; this only bounds a hung hop.
    query.timeoutMs + 5_000,
    dependencies,
  );
  let response: CloudConnectionQueryResponse;
  try {
    response = validateCloudConnectionQueryResponse(raw);
  } catch {
    throw new ExecutorConnectionError("HQ_EXEC_INVOCATION_FAILED");
  }
  if (!response.ok) throw new ExecutorConnectionError(response.code);
  return response;
}
