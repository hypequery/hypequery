/**
 * The execution service: HTTP, semantic execution and connection queries.
 * `server.ts` imports this module for the default role (`execute`).
 */
import { Pool } from "pg";
import { executorConfiguration } from "./configuration.js";
import { createAdmissionController } from "./admission.js";
import { createSemanticExecutionHandler } from "./execution.js";
import { createConnectionQueryHandler } from "./connection-queries.js";
import { survivePoolErrors } from "./database-pool.js";
import { createExecutorHttpServer } from "./http-server.js";
import { createExecutorLifecycle } from "./lifecycle.js";
import { writeOperationalLog } from "./operational-logs.js";
import { secretDecryptorFromEnvironment } from "./secrets.js";
import { createExecutorService } from "./service.js";
import { shutdownExecutor, superviseShutdown } from "./shutdown.js";
import { probeStateReadiness, type SqlClient } from "./state.js";
import { observeAdmission } from "./telemetry.js";
import { startExecutorTelemetry } from "./telemetry-sdk.js";

// First, so every span and instrument below reaches the registered SDK. A
// no-op unless an OTLP endpoint is configured (docs/observability-slos.md).
const telemetry = startExecutorTelemetry(process.env);
const configuration = executorConfiguration(process.env);
// The executor's read-only role.
const pool = new Pool({
  connectionString: configuration.databaseUrl,
  application_name: "hypequery-executor",
  max: configuration.databasePool.max,
  connectionTimeoutMillis: configuration.databasePool.connectionTimeoutMs,
  query_timeout: configuration.databasePool.queryTimeoutMs,
});
// A dropped idle connection must not take the executor down with it.
survivePoolErrors(pool);
const sql: SqlClient = {
  async query<T>(text: string, values: readonly unknown[]) {
    const result = await pool.query(text, [...values]);
    return { rows: result.rows as T[] };
  },
};
const admission = createAdmissionController(configuration.admission);
observeAdmission(() => admission.snapshot());
const decryptor = secretDecryptorFromEnvironment(process.env);
const execution = createSemanticExecutionHandler({
  sql,
  decryptor,
  admission,
  maxOpenConnectionsPerPool: configuration.admission.maxConcurrentPerProject,
  queryLimits: configuration.queryLimits,
  allowPrivateClickHouse: configuration.allowPrivateClickHouse,
  networkPolicy: configuration.networkPolicy,
});

// Decision 0021: the app's own read-only queries through a stored connection, so
// the web tier never holds a decrypted ClickHouse credential.
const connectionQueries = createConnectionQueryHandler({
  sql,
  decryptor,
  allowPrivateClickHouse: configuration.allowPrivateClickHouse,
  networkPolicy: configuration.networkPolicy,
});

// Serving, draining, closed: one record the service and shutdown both read.
const lifecycle = createExecutorLifecycle();

const service = createExecutorService({
  token: configuration.token,
  lifecycle,
  handle: execution,
  compile: execution.compile,
  connectionQueries,
  // Every slot plus every waiter. Anything past that would be waiting in front
  // of admission, where nothing bounds it.
  maxInFlight: configuration.admission.maxConcurrent + configuration.admission.maxQueued,
  // Every table the executor reads, so a missing grant fails readiness.
  ready: async () => {
    await probeStateReadiness(sql);
    return true;
  },
  close: async () => {
    await execution.close();
    await connectionQueries.close();
    await pool.end();
  },
});

const { server, activeRequests } = createExecutorHttpServer(service);

server.listen(configuration.port, configuration.host);

/**
 * Drain, then wait, then stop.
 *
 * `/readyz` starts failing immediately so the platform stops routing new work,
 * while requests already accepted are given the grace window to finish. Closing
 * the listener straight away would cut off queries the worker had already told
 * ClickHouse to run.
 */
let shutdownPromise: Promise<void> | undefined;

async function performShutdown() {
  const report = await shutdownExecutor({
    service,
    server,
    activeRequests,
    graceMs: configuration.shutdownGraceMs,
  });
  // The stack counts forced shutdowns and charts drain time from this line.
  writeOperationalLog(report.forced ? "warn" : "info", "Executor shutdown completed.", report);
  // After the drain, so the last invocations' spans and metrics are exported.
  await telemetry.shutdown();
}

function shutdown() {
  // A failed shutdown is logged and exits non-zero rather than becoming an
  // unhandled rejection, and one that hangs is ended at a hard deadline.
  shutdownPromise ??= superviseShutdown({
    run: performShutdown,
    graceMs: configuration.shutdownGraceMs,
    exit: (code) => process.exit(code),
    log: writeOperationalLog,
  });
  return shutdownPromise;
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
