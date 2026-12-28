import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { MAX_CONNECTION_QUERY_TIMEOUT_MS } from "@hypequery-app/execution-contract";
import {
  CLICKHOUSE_ALLOWED_HOSTS,
  clickHouseNetworkPolicy,
  isBlockedNetworkAddress,
} from "@hypequery-app/execution-contract/network";
import { isHostedCloud } from "@/lib/entitlements/instance";
import {
  ExecutorConnectionError,
  queryStoredConnection,
} from "@/lib/execution/executor-connection-client";
import { withoutCredentials } from "@/lib/privacy/redact-credentials";
import { isExecutionPoolConfigured } from "@/lib/execution/executor-destination";
import {
  ACCESS_PROFILE_QUERY,
  parseAccessProfile,
  type ClickHouseAccessProfile,
} from "@hypequery/onboard-engine/access-profile";
import type { ClickHouseConnectionInput } from "@hypequery/onboard-engine/connection-input";
import {
  ClickHouseConnectionError,
  type ClickHouseQueryOptions,
} from "@hypequery/onboard-engine/clickhouse-query";
import {
  isStoredClickHouseConnection,
  type ClickHouseConnection,
  type StoredClickHouseConnection,
} from "./stored-connection";

export { isBlockedNetworkAddress };
// The transport throws the engine's error; its callers keep importing both from here.
export { ClickHouseConnectionError, type ClickHouseQueryOptions };

/**
 * The executor refused before trying ClickHouse: the saved connection was
 * missing or couldn't be opened. The error's message already says so.
 */
export function savedConnectionUnusable(error: ClickHouseConnectionError): boolean {
  return error.cause instanceof ExecutorConnectionError && error.cause.savedConnectionUnusable;
}

const CONNECTION_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 8_192;
// Reads the user's effective settings rather than a constant, so one round
// trip proves the credentials work and tells the app what the profile enforces.
const TEST_QUERY = ACCESS_PROFILE_QUERY;

/** ClickHouse's codes for a user it won't serve: denied, unknown, or bad credentials. */
const ACCESS_CODES = new Set([192, 497, 516]);
const MAX_MESSAGE_CHARS = 300;

/** What a failure says, wherever it is detected: directly, or by the executor. */
const MESSAGES = {
  timedOut: "Connection timed out. Check the host, port, and network access rules.",
  tooLarge: "ClickHouse returned an unexpectedly large response.",
  notPublic: "The ClickHouse host must resolve to a public network address.",
  overBudget: "ClickHouse query exceeded its time budget.",
} as const;

/**
 * A host this deployment may not reach. A self-hosted instance's operator can
 * open private hosts (decision 0034 §7), so the message says how.
 */
function notReachableMessage(): string {
  return isHostedCloud()
    ? MESSAGES.notPublic
    : `The ClickHouse host resolves to a private address. To allow it, list it in ${CLICKHOUSE_ALLOWED_HOSTS} for the web and executor services.`;
}

/** The host was refused before anything was sent to it, here or by the executor. */
export function hostNotAllowed(error: ClickHouseConnectionError): boolean {
  return error.message === notReachableMessage();
}

/** A URL's host without the brackets an IPv6 literal carries, for DNS, `isIP` and SNI. */
function bareHostname(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "");
}

/**
 * ClickHouse's own message, short enough to show: the first line, without the
 * "Code: N. DB::Exception:" prefix or the server version. It names the query's
 * tables and columns, never the host or credentials.
 */
