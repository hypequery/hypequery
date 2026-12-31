import {
  type CloudSemanticExecutionRequest,
  type CloudSemanticExecutionPrincipal,
  type CloudSemanticExecutionResponse,
} from "@hypequery-app/execution-contract";
import type {
  ProtocolFieldVisibility,
  ProtocolSemanticInvocationFailureCategory,
} from "@hypequery/protocol";
import type { AnyDataset } from "@/lib/contracts";
import type { ExecutorClientDependencies } from "../execution/executor-client";
import { invokeExecutionServiceShared } from "../execution/inflight-executions";
import {
  DatasetRequestBodyNotObjectError,
  DatasetRequestBodyTooLargeError,
  readDatasetRequestBody,
} from "./dataset-request-body";
import type { InvocationOutcome } from "@/lib/request-logs/recorder";
import { semanticFailureHttpStatus } from "./semantic-failure-status";
import type { EmbedConstraint } from "@/lib/embed-tokens/constraints";
import type { DatasetAccess } from "@/lib/dataset-access/member";
import { protocolCalculations, protocolFilters } from "./flat-filters";
import { semanticEnvelope } from "./semantic-envelope";
import { FORWARDED_QUERY_FIELDS, refusedQueryFields } from "./request-fields";

/**
 * How a provider-neutral failure maps onto what a Serve app returns.
 *
 * Exhaustive by type rather than by a default branch, so adding a category to
 * the protocol fails the build here instead of silently becoming a 500. The
 * `type` values are Serve's own, because a React application built against
 * `hypequery dev` branches on those strings and should not have to learn a
 * second vocabulary because its base URL changed.
 *
 * A parity check against a real client proves that equivalence; this is the
 * mapping it tests.
 */
const FAILURE: Record<ProtocolSemanticInvocationFailureCategory, { readonly type: string }> = {
  "configuration-invalid": { type: "INTERNAL_SERVER_ERROR" },
  "not-found": { type: "NOT_FOUND" },
  unauthenticated: { type: "UNAUTHORIZED" },
  forbidden: { type: "FORBIDDEN" },
  // Serve treats a missing tenant as a validation failure, because the caller
  // can fix it by supplying one.
  "tenant-required": { type: "VALIDATION_ERROR" },
  "input-invalid": { type: "VALIDATION_ERROR" },
  "budget-exceeded": { type: "PAYLOAD_TOO_LARGE" },
  cancelled: { type: "GATEWAY_TIMEOUT" },
  // No Serve equivalent: an app running Serve has no activation to go stale
  // against. 409 is the closest honest mapping, and `details.category` carries
  // the precise reason.
  "stale-activation": { type: "VALIDATION_ERROR" },
  "unsupported-capability": { type: "QUERY_FAILURE" },
  "executor-unavailable": { type: "SERVICE_UNAVAILABLE" },
  "executor-failed": { type: "QUERY_FAILURE" },
  "output-invalid": { type: "QUERY_FAILURE" },
};

const noStore = { "Cache-Control": "no-store" };

/** Matches the executor's own capacity hint. */
export const EXECUTOR_UNAVAILABLE_RETRY_AFTER_SECONDS = 1;

function json(body: unknown, status: number, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { ...noStore, ...headers } });
}

export interface DatasetDispatchInput {
  readonly onOutcome?: (outcome: InvocationOutcome) => void;
  readonly request: Request;
  readonly requestId: string;
  readonly traceparent: string;
  /** The project the caller was authenticated against: the envelope's target. */
  readonly projectId: string;
  readonly dataset: AnyDataset;
  readonly activationRevision: string;
  readonly principal: CloudSemanticExecutionPrincipal | null;
  readonly tenantId: string | undefined;
  /**
   * Every customer of a tenant-scoped dataset (decision 0022): set only by the
   * member path, for a member who holds `data:all-customers`.
   */
  readonly customers?: "all";
  /** Set only by a draft route; live traffic never carries it. */
  readonly draftId?: string;
  /**
   * A longer deadline, set only by the app's own background callers
   * (dashboard tiles), never from a request.
   */
  readonly timeoutMs?: number;
  /**
   * This endpoint's `schemaHash` in the release's client contract, read
   * only when the request carries `X-Hypequery-Client-Schema`. Null when the
   * release exports without this endpoint, so no generated client matches it;
   * absent when the release can't be exported at all, so nothing is checked.
   */
  readonly liveSchemaHash?: string | null;
  /**
   * An embed token's enforced filters. The executor's data plane ANDs them
   * onto whatever the body asks for (RFC 0019); the gateway only carries them.
   */
  readonly constraints?: readonly EmbedConstraint[];
  /** The datasets this caller may use, read for this request (`lib/dataset-access`). */
  readonly datasetAccess: DatasetAccess;
  /**
   * An embedded end user's permission set as Core's visibility record. The
   * executor's data plane refuses hidden datasets, fields and joins exactly
   * like unknown ones (RFC 0019).
   */
  readonly fieldVisibility?: ProtocolFieldVisibility;
}

