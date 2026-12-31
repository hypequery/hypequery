import { CloudExecutionContractError } from "@hypequery-app/execution-contract";
import type { ProtocolEventOperationKind } from "@hypequery/protocol";
import type { ExecutorClientDependencies } from "../execution/executor-client";
import { invokeExecutionServiceShared } from "../execution/inflight-executions";
import type { InvocationOutcome } from "@/lib/request-logs/recorder";
import { respondToExecution, type DatasetDispatchInput } from "./dataset-dispatch";
import {
  DatasetRequestBodyNotObjectError,
  DatasetRequestBodyTooLargeError,
  readDatasetRequestBody,
} from "./dataset-request-body";
import { semanticEnvelope } from "./semantic-envelope";

/**
 * Funnels and retention over an event dataset, on REST (AN-V3, RFC 0027).
 *
 * `POST /api/gateway/{project}/events/{endpoint path}` with a body of
 * `{ "kind": "funnel" | "retention", …the operation's fields }`. The dataset
 * is the one the endpoint path serves, exactly as on the dataset route: the
 * body never names another. Everything else is the dataset route's: the same
 * callers, tenancy, embed-token constraints and visibility, admission,
 * metering, request log and failure mapping. Only the operation differs.
 *
 * Fails closed by name: a field that isn't part of the
 * operation is refused rather than dropped, since dropping a field like
 * `breakdown` would answer a different question.
 */

/** Each operation's fields, from RFC 0027. `dataset` comes from the path. */
export const EVENT_OPERATION_FIELDS: Readonly<
  Record<ProtocolEventOperationKind, readonly string[]>
> = {
  funnel: [
    "kind",
    "steps",
    "window",
    "order",
    "by",
    "filters",
    "entity",
    "breakdown",
    "breakdownLimit",
    "timezone",
  ],
  retention: [
    "kind",
    "start",
    "return",
    "grain",
    "periods",
    "filters",
    "entity",
    "breakdown",
    "breakdownLimit",
    "timezone",
  ],
};

/** Body fields that aren't the query's, which the dataset route ignores too. */
const IGNORED_FIELDS = new Set(["tenantId", "token"]);

function json(body: unknown, status: number) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function refusal(status: number, code: string, message: string, extra: object = {}) {
  return json(
    { error: { type: "VALIDATION_ERROR", message, details: { code, ...extra } } },
    status,
  );
}

/** The fields a body names that its operation doesn't have, in body order. */
export function refusedEventFields(
  kind: ProtocolEventOperationKind,
  body: Record<string, unknown>,
  dataset: string,
): string[] {
  const allowed = new Set(EVENT_OPERATION_FIELDS[kind]);
  return Object.keys(body).filter(
    (field) =>
      !allowed.has(field) &&
      !IGNORED_FIELDS.has(field) &&
      // The path's own dataset may be repeated; any other one may not.
      !(field === "dataset" && body.dataset === dataset),
  );
}

