import {
  validateProtocolExpression,
  validateProtocolFieldVisibility,
  validateProtocolSemanticQuery,
  type ProtocolExpression,
  type ProtocolFieldVisibility,
} from "@hypequery/protocol";
import { contractError } from "./errors.js";
import { MAX_REQUESTED_TIMEOUT_MS, MIN_REQUESTED_TIMEOUT_MS } from "./query-limits.js";
import {
  looksLikeEventOperation,
  validateCloudEventOperation,
  type CloudExecutionOperation,
} from "./event-operation.js";

export const CLOUD_SEMANTIC_EXECUTION_KIND = "hypequery-cloud-semantic-execution";
/**
 * Version 2 is the project-only envelope (decision 0014 §8). Version 1 carried a
 * protocol `{ project, environment }` target; it is retired and refused, never
 * negotiated or downgraded to. Any later shape change takes a new version.
 */
export const CLOUD_SEMANTIC_EXECUTION_VERSION = 2;

/**
 * The semantic invocation versions the executor sends to the data plane, the
 * lowest that carries each operation (RFC 0015): 1, and 2 for an expression
 * extension 2 operation. Advertised to CLIs in live deployment state (RFC 0030).
 */
export const CLOUD_SEMANTIC_INVOCATION_VERSIONS = Object.freeze([1, 2] as const);
export type CloudSemanticInvocationVersion = (typeof CLOUD_SEMANTIC_INVOCATION_VERSIONS)[number];

/**
 * Ceilings on the envelope itself, not on the query it carries.
 *
 * Contract budgets and row limits are the deployment data plane's business.
 * These exist so a malformed or hostile internal request is refused before it
 * is parsed into objects, which is the only point at which refusing is cheap.
 */
export interface CloudSemanticExecutionLimits {
  readonly maxBodyBytes: number;
  readonly maxRoles: number;
  readonly maxScopes: number;
  readonly maxClaimBytes: number;
  readonly maxTenantLength: number;
  /** The data plane's own ceiling on enforced constraints (RFC 0019). */
  readonly maxConstraints: number;
}

/** The largest semantic query body a public caller may send to the gateway. */
export const MAX_PUBLIC_SEMANTIC_BODY_BYTES = 128 * 1024;

/**
 * The internal envelope wraps the caller's body (up to
 * `MAX_PUBLIC_SEMANTIC_BODY_BYTES`) with what the gateway adds: the principal,
 * an embed token's constraints (up to about 200 KB) and the permission set's
 * visibility record (trimmed to the release's own field names). Its ceiling
 * leaves room for all of them, so a request the gateway accepts is never
 * refused here for size.
 */
export const DEFAULT_CLOUD_SEMANTIC_EXECUTION_LIMITS: CloudSemanticExecutionLimits = Object.freeze({
  maxBodyBytes: 1024 * 1024,
  maxRoles: 64,
  maxScopes: 64,
  maxClaimBytes: 256,
  maxTenantLength: 128,
  maxConstraints: 32,
});

/** The gateway path that authenticated a request: a member, an API key, or a customer's end user. */
export type CloudSemanticExecutionCaller = "member" | "credential" | "end-user";
const CALLERS: ReadonlySet<string> = new Set(["member", "credential", "end-user"]);

export interface CloudSemanticExecutionPrincipal {
  readonly subject: string;
  readonly roles: readonly string[];
  readonly scopes: readonly string[];
}

/**
 * One dataset invocation, as the gateway hands it to the execution service.
 *
 * This wrapper exists because `ProtocolSemanticInvocation` deliberately carries
 * no principal and no tenant — it documents that a caller "cannot supply or
 * change a tenant, which is resolved by the provider callback inside trusted
 * execution context". On the app the trusted context is split across a process
 * boundary: the gateway authenticates and resolves, the worker enforces. So
 * those two values have to cross that boundary explicitly, and this is the
 * envelope that carries them.
 *
 * It is app-internal. It is never accepted from a public request and never
 * returned to one.
 */