/**
 * Builds the semantic operation a request body asks for.
 *
 * **The dataset name comes from the resolved endpoint, never the body.** A
 * caller names a dataset by the URL it requested; letting the body disagree
 * would create two answers to the question of what is being queried, and the
 * authorization already happened against the URL's answer. A body `dataset`
 * that disagrees is refused before this runs (`refusedQueryFields`).
 *
 * Filters in Core's flat client shape become protocol comparisons
 * (`protocolFilters`), as a generated client or React sends them.
 *
 * Deliberately shallow otherwise. Everything here is revalidated by the data
 * plane against the contract-derived schema before it reaches a planner, so
 * this maps shapes and does not decide what is legal — two validators would be
 * one more than the number that can stay in agreement.
 */
export function operationFrom(dataset: AnyDataset, body: unknown) {
  const source: Record<string, unknown> =
    typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const forwarded = Object.fromEntries(
    FORWARDED_QUERY_FIELDS.filter(
      (field) => Object.hasOwn(source, field) && source[field] !== undefined,
    ).map((field) => [
      field,
      field === "filters"
        ? protocolFilters(source[field])
        : field === "calculations"
          ? protocolCalculations(source[field])
          : source[field],
    ]),
  );
  return { kind: "dataset" as const, dataset: dataset.name, ...forwarded };
}

function respond(result: CloudSemanticExecutionResponse): Response {
  if (result.ok) {
    // `data` and `meta` at the top level, matching what a self-hosted Serve
    // dataset endpoint returns. A React hook cannot tell the two apart, which
    // is the whole point.
    return json({ data: result.result.data, meta: result.result.meta }, 200, {
      "x-hypequery-activation-revision": result.result.activationRevision,
    });
  }

  // Exhaustive by construction: adding a protocol category fails the build
  // here and in the shared HTTP status mapping.
  const mapped = FAILURE[result.failure.category];
  // Serve's envelope on the outside, the protocol's failure inside `details`.
  // A React application reads `error.type` and `error.message` and works
  // unchanged; anything wanting the precise category, the stable code, the
  // input path, or whether to relist still has it.
  return json(
    {
      error: {
        type: mapped.type,
        message:
          result.failure.code === "HQ_SEMANTIC_CANCELLED"
            ? "The query exceeded the execution deadline and was cancelled."
            : result.failure.message,
        details: {
          category: result.failure.category,
          code: result.failure.code,
          retryable: result.failure.retryable,
          relist: result.failure.relist,
          ...(result.failure.path === undefined ? {} : { path: result.failure.path }),
        },
      },
    },
    // The shared table: a query stopped at the execution deadline is a 504.
    semanticFailureHttpStatus(result.failure),
    // Saturation, a timeout, or an unreachable worker: all worth retrying
    // shortly, and a client or proxy that honours `Retry-After` should be told.
    result.failure.category === "executor-unavailable" && result.failure.retryable
      ? { "Retry-After": String(EXECUTOR_UNAVAILABLE_RETRY_AFTER_SECONDS) }
      : {},
  );
}

/**
 * Answers one dataset request by invoking the execution service.
 *
 * The gateway never plans SQL, never opens a ClickHouse connection, and never
 * decrypts a credential — it authenticates, resolves, admits, and forwards.
 */
