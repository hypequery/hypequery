import type { Pool } from "pg";
import { writeOperationalLog } from "./operational-logs.js";

/**
 * Keeps the executor up when an idle database connection drops. Neon closes
 * idle connections, and a network change can reset them; pg reports that on
 * the pool, and with no listener Node treats it as an unhandled `error`
 * event and exits. The pool has already discarded the broken client and opens
 * a new one on the next query, so a warning is all that's needed.
 */
export function survivePoolErrors(
  pool: Pick<Pool, "on">,
  log: typeof writeOperationalLog = writeOperationalLog,
) {
  pool.on("error", (error: Error & { code?: string }) => {
    log("warn", "Executor database connection dropped while idle.", {
      event: "executor_database_idle_error",
      code: error.code ?? null,
      message: error.message,
    });
  });
}