export interface CloudSemanticExecutionRequest {
  readonly kind: typeof CLOUD_SEMANTIC_EXECUTION_KIND;
  readonly version: typeof CLOUD_SEMANTIC_EXECUTION_VERSION;
  /** Gateway-generated, and the only correlation between the two audit records. */
  readonly requestId: string;
  /**
   * The app database project ID, resolved by the authenticated gateway. Never
   * a public slug or a protocol release target: project slugs are unique only
   * within an organization, and the worker must never guess an organization.
   * The worker derives organization, connection and release ownership from
   * authoritative state.
   */
  readonly target: { readonly projectId: string };
  /** Required, unlike the protocol's optional pin: see `validateActivationRevision`. */
  readonly activationRevision: string;
  readonly principal: CloudSemanticExecutionPrincipal | null;
  readonly tenantId?: string;
  /**
   * Every customer of a tenant-scoped dataset at once (decision 0022): only for
   * a member of the organisation asking from the app's own chat, dashboards or
   * member connector. Never with `tenantId`, `fieldVisibility` or
   * `constraints` (the signs of a customer's request), and only with
   * `caller: "member"`. Absent on every other request, which therefore stays
   * byte-identical for an executor that predates it.
   */
  readonly customers?: "all";
  /**
   * Which gateway path authenticated the request. Sent with `customers`, so the
   * worker can re-check that only the member path asked for every customer: a
   * member's principal is a bare user ID and can't show this by itself.
   */
  readonly caller?: CloudSemanticExecutionCaller;
  /**
   * The datasets and fields the principal may see (RFC 0019), resolved by the
   * gateway from an embed token's permission set. The worker hands it to the
   * data plane, which refuses hidden datasets and fields like unknown ones.
   * Absent means no restriction beyond the principal's access.
   */
  readonly fieldVisibility?: ProtocolFieldVisibility;
  /**
   * Comparisons the provider enforces on this call (RFC 0019), e.g. an embed
   * token's constraints. Kept apart from the caller's `operation.filters`, so
   * the data plane ANDs them on and checks them against the contract rather
   * than the caller's visibility, and nothing a caller sends can remove them.
   */
  readonly constraints?: readonly ProtocolExpression[];
  /**
   * Present only for a draft route. Then `activationRevision` carries the draft
   * release's identity rather than an activation, and the worker runs that exact
   * immutable release instead of the active one (no `current_revision` check).
   */
  readonly draftId?: string;
  /**
   * A longer deadline for background work: dashboard tiles ask for
   * `MAX_REQUESTED_TIMEOUT_MS`. The executor runs the query for the longer of
   * this and the connection's own maximum query time, so it can only lengthen
   * a request, never shorten one. Absent for chat and the API, which keep the
   * connection's limit, so those requests stay byte-identical.
   */
  readonly timeoutMs?: number;
  /**
   * A dataset query, and only ever a dataset query.
   *
   * Narrowed from the protocol's `ProtocolSemanticQuery` union on purpose.
   * Decision 0006 as amended folds metrics into dataset definitions, so a
   * standalone metric is not something the app declines to run — it is not
   * something a caller can express. Typing this as the union and refusing
   * `kind: "metric"` at runtime would leave every caller able to build one and
   * rely on a validator to catch it; this way the gateway, MCP, and chat are
   * all stopped at compile time, and the runtime check is left doing the one
   * job it is actually good for — parsing untrusted bytes at the worker.
   *
   * AN-V3: or an RFC 0027 funnel or retention over an event dataset
   * (`event-operation.ts`), which runs in semantic invocation version 1.
   */
  readonly operation: CloudExecutionOperation;
}

const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVATION_PATTERN = /^[0-9a-f]{64}$/i;
const DRAFT_ID_PATTERN = REQUEST_ID_PATTERN;
const TENANT_PATTERN = /^[A-Za-z0-9._:-]+$/;
/** C0 controls, DEL, and C1 controls — the set the protocol itself refuses. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const utf8 = new TextEncoder();

const ALLOWED_FIELDS = new Set([
  "kind",
  "version",
  "requestId",
  "target",
  "activationRevision",
  "principal",
  "tenantId",
  "customers",
  "caller",
  "fieldVisibility",
  "constraints",
  "draftId",
  "timeoutMs",
  "operation",
]);

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", path, "expected an object");
  }
  return value as Record<string, unknown>;
}

function rejectUnknownFields(input: Record<string, unknown>, allowed: Set<string>, path: string) {
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      // The key name is ours to name — it is a field in our own schema, not a
      // customer value — so this one is safe to include and useful to.
      contractError("HQ_EXEC_UNKNOWN_FIELD", `${path}.${key}`, "field is not part of the envelope");
    }
  }
}

/**
 * Validates one role, scope, or subject the way the protocol validates them.
 *
 * These values originate in the customer's deployment contract, where the
 * protocol accepts any bounded text: non-blank, free of C0/C1 control
 * characters and DEL, and bounded by UTF-8 *byte* length.
 *
 * This used to apply a stricter allowlist of its own, which meant a role the
 * protocol accepts — `"Data Analyst"`, or anything non-ASCII — could be
 * declared happily at deploy time and then rejected here at query time. A
 * boundary that refuses values the system it guards considers valid is a bug
 * wearing a defence's clothes.
 *
 * Control characters stay refused, because they are the one class with a
 * concrete hazard: these strings reach operational logs.
 */