export function clickHouseMessage(body: string): string {
  const line = body.trim().split("\n")[0] ?? "";
  const text = line
    .replace(/^Code:\s*\d+\.\s*/, "")
    .replace(/^DB::Exception:\s*/, "")
    .replace(/\s*\(version [^()]*(?:\([^()]*\))?\)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS - 1)}…` : text;
}

function connectionError(error: unknown) {
  if (error instanceof ClickHouseConnectionError) return error;

  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";

  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return new ClickHouseConnectionError("Could not resolve the ClickHouse host.");
  }
  if (code === "ECONNREFUSED") {
    return new ClickHouseConnectionError(
      "Connection was refused. Check the host, port, and network access rules.",
    );
  }
  if (
    code === "CERT_HAS_EXPIRED" ||
    code === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
    code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
  ) {
    return new ClickHouseConnectionError(
      "TLS verification failed. Check the certificate configured on the ClickHouse host.",
    );
  }

  return new ClickHouseConnectionError(
    "Could not connect to ClickHouse. Check the host and network access rules.",
  );
}

/**
 * ClickHouse's HTTP answer, as a body or the error it means. Shared by a direct
 * query and one relayed through the executor, so both read the same way.
 */
function classifyAnswer(status: number, exceptionCode: number, body: string): string {
  // ClickHouse answered with an error for this query: it was reachable. Its HTTP
  // status (404 for an unknown identifier, for example) says nothing about the host.
  const code = exceptionCode;
  if ((status < 200 || status >= 300) && Number.isSafeInteger(code) && code > 0) {
    const message = clickHouseMessage(body) || `ClickHouse error ${code}.`;
    throw new ClickHouseConnectionError(
      message,
      code,
      ACCESS_CODES.has(code) || status === 401 || status === 403 ? "access" : "query",
    );
  }
  if (status === 401 || status === 403) {
    throw new ClickHouseConnectionError(
      "Authentication failed. Check the username, password, and access grants.",
      undefined,
      "access",
    );
  }
  if (status === 404) {
    throw new ClickHouseConnectionError(
      "The ClickHouse HTTP endpoint was not found. Check the host and port.",
    );
  }
  if (status < 200 || status >= 300) {
    throw new ClickHouseConnectionError(
      `ClickHouse returned HTTP ${status}. Check the connection details.`,
    );
  }
  return body;
}

function queryAddress(
  url: URL,
  address: string,
  family: 4 | 6,
  input: ClickHouseConnectionInput,
  sql: string,
  options: ClickHouseQueryOptions,
) {
  return new Promise<string>((resolve, reject) => {
    const secure = url.protocol === "https:";
    const originalHostname = bareHostname(url);
    const makeRequest = secure ? httpsRequest : httpRequest;
    const request = makeRequest(
      {
        protocol: url.protocol,
        hostname: address,
        port: url.port || (secure ? 443 : 80),
        family,
        method: "POST",
        path: `${url.pathname}${url.search}`,
        servername: secure && !isIP(originalHostname) ? originalHostname : undefined,
        headers: {
          Accept: "text/tab-separated-values",
          Authorization: `Basic ${Buffer.from(`${input.username}:${input.password}`).toString("base64")}`,
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Length": Buffer.byteLength(sql),
          Host: url.host,
        },
      },
      (response) => {
        let body = "";
        let responseBytes = 0;

        response.setEncoding("utf8");
        // Destroying the request mid-response errors the response, not the request.
        response.on("error", reject);
        response.on("data", (chunk: string) => {
          responseBytes += Buffer.byteLength(chunk);
          if (responseBytes > options.maxBytes) {
            const error = new ClickHouseConnectionError(MESSAGES.tooLarge);
            reject(error);
            response.destroy(error);
            request.destroy(error);
            return;
          }
          body += chunk;
        });
        response.on("end", () => {
          try {
            resolve(
              classifyAnswer(
                response.statusCode ?? 500,
                Number(response.headers["x-clickhouse-exception-code"]),
                body,
              ),
            );
          } catch (error) {
            reject(error);
          }
        });
      },
    );

    const deadlineTimer =
      options.deadlineMs === undefined
        ? undefined
        : setTimeout(
            () => {
              request.destroy(new ClickHouseConnectionError(MESSAGES.overBudget));
            },
            Math.max(0, options.deadlineMs - Date.now()),
          );
    request.once("close", () => clearTimeout(deadlineTimer));
    request.setTimeout(options.timeoutMs, () => {
      request.destroy(new ClickHouseConnectionError(MESSAGES.timedOut));
    });
    request.on("error", reject);
    request.end(sql);
  });
}

/**
 * Runs one query against the user's ClickHouse over HTTP and returns the raw
 * body. The host must resolve to a public address, and the request is pinned
 * to the address that was checked, so DNS cannot be swapped in between.
 */
export async function queryClickHouse(
  input: ClickHouseConnection,
  sql: string,
  options: ClickHouseQueryOptions,
): Promise<string> {
  if (isStoredClickHouseConnection(input)) return queryStoredClickHouse(input, sql, options);
  return queryDirect(input, sql, options);
}

/** What the executor's transport outcome means, in the words a direct query would use. */
function unreachable(code: string): ClickHouseConnectionError {
  switch (code) {
    // The executor's own timer, or the socket's: either way the host never
    // answered (it stops the query at its readonly probe when that is so).
    case "TIMEOUT":
    case "ETIMEDOUT":
      return new ClickHouseConnectionError(MESSAGES.timedOut);
    case "TOO_LARGE":
      return new ClickHouseConnectionError(MESSAGES.tooLarge);
    case "BLOCKED":
      return new ClickHouseConnectionError(notReachableMessage());
    case "CANCELLED":
      return new ClickHouseConnectionError(MESSAGES.overBudget);
    default:
      return connectionError({ code });
  }
}

/**
 * A saved connection's query, run by the executor (decision 0021): the web
 * tier holds no password to send. Local development without an executor
 * decrypts with the local development key instead; production never does.
 */
async function queryStoredClickHouse(
  input: StoredClickHouseConnection,
  sql: string,
  options: ClickHouseQueryOptions,
): Promise<string> {
  const remaining =
    options.deadlineMs === undefined ? options.timeoutMs : options.deadlineMs - Date.now();
  if (remaining <= 0) {
    throw new ClickHouseConnectionError(MESSAGES.overBudget);
  }
  const timeoutMs = Math.min(options.timeoutMs, remaining, MAX_CONNECTION_QUERY_TIMEOUT_MS);

  if (!isExecutionPoolConfigured()) {
    const { decryptStoredConnectionForDevelopment } = await import("./connection-store");
    const plaintext = await decryptStoredConnectionForDevelopment(input.stored);
    if (!plaintext) throw new ClickHouseConnectionError("No ClickHouse connection has been saved.");
    return queryDirect(plaintext, sql, options);
  }

  let response;
  try {
    response = await queryStoredConnection(input.stored, {
      sql,
      ...(options.settings ? { settings: options.settings } : {}),
      ...(options.params ? { params: options.params } : {}),
      maxBytes: options.maxBytes,
      timeoutMs: Math.max(1, Math.ceil(timeoutMs)),
    });
  } catch (error) {
    if (error instanceof ExecutorConnectionError) {
      const wrapped = new ClickHouseConnectionError(error.message);
      wrapped.cause = error;
      throw wrapped;
    }
    throw error;
  }
  if (response.outcome === "unreachable") {
    // The executor has one timer. When the caller's deadline was the tighter
    // bound, running out of time is the budget, as it is for a direct query
    // (callers read that as a limit, not as an unreachable host).
    if (
      response.code === "TIMEOUT" &&
      options.deadlineMs !== undefined &&
      remaining <= options.timeoutMs
    ) {
      throw new ClickHouseConnectionError(MESSAGES.overBudget);
    }
    throw unreachable(response.code);
  }
  return classifyAnswer(response.status, response.exceptionCode ?? Number.NaN, response.body);
}

/**
 * A direct query's errors reach the assistant (`check_join`) and the logs; the
 * password the request was made with never does (0014 §5).
 */
function queryDirect(
  input: ClickHouseConnectionInput,
  sql: string,
  options: ClickHouseQueryOptions,
): Promise<string> {
  return withoutCredentials([input.password], () => queryDirectUnredacted(input, sql, options));
}

async function queryDirectUnredacted(
  input: ClickHouseConnectionInput,
  sql: string,
  options: ClickHouseQueryOptions,
): Promise<string> {
  let url: URL;
  try {
    url = new URL(input.host);
  } catch {
    throw new ClickHouseConnectionError("Enter a valid ClickHouse URL.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ClickHouseConnectionError("The ClickHouse host must use HTTP or HTTPS.");
  }
  if (url.username || url.password || url.hash) {
    throw new ClickHouseConnectionError(
      "Put credentials in the username and password fields, not in the host URL.",
    );
  }

  // Absent while the form lists databases before one is chosen: the user's server default applies.
  if (input.database) url.searchParams.set("database", input.database);
  for (const [name, value] of Object.entries(options.settings ?? {})) {
    url.searchParams.set(name, String(value));
  }
  for (const [name, value] of Object.entries(options.params ?? {})) {
    url.searchParams.set(`param_${name}`, value);
  }
  const hostname = bareHostname(url);

  const checkDeadline = () => {
    if (options.deadlineMs !== undefined && Date.now() >= options.deadlineMs)
      throw new ClickHouseConnectionError(MESSAGES.overBudget);
  };
  checkDeadline();
  let addresses: Array<{ address: string; family: number }>;
  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const resolution = lookup(hostname, { all: true, verbatim: true });
    addresses =
      options.deadlineMs === undefined
        ? await resolution
        : await Promise.race([
            resolution,
            new Promise<never>((_, reject) => {
              dnsTimer = setTimeout(
                () => reject(new ClickHouseConnectionError(MESSAGES.overBudget)),
                Math.max(0, options.deadlineMs! - Date.now()),
              );
            }),
          ]);
  } catch (error) {
    throw connectionError(error);
  } finally {
    clearTimeout(dnsTimer);
  }

  // Every address must be public or one a self-hosted operator has listed
  // (decision 0034 §7). One that is not refuses the host, as in the
  // executor's guard: a record set mixing public and private addresses is
  // how a host reaches inside the network.
  const policy = clickHouseNetworkPolicy(process.env);
  if (
    addresses.length === 0 ||
    addresses.some(({ address }) => !policy.permits(hostname, address))
  ) {
    throw new ClickHouseConnectionError(notReachableMessage());
  }

  let lastError: unknown;
  for (const { address, family } of addresses) {
    checkDeadline();
    if (family !== 4 && family !== 6) continue;

    try {
      return await queryAddress(url, address, family, input, sql, options);
    } catch (error) {
      // The server answered: another address would give the same answer, and rerun the query.
      if (error instanceof ClickHouseConnectionError && error.kind !== "connection") throw error;
      lastError = error;
    }
  }

  throw connectionError(lastError);
}

/** Tests the connection and returns what the user's ClickHouse profile enforces. */
export async function testClickHouseConnection(
  input: ClickHouseConnection,
): Promise<ClickHouseAccessProfile> {
  const body = await queryClickHouse(input, TEST_QUERY, {
    maxBytes: MAX_RESPONSE_BYTES,
    timeoutMs: CONNECTION_TIMEOUT_MS,
  });
  const profile = parseAccessProfile(body);
  if (!profile) {
    throw new ClickHouseConnectionError(
      "ClickHouse responded, but the connection test returned an unexpected result.",
    );
  }
  return profile;
}
