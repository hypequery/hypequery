import { CloudExecutionContractError } from "./errors.js";
import { isCloudProjectId } from "./project-id.js";

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).byteLength;

/**
 * The app's own read-only queries against a customer's *stored* ClickHouse
 * connection: discovery, sample values, grain and join checks, measure checks,
 * query history, the connection access probe. Decision 0021.
 *
 * The web tier used to decrypt the stored password to run these itself, so a
 * compromise of the internet-facing tier was a compromise of every customer's
 * credential. Now only the executor decrypts. The web tier sends the query and
 * the target here; the password never leaves this service.
 *
 * What this does **not** stop: a caller holding the executor token can still
 * run read-only SQL through a stored connection while it holds that token. It
 * stops the credential itself being taken away and used later, elsewhere,
 * which is what made Railway's incident (reported 2026-11-10) expensive.
 */
export const CLOUD_CONNECTION_QUERY_PATH = "/v1/connection-queries";

export const MAX_CONNECTION_QUERY_BODY_BYTES = 512 * 1024;
export const MAX_CONNECTION_QUERY_SQL_BYTES = 256 * 1024;
export const MAX_CONNECTION_QUERY_RESPONSE_BYTES = 16 * 1024 * 1024;
export const MAX_CONNECTION_QUERY_TIMEOUT_MS = 60_000;
const MAX_SETTINGS = 64;
const MAX_PARAMS = 64;
const MAX_PARAM_BYTES = 64 * 1024;

/**
 * URL parameters ClickHouse reads as something other than a per-query setting,
 * or that change who the query runs as or what it can do. Never forwarded:
 * the executor sets `database` and `readonly` itself, and the rest have no
 * use in a read-only probe.
 */
const RESERVED_SETTING_NAMES = new Set([
  "database",
  "user",
  "password",
  "quota_key",
  // Who the query runs as: a granted role outside the user's defaults, another
  // user, or another settings profile.
  "role",
  "impersonate_user",
  "profile",
  "query",
  "query_id",
  "session_id",
  "session_timeout",
  "session_check",
  "close_session",
  "client_protocol_version",
  "default_format",
  "compress",
  "decompress",
  "buffer_size",
  "wait_end_of_query",
  "http_native_compression_disable_checksumming_on_decompress",
]);

const SETTING_NAME = /^[a-z][a-z0-9_]{0,127}$/;
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * The app database project ID, as in the semantic execution envelope: never
 * a slug or a protocol target. The executor derives the organisation, the
 * connection and its secret from authoritative state.
 */
export interface CloudConnectionTarget {
  readonly projectId: string;
}

export interface CloudConnectionQueryRequest {
  readonly requestId: string;
  readonly target: CloudConnectionTarget;
  readonly sql: string;
  readonly settings: Readonly<Record<string, string | number>>;
  readonly params: Readonly<Record<string, string>>;
  readonly maxBytes: number;
  readonly timeoutMs: number;
}

/**
 * The raw outcome, for the web tier to classify exactly as it classifies a
 * direct query. `answered` is ClickHouse's HTTP response (any status), and
 * `unreachable` is a transport failure named by its Node error code.
 */
export type CloudConnectionQueryResponse =
  | {
      readonly ok: true;
      readonly outcome: "answered";
      readonly status: number;
      readonly exceptionCode: number | null;
      readonly body: string;
    }
  | {
      readonly ok: true;
      readonly outcome: "unreachable";
      /** `ENOTFOUND`, `ECONNREFUSED`, a TLS code, `TIMEOUT`, `DEADLINE`, `TOO_LARGE`, `BLOCKED`. */
      readonly code: string;
    }
  | {
      readonly ok: false;
      /** The executor refused before reaching ClickHouse. */
      readonly code: CloudConnectionRefusalCode;
    };

export type CloudConnectionRefusalCode =
  | "HQ_EXEC_UNAUTHORIZED"
  | "HQ_EXEC_BODY_INVALID"
  | "HQ_EXEC_BODY_TOO_LARGE"
  | "HQ_EXEC_TARGET_NOT_FOUND"
  | "HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED"
  | "HQ_EXEC_CONNECTION_UNAVAILABLE"
  | "HQ_EXEC_DRAINING"
  | "HQ_EXEC_SATURATED"
  | "HQ_EXEC_INVOCATION_FAILED";

function invalid(path: string, summary: string): never {
  throw new CloudExecutionContractError("HQ_EXEC_BODY_INVALID", path, summary);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    invalid(path, "expected an object");
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], path: string) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      // The key came from the caller: name only the object that carried it.
      throw new CloudExecutionContractError("HQ_EXEC_UNKNOWN_FIELD", path, "has an unknown field");
    }
  }
}

function matching(value: unknown, pattern: RegExp, path: string): string {
  if (typeof value !== "string" || !pattern.test(value)) invalid(path, "invalid");
  return value;
}

function boundedInteger(value: unknown, min: number, max: number, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    invalid(path, "out of range");
  }
  return value;
}

function projectId(value: unknown, path: string): string {
  if (!isCloudProjectId(value)) invalid(path, "invalid");
  return value;
}

function target(value: unknown, path: string): CloudConnectionTarget {
  const raw = record(value, path);
  exactKeys(raw, ["projectId"], path);
  return Object.freeze({
    projectId: projectId(raw.projectId, `${path}.projectId`),
  });
}