function assertClaimText(value: unknown, path: string, maxBytes: number): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    contractError("HQ_EXEC_PRINCIPAL_INVALID", path, "expected a non-blank string");
  }
  if (CONTROL_CHARACTERS.test(value)) {
    contractError("HQ_EXEC_PRINCIPAL_INVALID", path, "contains a control character");
  }
  if (utf8.encode(value).byteLength > maxBytes) {
    contractError("HQ_EXEC_PRINCIPAL_INVALID", path, `is longer than ${maxBytes} bytes`);
  }
  return value;
}

function claimList(value: unknown, path: string, max: number, maxBytes: number): readonly string[] {
  if (!Array.isArray(value)) contractError("HQ_EXEC_PRINCIPAL_INVALID", path, "expected an array");
  if (value.length > max) {
    contractError("HQ_EXEC_PRINCIPAL_INVALID", path, `more than ${max} entries`);
  }
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    assertClaimText(entry, `${path}[${index}]`, maxBytes);
    if (seen.has(entry)) {
      contractError("HQ_EXEC_PRINCIPAL_INVALID", `${path}[${index}]`, "is a duplicate");
    }
    seen.add(entry as string);
  }
  // Sorted so two requests carrying the same authority serialize identically,
  // which is what makes a cache key or an audit comparison meaningful.
  return Object.freeze([...(value as string[])].sort());
}

function principalFrom(
  value: unknown,
  limits: CloudSemanticExecutionLimits,
): CloudSemanticExecutionPrincipal | null {
  if (value === null) return null;
  const input = record(value, "principal");
  rejectUnknownFields(input, new Set(["subject", "roles", "scopes"]), "principal");
  const subject = assertClaimText(input.subject, "principal.subject", limits.maxClaimBytes);
  return Object.freeze({
    subject,
    roles: claimList(input.roles, "principal.roles", limits.maxRoles, limits.maxClaimBytes),
    scopes: claimList(input.scopes, "principal.scopes", limits.maxScopes, limits.maxClaimBytes),
  });
}

/**
 * The pin is required here even though the protocol makes it optional.
 *
 * Optional means "accept whichever is active", and decision 0008 refuses that
 * across this boundary: if the worker resolved the current activation itself,
 * authorization and execution could observe different generations. The gateway
 * has already selected one, so omitting it is a bug rather than a shorthand.
 */
function validateActivationRevision(value: unknown): string {
  if (typeof value !== "string" || !ACTIVATION_PATTERN.test(value)) {
    contractError(
      "HQ_EXEC_ACTIVATION_INVALID",
      "activationRevision",
      "expected a 64-character hex activation revision",
    );
  }
  return value.toLowerCase();
}

/**
 * Narrows an untrusted operation to a dataset query.
 *
 * The type already says a metric cannot be here, so on the sending side this
 * function has nothing to do — TypeScript refused to build one. What it guards
 * is the other side: the worker parses JSON off a socket, where no type exists
 * and `kind: "metric"` is just two words someone wrote.
 *
 * That makes this a normal parse-untrusted-input check rather than a place
 * where hosting scope is decided. The scope lives in the type.
 */
function validateOperation(value: unknown): CloudExecutionOperation {
  // AN-V3: a funnel or retention is validated by the protocol's RFC 0027 validator.
  if (looksLikeEventOperation(value)) return validateCloudEventOperation(value);
  let operation: ReturnType<typeof validateProtocolSemanticQuery>;
  try {
    // Expression extension 2 (RFC 0015), a superset of extension 1: segments,
    // calculations, `limitBy`, `other`, relationship measures and sub-day
    // grains. Whether the release can answer them is the data plane's check
    // against the dataset (a contract 2 dataset has no segments to name); the
    // executor sends each operation at the lowest invocation version it needs.
    operation = validateProtocolSemanticQuery(value, { extension: 2 });
  } catch (error) {
    // Deliberately not chained as `cause`: the protocol error is precise and
    // may quote the offending value, which is exactly what must not reach a
    // log on this path.
    void error;
    contractError("HQ_EXEC_OPERATION_INVALID", "operation", "is not a valid semantic query");
  }
  if (operation.kind !== "dataset") {
    contractError(
      "HQ_EXEC_OPERATION_NOT_HOSTED",
      "operation.kind",
      "standalone metric execution is not hosted; query the dataset instead",
    );
  }
  return operation;
}

