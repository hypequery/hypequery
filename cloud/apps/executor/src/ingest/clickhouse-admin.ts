import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { StoreAdminCredential } from "./configuration.js";

/**
 * The ingest worker's connection to an upload store, as its admin
 * user, over ClickHouse's HTTP interface. `node:http` rather than `fetch`:
 * a large `INSERT … SELECT FROM s3(…)` answers only when it finishes, past
 * fetch's fixed five-minute header timeout.
 */
export interface StoreAdmin {
  /** A statement with no result (DDL, INSERT). */
  command(sql: string): Promise<void>;
  /** Rows as arrays, in column order (`JSONCompact`). */
  rows<T extends readonly unknown[] = unknown[]>(sql: string): Promise<T[]>;
  /** Rows as objects keyed by column (`JSON`). */
  objects(sql: string): Promise<Record<string, unknown>[]>;
}

/**
 * A failure ClickHouse reported. `code` is its numeric error code; the
 * message stays internal (it can quote SQL), so only the code is logged.
 */
export class ClickHouseError extends Error {
  constructor(
    readonly code: number | null,
    readonly httpStatus: number | null,
    message: string,
  ) {
    super(message);
    this.name = "ClickHouseError";
  }
}

/** Codes this module and the worker name. */
export const CLICKHOUSE_CODES = Object.freeze({
  TABLE_ALREADY_EXISTS: 57,
  UNKNOWN_TABLE: 60,
  UNKNOWN_DATABASE: 81,
  AUTHENTICATION_FAILED: 516,
});

export interface StoreAdminOptions {
  /** Per statement, in milliseconds. */
  readonly timeoutMs?: number;
  /** ClickHouse settings sent with every statement, as query parameters. */
  readonly settings?: Readonly<Record<string, string>>;
}

const DEFAULT_TIMEOUT_MS = 30 * 60_000;

export function createStoreAdmin(
  credential: StoreAdminCredential,
  { timeoutMs = DEFAULT_TIMEOUT_MS, settings = {} }: StoreAdminOptions = {},
): StoreAdmin {
  async function post(sql: string, format: "JSON" | "JSONCompact" | null) {
    const url = new URL(credential.url);
    // Errors arrive as an HTTP status, never mid-body after a 200.
    url.searchParams.set("wait_end_of_query", "1");
    for (const [name, value] of Object.entries(settings)) url.searchParams.set(name, value);
    if (format) url.searchParams.set("default_format", format);
    const body = await send(url, credential, sql, timeoutMs);
    return body;
  }
  return {
    async command(sql) {
      await post(sql, null);
    },
    async rows<T extends readonly unknown[]>(sql: string) {
      const body = await post(sql, "JSONCompact");
      return (JSON.parse(body) as { data: T[] }).data;
    },
    async objects(sql) {
      const body = await post(sql, "JSON");
      return (JSON.parse(body) as { data: Record<string, unknown>[] }).data;
    },
  };
}

function send(url: URL, credential: StoreAdminCredential, sql: string, timeoutMs: number) {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<string>((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "X-ClickHouse-User": credential.username,
          "X-ClickHouse-Key": credential.password,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          const status = res.statusCode ?? 0;
          const header = res.headers["x-clickhouse-exception-code"];
          if (status >= 200 && status < 300 && !header) return resolve(body);
          const code = Number(
            (Array.isArray(header) ? header[0] : header) ?? /Code: (\d+)/.exec(body)?.[1],
          );
          reject(
            new ClickHouseError(
              Number.isSafeInteger(code) ? code : null,
              status,
              body.slice(0, 2_000).trim() || `HTTP ${status}`,
            ),
          );
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("ClickHouse request timed out.")));
    req.on("error", reject);
    req.end(sql);
  });
}
