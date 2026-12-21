import {
  validateProtocolSemanticInvocationFailure,
  type ProtocolSemanticInvocationFailure,
} from "@hypequery/protocol";
import { contractError } from "./errors.js";
import { isCloudEventOperation } from "./event-operation.js";
import {
  parseCloudSemanticExecutionRequestBody,
  type CloudSemanticExecutionLimits,
  type CloudSemanticExecutionRequest,
} from "./request.js";

/**
 * The executor's compile route (decision 0031): the SQL a dataset query
 * would run, planned by Core's portable runtime with the same catalog, tenant
 * mapping, budgets and data-plane access checks as an execution, and run
 * nowhere. It takes the execution envelope unchanged, so what it compiles is
 * exactly what `/v1/semantic-invocations` would run for the same request.
 *
 * Unlike every other executor response this one carries SQL: physical tables,
 * columns, the tenant predicate and filter values. The app shows it only to the
 * members who may deploy models, never to an embed, an API key or an end user.
 */
export const CLOUD_SEMANTIC_COMPILE_PATH = "/v1/semantic-compilations";

/** One statement and its positional parameters, as ClickHouse receives them. */
export interface CloudCompiledStatement {
  readonly sql: string;
  /** JSON values: dates as ISO strings, 64-bit integers as decimal strings. */
  readonly parameters: readonly unknown[];
}

export interface CloudSemanticCompilation extends CloudCompiledStatement {
  readonly activationRevision: string;
  /** Run before the result query, e.g. a time axis guard, in order. */
  readonly preflight: readonly CloudCompiledStatement[];
}

export type CloudSemanticCompileResponse =
  | { readonly ok: true; readonly compilation: CloudSemanticCompilation }
  | { readonly ok: false; readonly failure: ProtocolSemanticInvocationFailure };

/** Far past any statement Core plans; bounds what the gateway will hold. */
export const MAX_COMPILED_SQL_BYTES = 512 * 1024;
const MAX_PARAMETERS = 10_000;
const MAX_PREFLIGHT = 16;
const utf8 = new TextEncoder();

/**
 * The execution envelope, for a dataset query only: funnels and retention
 * have no compile step in Core's runtime, so they are refused as not hosted
 * rather than half-answered.
 */
export function parseCloudSemanticCompileRequestBody(
  body: Uint8Array | string,
  options: { readonly limits?: Partial<CloudSemanticExecutionLimits> } = {},
): CloudSemanticExecutionRequest {
  const request = parseCloudSemanticExecutionRequestBody(body, options);
  if (isCloudEventOperation(request.operation)) {
    contractError(
      "HQ_EXEC_OPERATION_NOT_HOSTED",
      "operation.kind",
      "only dataset queries can be compiled",
    );
  }
  return request;
}

function statement(value: unknown, path: string): CloudCompiledStatement {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", path, "expected an object");
  }
  const input = value as Record<string, unknown>;
  if (
    typeof input.sql !== "string" ||
    input.sql.length === 0 ||
    utf8.encode(input.sql).byteLength > MAX_COMPILED_SQL_BYTES
  ) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", `${path}.sql`, "expected bounded SQL text");
  }
  if (!Array.isArray(input.parameters) || input.parameters.length > MAX_PARAMETERS) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", `${path}.parameters`, "expected an array");
  }
  return Object.freeze({ sql: input.sql, parameters: Object.freeze([...input.parameters]) });
}

export function validateCloudSemanticCompileResponse(input: unknown): CloudSemanticCompileResponse {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", "$", "expected an object");
  }
  const envelope = input as Record<string, unknown>;
  for (const key of Object.keys(envelope)) {
    if (key !== "ok" && key !== "compilation" && key !== "failure") {
      contractError("HQ_EXEC_UNKNOWN_FIELD", "$", "has a field that is not part of the envelope");
    }
  }
  if (envelope.ok === true) {
    if ("failure" in envelope) {
      contractError("HQ_EXEC_ENVELOPE_INVALID", "$", "a success cannot also carry a failure");
    }
    const compilation = envelope.compilation;
    if (typeof compilation !== "object" || compilation === null || Array.isArray(compilation)) {
      contractError("HQ_EXEC_ENVELOPE_INVALID", "compilation", "expected an object");
    }
    const value = compilation as Record<string, unknown>;
    if (typeof value.activationRevision !== "string" || value.activationRevision.length === 0) {
      contractError(
        "HQ_EXEC_ENVELOPE_INVALID",
        "compilation.activationRevision",
        "expected a revision",
      );
    }
    if (!Array.isArray(value.preflight) || value.preflight.length > MAX_PREFLIGHT) {
      contractError("HQ_EXEC_ENVELOPE_INVALID", "compilation.preflight", "expected an array");
    }
    return Object.freeze({
      ok: true as const,
      compilation: Object.freeze({
        ...statement(value, "compilation"),
        activationRevision: value.activationRevision,
        preflight: Object.freeze(
          value.preflight.map((entry, index) =>
            statement(entry, `compilation.preflight[${index}]`),
          ),
        ),
      }),
    });
  }
  if (envelope.ok === false) {
    if ("compilation" in envelope) {
      contractError("HQ_EXEC_ENVELOPE_INVALID", "$", "a failure cannot also carry a compilation");
    }
    try {
      return Object.freeze({
        ok: false as const,
        failure: validateProtocolSemanticInvocationFailure(envelope.failure),
      });
    } catch {
      contractError("HQ_EXEC_ENVELOPE_INVALID", "failure", "is not a valid invocation failure");
    }
  }
  return contractError("HQ_EXEC_ENVELOPE_INVALID", "ok", "expected true or false");
}

/**
 * A planner parameter as JSON: Core binds dates and 64-bit integers natively,
 * which `JSON.stringify` would drop or refuse.
 */
export function compiledParameter(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(compiledParameter);
  return value;
}