/** Like the operation, the precise protocol error is not chained: it may quote values. */
function validateFieldVisibility(value: unknown): ProtocolFieldVisibility {
  try {
    return validateProtocolFieldVisibility(value);
  } catch {
    contractError(
      "HQ_EXEC_VISIBILITY_INVALID",
      "fieldVisibility",
      "is not a valid visibility policy",
    );
  }
}

function validateConstraints(value: unknown, max: number): readonly ProtocolExpression[] {
  if (!Array.isArray(value) || value.length > max) {
    contractError(
      "HQ_EXEC_CONSTRAINTS_INVALID",
      "constraints",
      `expected at most ${max} expressions`,
    );
  }
  return Object.freeze(
    value.map((expression, index) => {
      try {
        return validateProtocolExpression(expression);
      } catch {
        contractError(
          "HQ_EXEC_CONSTRAINTS_INVALID",
          `constraints[${index}]`,
          "is not a valid expression",
        );
      }
    }),
  );
}

/**
 * Validates one internal execution request, failing closed on anything unknown.
 *
 * Every field is re-derived rather than trusted, because this runs on the
 * worker and the worker's whole safety argument is that it treats the gateway
 * as authenticated but not as infallible.
 */
export function validateCloudSemanticExecutionRequest(
  input: unknown,
  options: { readonly limits?: Partial<CloudSemanticExecutionLimits> } = {},
): CloudSemanticExecutionRequest {
  const limits = { ...DEFAULT_CLOUD_SEMANTIC_EXECUTION_LIMITS, ...options.limits };
  const envelope = record(input, "$");
  rejectUnknownFields(envelope, ALLOWED_FIELDS, "$");

  if (envelope.kind !== CLOUD_SEMANTIC_EXECUTION_KIND) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", "kind", "is not a semantic execution request");
  }
  // Exactly one version. A retired version-1 envelope is refused here rather
  // than read as a project request.
  if (envelope.version !== CLOUD_SEMANTIC_EXECUTION_VERSION) {
    contractError("HQ_EXEC_ENVELOPE_INVALID", "version", "is not a supported envelope version");
  }
  if (typeof envelope.requestId !== "string" || !REQUEST_ID_PATTERN.test(envelope.requestId)) {
    contractError("HQ_EXEC_REQUEST_ID_INVALID", "requestId", "expected a UUID");
  }

  const target = projectTarget(envelope.target);

  let tenantId: string | undefined;
  if (envelope.tenantId !== undefined) {
    const value = envelope.tenantId;
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > limits.maxTenantLength ||
      !TENANT_PATTERN.test(value)
    ) {
      contractError("HQ_EXEC_TENANT_INVALID", "tenantId", "is not a valid tenant identifier");
    }
    tenantId = value;
  }

  let caller: CloudSemanticExecutionCaller | undefined;
  if (envelope.caller !== undefined) {
    if (typeof envelope.caller !== "string" || !CALLERS.has(envelope.caller)) {
      contractError("HQ_EXEC_ENVELOPE_INVALID", "caller", "is not a known caller");
    }
    caller = envelope.caller as CloudSemanticExecutionCaller;
  }
  // Every customer at once is a member's read in the app only (decision 0022 §2).
  // Anything that looks like a customer's request can't carry it.
  let customers: "all" | undefined;
  if (envelope.customers !== undefined) {
    if (envelope.customers !== "all") {
      contractError("HQ_EXEC_CUSTOMERS_INVALID", "customers", 'expected "all"');
    }
    if (caller !== "member") {
      contractError("HQ_EXEC_CUSTOMERS_INVALID", "customers", "is only for a member's request");
    }
    if (
      tenantId !== undefined ||
      envelope.fieldVisibility !== undefined ||
      envelope.constraints !== undefined
    ) {
      contractError(
        "HQ_EXEC_CUSTOMERS_INVALID",
        "customers",
        "can't be combined with a tenant, field visibility or constraints",
      );
    }
    customers = "all";
  }

  let draftId: string | undefined;
  if (envelope.draftId !== undefined) {
    if (typeof envelope.draftId !== "string" || !DRAFT_ID_PATTERN.test(envelope.draftId)) {
      contractError("HQ_EXEC_ENVELOPE_INVALID", "draftId", "expected a UUID");
    }
    draftId = envelope.draftId.toLowerCase();
  }

  let timeoutMs: number | undefined;
  if (envelope.timeoutMs !== undefined) {
    const value = envelope.timeoutMs;
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < MIN_REQUESTED_TIMEOUT_MS ||
      value > MAX_REQUESTED_TIMEOUT_MS
    ) {
      contractError(
        "HQ_EXEC_ENVELOPE_INVALID",
        "timeoutMs",
        `expected whole milliseconds from ${MIN_REQUESTED_TIMEOUT_MS} to ${MAX_REQUESTED_TIMEOUT_MS}`,
      );
    }
    timeoutMs = value;
  }

  if (envelope.principal === undefined) {
    // `null` is the explicit "no principal" case. Absent is a caller that
    // forgot, and the two must not collapse into the same anonymous execution.
    contractError("HQ_EXEC_PRINCIPAL_INVALID", "principal", "is required; use null for none");
  }

  return Object.freeze({
    kind: CLOUD_SEMANTIC_EXECUTION_KIND,
    version: CLOUD_SEMANTIC_EXECUTION_VERSION,
    requestId: envelope.requestId.toLowerCase(),
    target,
    activationRevision: validateActivationRevision(envelope.activationRevision),
    principal: principalFrom(envelope.principal, limits),
    ...(tenantId === undefined ? {} : { tenantId }),
    ...(customers === undefined ? {} : { customers }),
    ...(caller === undefined ? {} : { caller }),
    ...(envelope.fieldVisibility === undefined
      ? {}
      : { fieldVisibility: validateFieldVisibility(envelope.fieldVisibility) }),
    ...(envelope.constraints === undefined
      ? {}
      : { constraints: validateConstraints(envelope.constraints, limits.maxConstraints) }),
    ...(draftId === undefined ? {} : { draftId }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    operation: validateOperation(envelope.operation),
  });
}