/** Answers one funnel or retention request by invoking the execution service. */
export async function dispatchEventRequest(
  input: DatasetDispatchInput,
  dependencies: ExecutorClientDependencies = {},
): Promise<Response> {
  // Once validated, the operation is what request history keeps of the call,
  // as a dataset query keeps its own; never the raw body or its constraints.
  let requestBody: InvocationOutcome["requestBody"];
  const report = (outcome: InvocationOutcome) =>
    input.onOutcome?.(requestBody === undefined ? outcome : { ...outcome, requestBody });
  const dataset = String(input.dataset.name);

  if (input.request.method !== "POST") {
    report({ outcomeCategory: "input-invalid", failureCode: "HQ_CLOUD_EVENT_METHOD" });
    return json(
      {
        error: {
          type: "VALIDATION_ERROR",
          message: "Funnels and retention are POST requests.",
          details: { code: "HQ_CLOUD_EVENT_METHOD" },
        },
      },
      405,
    );
  }

  // Before the body is read: nothing about it can make this dataset an event dataset.
  if (!input.dataset.events) {
    report({ outcomeCategory: "input-invalid", failureCode: "HQ_CLOUD_EVENT_DATASET_REQUIRED" });
    return refusal(
      400,
      "HQ_CLOUD_EVENT_DATASET_REQUIRED",
      `\`${dataset}\` isn't an event dataset. Funnels and retention need a dataset that declares \`events\` (an entity and a time field).`,
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await readDatasetRequestBody(input.request)) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof DatasetRequestBodyTooLargeError) {
      report({
        outcomeCategory: "budget-exceeded",
        failureCode: "HQ_CLOUD_SEMANTIC_BODY_TOO_LARGE",
      });
      return json(
        {
          error: {
            type: "PAYLOAD_TOO_LARGE",
            message: "The request body is too large.",
            details: { code: "HQ_CLOUD_SEMANTIC_BODY_TOO_LARGE" },
          },
        },
        413,
      );
    }
    report({ outcomeCategory: "input-invalid", failureCode: "HQ_CLOUD_SEMANTIC_BODY_INVALID" });
    return refusal(
      400,
      "HQ_CLOUD_SEMANTIC_BODY_INVALID",
      error instanceof DatasetRequestBodyNotObjectError
        ? "The request body must be a JSON object."
        : "The request body is not valid JSON.",
    );
  }

  const kind = body.kind;
  if (kind !== "funnel" && kind !== "retention") {
    report({ outcomeCategory: "input-invalid", failureCode: "HQ_CLOUD_EVENT_KIND_INVALID" });
    return refusal(400, "HQ_CLOUD_EVENT_KIND_INVALID", '`kind` must be "funnel" or "retention".');
  }

  const refused = refusedEventFields(kind, body, dataset);
  if (refused.length > 0) {
    report({ outcomeCategory: "input-invalid", failureCode: "HQ_CLOUD_EVENT_FIELD_UNSUPPORTED" });
    return refusal(
      400,
      "HQ_CLOUD_EVENT_FIELD_UNSUPPORTED",
      `${refused.map((field) => `\`${field}\``).join(", ")} ${
        refused.length === 1 ? "isn't a field" : "aren't fields"
      } of a ${kind} operation.`,
      { fields: refused },
    );
  }

  const operation = Object.fromEntries([
    ["kind", kind],
    ["dataset", dataset],
    ...EVENT_OPERATION_FIELDS[kind]
      .filter((field) => field !== "kind" && body[field] !== undefined)
      .map((field) => [field, body[field]]),
  ]);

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
      operation,
    });
    requestBody = invocation.operation;
  } catch (error) {
    report({ outcomeCategory: "input-invalid", failureCode: "HQ_CLOUD_EVENT_OPERATION_INVALID" });
    // The path names our schema (`$.steps[1].where[0]`), never a value.
    const path =
      error instanceof CloudExecutionContractError && error.path.startsWith("operation")
        ? `$${error.path.slice("operation".length)}`
        : undefined;
    return refusal(
      400,
      "HQ_CLOUD_EVENT_OPERATION_INVALID",
      `The ${kind} operation is invalid${path && path !== "$" ? ` at \`${path}\`` : ""}.`,
      path ? { path } : {},
    );
  }

  let result: Awaited<ReturnType<typeof invokeExecutionServiceShared>>["result"];
  try {
    ({ result } = await invokeExecutionServiceShared(
      {
        request: invocation,
        traceparent: input.traceparent,
        ...(input.request.signal ? { signal: input.request.signal } : {}),
      },
      dependencies,
    ));
  } catch (error) {
    report({});
    throw error;
  }
  report(
    result.ok
      ? { outcomeCategory: "success", responseRows: result.result.meta.rowCount }
      : { outcomeCategory: result.failure.category, failureCode: result.failure.code },
  );
  return respondToExecution(result);
}
