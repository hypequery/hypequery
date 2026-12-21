import type { ReadonlyLevel } from "@hypequery-app/execution-contract";
import { Agent as HttpAgent, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";

/**
 * A ClickHouse user's effective `readonly` level, which decides the settings
 * the executor may send. Measured against ClickHouse 26.9.
 */
export type { ReadonlyLevel };

export type ReadonlyProbe = (connection: {
  readonly host: string;
  readonly database: string;
  readonly username: string;
  readonly password: string;
  readonly agent?: HttpAgent | HttpsAgent;
  /** A tighter bound than the default, when the caller's own budget is shorter. */
  readonly timeoutMs?: number;
}) => Promise<ReadonlyLevel>;

const PROBE_QUERY = "SELECT getSetting('readonly') FORMAT TabSeparated";
const PROBE_TIMEOUT_MS = 5_000;
const MAX_PROBE_RESPONSE_BYTES = 64;

/**
 * Thrown for any answer other than a level; the caller reports it closed.
 * `transportCode` is set when ClickHouse never answered (`TIMEOUT`); without
 * it, ClickHouse answered and the answer was not a level. A socket failure
 * rejects with Node's own error, which carries its `code`.
 */
export class ReadonlyProbeError extends Error {
  constructor(readonly transportCode?: string) {
    super("Could not read the ClickHouse user's readonly level.");
    this.name = "ReadonlyProbeError";
  }
}

/**
 * Asks ClickHouse for the user's `readonly` level with no settings attached, so
 * it succeeds at every level. It goes through the pool's own agent, so the
 * network guard applies to it exactly as it does to queries.
 */
export const probeReadonlyLevel: ReadonlyProbe = async (connection) => {
  const started = Date.now();
  const cap = connection.timeoutMs;
  try {
    return await probeOnce(connection, Math.min(PROBE_TIMEOUT_MS, cap ?? PROBE_TIMEOUT_MS));
  } catch (error) {
    // A service waking from idle (ClickHouse Cloud) can take several seconds to accept the
    // first request: measured at 7.2 s, then 0.15 s. Ask once more, with more time, when
    // nothing answered; a refusal or a wrong answer is final.
    if (!unanswered(error)) throw error;
    const left = cap === undefined ? WAKE_TIMEOUT_MS : cap - (Date.now() - started);
    if (left < 1_000) throw error;
    return probeOnce(connection, Math.min(WAKE_TIMEOUT_MS, left));
  }
};

/** Time for the second probe: enough for an idle service to wake. */
const WAKE_TIMEOUT_MS = 15_000;
const SOCKET_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "ECONNABORTED",
]);

/** ClickHouse never answered: the probe timed out or the socket failed. */
function unanswered(error: unknown) {
  if (error instanceof ReadonlyProbeError) return error.transportCode === "TIMEOUT";
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && SOCKET_CODES.has(code);
}

const probeOnce = (connection: Parameters<ReadonlyProbe>[0], timeoutMs: number) =>
  new Promise<ReadonlyLevel>((resolve, reject) => {
    const url = new URL(connection.host);
    url.searchParams.set("database", connection.database);
    const secure = url.protocol === "https:";
    const request = (secure ? httpsRequest : httpRequest)(
      url,
      {
        method: "POST",
        ...(connection.agent ? { agent: connection.agent } : {}),
        headers: {
          Authorization: `Basic ${Buffer.from(`${connection.username}:${connection.password}`).toString("base64")}`,
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Length": Buffer.byteLength(PROBE_QUERY),
        },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("error", reject);
        response.on("data", (chunk: string) => {
          body += chunk;
          if (body.length > MAX_PROBE_RESPONSE_BYTES) {
            // Settle first; destroying without an error emits nothing further.
            reject(new ReadonlyProbeError());
            response.destroy();
          }
        });
        response.on("end", () => {
          const level = body.trim();
          const ok = (response.statusCode ?? 500) >= 200 && (response.statusCode ?? 500) < 300;
          if (ok && (level === "0" || level === "1" || level === "2")) {
            resolve(Number(level) as ReadonlyLevel);
          } else {
            reject(new ReadonlyProbeError());
          }
        });
      },
    );
    request.setTimeout(timeoutMs, () => request.destroy(new ReadonlyProbeError("TIMEOUT")));
    request.on("error", reject);
    request.end(PROBE_QUERY);
  });