function projectTarget(value: unknown): CloudSemanticExecutionRequest["target"] {
  const candidate = record(value, "target");
  rejectUnknownFields(candidate, new Set(["projectId"]), "target");
  const projectId = candidate.projectId;
  // Project IDs are opaque database keys (historical imports need not be UUIDs).
  // Restrict only the transport shape; never trim, lowercase or infer an owner.
  if (
    typeof projectId !== "string" ||
    projectId.trim() !== projectId ||
    projectId.length === 0 ||
    utf8.encode(projectId).byteLength > 256 ||
    CONTROL_CHARACTERS.test(projectId)
  ) {
    contractError("HQ_EXEC_TARGET_INVALID", "target.projectId", "expected a bounded project ID");
  }
  return Object.freeze({ projectId });
}

/**
 * Parses a bounded request body.
 *
 * The byte check precedes `JSON.parse` so an oversized payload is refused
 * without being materialized. Checking after parsing would mean the attack
 * already succeeded.
 */
export function parseCloudSemanticExecutionRequestBody(
  body: Uint8Array | string,
  options: { readonly limits?: Partial<CloudSemanticExecutionLimits> } = {},
): CloudSemanticExecutionRequest {
  return validateCloudSemanticExecutionRequest(parseBoundedBody(body, options), options);
}

function parseBoundedBody(
  body: Uint8Array | string,
  options: { readonly limits?: Partial<CloudSemanticExecutionLimits> },
): unknown {
  const limits = { ...DEFAULT_CLOUD_SEMANTIC_EXECUTION_LIMITS, ...options.limits };
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  if (bytes.byteLength > limits.maxBodyBytes) {
    contractError("HQ_EXEC_BODY_TOO_LARGE", "$", `body exceeds ${limits.maxBodyBytes} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    contractError("HQ_EXEC_BODY_INVALID", "$", "body is not valid JSON");
  }
  return parsed;
}

/**
 * What may be written to an operational log about a request.
 *
 * Keeps routing and correlation; drops the tenant, the principal's subject, and
 * the operation body. Role and scope *names* are retained because they are the
 * deployment's own vocabulary and are what makes an authorization decision
 * reviewable after the fact; the subject that held them is not.
 */
export function redactCloudSemanticExecutionRequest(request: CloudSemanticExecutionRequest) {
  return Object.freeze({
    version: request.version,
    requestId: request.requestId,
    projectId: request.target.projectId,
    activationRevision: request.activationRevision,
    operationKind: request.operation.kind,
    dataset: request.operation.dataset,
    authenticated: request.principal !== null,
    roles: request.principal ? [...request.principal.roles] : [],
    scopes: request.principal ? [...request.principal.scopes] : [],
    tenantPresent: request.tenantId !== undefined,
    allCustomers: request.customers === "all",
    fieldVisibilityPresent: request.fieldVisibility !== undefined,
    constraintCount: request.constraints?.length ?? 0,
  });
}