export async function dispatchDatasetRequest(
  input: DatasetDispatchInput,
  dependencies: ExecutorClientDependencies = {},
): Promise<Response> {
  let requestBody: CloudSemanticExecutionRequest["operation"] | undefined;
  const reportOutcome = (outcome: InvocationOutcome) => {
    input.onOutcome?.(requestBody === undefined ? outcome : { ...outcome, requestBody });
  };

  // A generated client names the schema it was built from; a publish that
  // changed this endpoint is refused clearly rather than failing as a
  // confusing validation error. No header, no check.
  const clientSchema = input.request.headers.get("x-hypequery-client-schema");
  if (
    clientSchema !== null &&
    input.liveSchemaHash !== undefined &&
    clientSchema !== input.liveSchemaHash
  ) {
    reportOutcome({ outcomeCategory: "input-invalid", failureCode: "CLIENT_SCHEMA_CHANGED" });
    return json(
      {
        error: {
          type: "VALIDATION_ERROR",
          message:
            "This endpoint changed since the client was generated. Run `hypequery generate:client --cloud` and redeploy your app.",
          details: { code: "CLIENT_SCHEMA_CHANGED" },
        },
      },
      409,
    );
  }

  let body: unknown = {};
  if (input.request.method === "GET" || input.request.method === "HEAD") {
    // A dataset query travels as a POST body, as on Serve, whose dataset route
    // is POST only and whose manifest tells `@hypequery/react` so. A query
    // string would otherwise be ignored and the default query run: a different
    // answer with no error. A bare GET asks for nothing and runs it.
    if (new URL(input.request.url).search !== "") {
      reportOutcome({
        outcomeCategory: "input-invalid",
        failureCode: "HQ_CLOUD_SEMANTIC_BODY_INVALID",
      });
      return json(
        {
          error: {
            type: "VALIDATION_ERROR",
            message:
              "Dataset queries aren't read from the query string. Send the query as a POST body.",
            details: { code: "HQ_CLOUD_SEMANTIC_BODY_INVALID" },
          },
        },
        400,
      );
    }
  } else {
    try {
      body = await readDatasetRequestBody(input.request);
    } catch (error) {
      if (error instanceof DatasetRequestBodyTooLargeError) {
        reportOutcome({
          outcomeCategory: "budget-exceeded",
          failureCode: "HQ_CLOUD_SEMANTIC_BODY_TOO_LARGE",
        });
        return json(
          {
            error: {
              type: "PAYLOAD_TOO_LARGE",
              message: "The semantic query body is too large.",
              details: { code: "HQ_CLOUD_SEMANTIC_BODY_TOO_LARGE" },
            },
          },
          413,
        );
      }
      reportOutcome({
        outcomeCategory: "input-invalid",
        failureCode: "HQ_CLOUD_SEMANTIC_BODY_INVALID",
      });
      return json(
        {
          error: {
            type: "VALIDATION_ERROR",
            message:
              error instanceof DatasetRequestBodyNotObjectError
                ? "The request body must be a JSON object."
                : "The request body is not valid JSON.",
            details: { code: "HQ_CLOUD_SEMANTIC_BODY_INVALID" },
          },
        },
        400,
      );
    }
  }

  // A query field the app doesn't serve is refused by name, never dropped.
  // A body naming another dataset than the URL's is refused the same way:
  // running the URL's instead would answer a different question.
  const refused = refusedQueryFields(body, "rest", input.dataset.name);
  if (refused.length > 0) {
    reportOutcome({
      outcomeCategory: "input-invalid",
      failureCode: "HQ_CLOUD_SEMANTIC_FIELD_UNSUPPORTED",
      // Logs names the refused fields, as the caller was told.
      failureDetail: { fields: refused },
    });
    return json(
      {
        error: {
          type: "VALIDATION_ERROR",
          message: `${refused.map((field) => `\`${field}\``).join(", ")} ${
            refused.length === 1 ? "isn't" : "aren't"
          } supported in dataset queries yet.${
            refused.includes("dataset")
              ? ` This endpoint queries \`${input.dataset.name}\`: omit the body's \`dataset\` or call that dataset's endpoint.`
              : ""
          }`,
          details: { code: "HQ_CLOUD_SEMANTIC_FIELD_UNSUPPORTED", fields: refused },
        },
      },
      400,
    );
  }

  let invocation;
  try {
    invocation = semanticEnvelope({
      requestId: input.requestId,
      projectId: input.projectId,
      activationRevision: input.activationRevision,
      principal: input.principal,
      tenantId: input.tenantId,
      allCustomers: input.customers === "all",
      datasetAccess: input.datasetAccess,
      fieldVisibility: input.fieldVisibility,
      constraints: input.constraints ?? [],
      draftId: input.draftId,
      timeoutMs: input.timeoutMs,
      operation: operationFrom(input.dataset, body),
    });
    // Retain only the validated semantic operation: the caller's own query.
    // The public body may contain extra fields that execution ignores, and the
    // constraints, which can identify an end user, travel outside it.
    requestBody = invocation.operation;
  } catch {
    reportOutcome({
      outcomeCategory: "input-invalid",
      failureCode: "HQ_CLOUD_SEMANTIC_QUERY_INVALID",
    });
    // The envelope refused what the body asked for. The response omits the
    // value, while the request log retains the parsed body for inspection.
    return json(
      {
        error: {
          type: "VALIDATION_ERROR",
          message: "The semantic query is invalid.",
          details: { code: "HQ_CLOUD_SEMANTIC_QUERY_INVALID" },
        },
      },
      400,
    );
  }

  let result: Awaited<ReturnType<typeof invokeExecutionServiceShared>>["result"];
  try {
    // An identical execution already running is joined, not run again (0016).
    ({ result } = await invokeExecutionServiceShared(
      {
        request: invocation,
        traceparent: input.traceparent,
        ...(input.request.signal ? { signal: input.request.signal } : {}),
      },
      dependencies,
    ));
  } catch (error) {
    reportOutcome({});
    throw error;
  }
  reportOutcome(
    result.ok
      ? { outcomeCategory: "success", responseRows: result.result.meta.rowCount }
      : {
          outcomeCategory: result.failure.category,
          failureCode: result.failure.code,
          // Where the failure points, as the caller was told.
          ...(result.failure.path === undefined
            ? {}
            : { failureDetail: { path: String(result.failure.path) } }),
        },
  );
  return respond(result);
}

export const DATASET_FAILURE_STATUS = FAILURE;
/** AN-V3: funnels and retention answer exactly as dataset queries do (`event-dispatch.ts`). */
export const respondToExecution = respond;