function parseJson(body: Uint8Array | string): unknown {
  const bytes = typeof body === "string" ? byteLength(body) : body.byteLength;
  if (bytes > MAX_CONNECTION_QUERY_BODY_BYTES) {
    throw new CloudExecutionContractError("HQ_EXEC_BODY_TOO_LARGE", "$", "body is too large");
  }
  try {
    return JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body));
  } catch {
    return invalid("$", "not JSON");
  }
}

export function validateCloudConnectionQueryRequest(value: unknown): CloudConnectionQueryRequest {
  const raw = record(value, "$");
  exactKeys(
    raw,
    ["requestId", "target", "sql", "settings", "params", "maxBytes", "timeoutMs"],
    "$",
  );
  if (
    typeof raw.sql !== "string" ||
    raw.sql.length === 0 ||
    byteLength(raw.sql) > MAX_CONNECTION_QUERY_SQL_BYTES
  ) {
    invalid("$.sql", "invalid");
  }

  const settings: Record<string, string | number> = {};
  const rawSettings = raw.settings === undefined ? {} : record(raw.settings, "$.settings");
  if (Object.keys(rawSettings).length > MAX_SETTINGS) invalid("$.settings", "too many");
  for (const [name, setting] of Object.entries(rawSettings)) {
    // A name is the caller's text until it matches SETTING_NAME, so a refused
    // name is reported at $.settings and only a matching one enters a path.
    if (!SETTING_NAME.test(name) || RESERVED_SETTING_NAMES.has(name) || name.startsWith("param_")) {
      invalid("$.settings", "has a setting that is not forwardable");
    }
    const path = `$.settings.${name}`;
    if (typeof setting === "number") {
      if (!Number.isFinite(setting)) invalid(path, "invalid");
    } else if (typeof setting !== "string" || setting.length > 1_024) {
      invalid(path, "invalid");
    }
    settings[name] = setting;
  }

  const params: Record<string, string> = {};
  const rawParams = raw.params === undefined ? {} : record(raw.params, "$.params");
  if (Object.keys(rawParams).length > MAX_PARAMS) invalid("$.params", "too many");
  for (const [name, param] of Object.entries(rawParams)) {
    // As with settings, only a name that matches PARAM_NAME enters a path.
    if (!PARAM_NAME.test(name)) invalid("$.params", "has an invalid parameter name");
    if (typeof param !== "string" || byteLength(param) > MAX_PARAM_BYTES) {
      invalid(`$.params.${name}`, "invalid");
    }
    params[name] = param;
  }

  return Object.freeze({
    requestId: matching(raw.requestId, REQUEST_ID, "$.requestId"),
    target: target(raw.target, "$.target"),
    sql: raw.sql,
    settings: Object.freeze(settings),
    params: Object.freeze(params),
    maxBytes: boundedInteger(raw.maxBytes, 1, MAX_CONNECTION_QUERY_RESPONSE_BYTES, "$.maxBytes"),
    timeoutMs: boundedInteger(raw.timeoutMs, 1, MAX_CONNECTION_QUERY_TIMEOUT_MS, "$.timeoutMs"),
  });
}

export function parseCloudConnectionQueryRequestBody(
  body: Uint8Array | string,
): CloudConnectionQueryRequest {
  return validateCloudConnectionQueryRequest(parseJson(body));
}

const REFUSAL_CODES = new Set<CloudConnectionRefusalCode>([
  "HQ_EXEC_UNAUTHORIZED",
  "HQ_EXEC_BODY_INVALID",
  "HQ_EXEC_BODY_TOO_LARGE",
  "HQ_EXEC_TARGET_NOT_FOUND",
  "HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED",
  "HQ_EXEC_CONNECTION_UNAVAILABLE",
  "HQ_EXEC_DRAINING",
  "HQ_EXEC_SATURATED",
  "HQ_EXEC_INVOCATION_FAILED",
]);

function refusal(raw: Record<string, unknown>) {
  exactKeys(raw, ["ok", "code"], "$");
  if (!REFUSAL_CODES.has(raw.code as CloudConnectionRefusalCode)) invalid("$.code", "unknown");
  return Object.freeze({ ok: false as const, code: raw.code as CloudConnectionRefusalCode });
}

/** For the web tier: anything else is treated as an executor fault. */
export function validateCloudConnectionQueryResponse(value: unknown): CloudConnectionQueryResponse {
  const raw = record(value, "$");
  if (raw.ok === false) return refusal(raw);
  if (raw.ok !== true) invalid("$.ok", "invalid");
  if (raw.outcome === "answered") {
    exactKeys(raw, ["ok", "outcome", "status", "exceptionCode", "body"], "$");
    if (typeof raw.body !== "string") invalid("$.body", "invalid");
    return Object.freeze({
      ok: true as const,
      outcome: "answered" as const,
      status: boundedInteger(raw.status, 100, 599, "$.status"),
      exceptionCode:
        raw.exceptionCode === null
          ? null
          : boundedInteger(raw.exceptionCode, 0, 1_000_000, "$.exceptionCode"),
      body: raw.body,
    });
  }
  if (raw.outcome === "unreachable") {
    exactKeys(raw, ["ok", "outcome", "code"], "$");
    return Object.freeze({
      ok: true as const,
      outcome: "unreachable" as const,
      code: matching(raw.code, /^[A-Z0-9_]{1,64}$/, "$.code"),
    });
  }
  return invalid("$.outcome", "unknown");
}
