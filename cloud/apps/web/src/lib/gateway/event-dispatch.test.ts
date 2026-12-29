import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchEventRequest, EVENT_OPERATION_FIELDS } from "./event-dispatch";
import type { ExecutionPool } from "../execution/executor-destination";
import { NOT_A_MEMBER } from "@/lib/dataset-access/member";

/** AN-V3: `POST /api/gateway/{project}/events/{endpoint}` on an event dataset. */

const REVISION = "a".repeat(64);
const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";

const pool: ExecutionPool = Object.freeze({
  name: "default",
  url: new URL("https://executor.internal"),
  token: "executor-token-that-is-long-enough-to-pass",
});

const activity = { name: "activity", events: { entity: "userId", event: "eventName" } } as never;
const orders = { name: "orders" } as never;

const ref = (name: string) => ({ kind: "reference", name });
const eq = (name: string, value: string) => ({
  kind: "comparison",
  operator: "eq",
  left: ref(name),
  right: { kind: "literal", value },
});
const range = [
  {
    kind: "comparison",
    operator: "gte",
    left: ref("occurredAt"),
    right: { kind: "literal", value: "2026-10-01" },
  },
  {
    kind: "comparison",
    operator: "lt",
    left: ref("occurredAt"),
    right: { kind: "literal", value: "2026-11-01" },
  },
];
const funnel = {
  kind: "funnel",
  steps: [
    { name: "signed_up", where: [eq("eventName", "signup")] },
    { name: "first_query", where: [eq("eventName", "query_run")] },
  ],
  window: "7 day",
  filters: range,
};
const retention = {
  kind: "retention",
  start: { where: [eq("eventName", "signup")] },
  return: { where: [eq("eventName", "query_run")] },
  grain: "week",
  periods: 4,
  filters: range,
};

function input(body: unknown, overrides: Record<string, unknown> = {}) {
  return {
    request: new Request("https://cloud.hypequery.com/api/gateway/acme/events/activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    requestId: REQUEST_ID,
    traceparent: `00-${"b".repeat(32)}-${"c".repeat(16)}-01`,
    projectId: "project-id",
    dataset: activity,
    activationRevision: REVISION,
    datasetAccess: NOT_A_MEMBER,
    principal: { subject: "credential-id", roles: [], scopes: [] },
    tenantId: undefined,
    ...overrides,
  } as never;
}

function executorReturning(body: unknown, status = 200) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
}

const rows = [
  {
    step: "signed_up",
    step_index: 1,
    entities: 10,
    conversion_from_previous: 1,
    conversion_from_first: 1,
    dropoff: 0,
  },
  {
    step: "first_query",
    step_index: 2,
    entities: 4,
    conversion_from_previous: 0.4,
    conversion_from_first: 0.4,
    dropoff: 6,
  },
];
const success = {
  ok: true,
  result: {
    kind: "hypequery-semantic-invocation-result",
    version: 1,
    activationRevision: REVISION,
    data: rows,
    meta: { rowCount: 2 },
  },
};

function sentEnvelope(doFetch: ReturnType<typeof executorReturning>) {
  const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
  return JSON.parse(init.body as string);
}

describe("event dispatch (AN-V3)", () => {
  let doFetch: ReturnType<typeof executorReturning>;
  beforeEach(() => {
    doFetch = executorReturning(success);
  });

  it("runs a funnel and answers in the dataset route's shape", async () => {
    const onOutcome = vi.fn();
    const response = await dispatchEventRequest(input(funnel, { onOutcome }), {
      pool,
      fetch: doFetch as never,
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ data: rows, meta: { rowCount: 2 } });
    expect(response.headers.get("x-hypequery-activation-revision")).toBe(REVISION);
    // Request history keeps the validated operation it ran, as a dataset query's.
    expect(onOutcome).toHaveBeenCalledWith({
      outcomeCategory: "success",
      responseRows: 2,
      requestBody: sentEnvelope(doFetch).operation,
    });
    expect(sentEnvelope(doFetch).operation).toMatchObject({
      kind: "funnel",
      dataset: "activity",
      window: "7 day",
    });
  });

  it("runs retention", async () => {
    await dispatchEventRequest(input(retention), { pool, fetch: doFetch as never });
    expect(sentEnvelope(doFetch).operation).toMatchObject({
      kind: "retention",
      dataset: "activity",
      grain: "week",
      periods: 4,
    });
  });

  it("takes the dataset from the endpoint; another one in the body is refused by name", async () => {
    const same = await dispatchEventRequest(input({ ...funnel, dataset: "activity" }), {
      pool,
      fetch: doFetch as never,
    });
    expect(same.status).toBe(200);
    const other = await dispatchEventRequest(input({ ...funnel, dataset: "orders" }), {
      pool,
      fetch: doFetch as never,
    });
    expect(other.status).toBe(400);
    await expect(other.json()).resolves.toMatchObject({
      error: { details: { code: "HQ_CLOUD_EVENT_FIELD_UNSUPPORTED", fields: ["dataset"] } },
    });
  });

  it("carries the caller's tenant, constraints and visibility, never merged into filters", async () => {
    const fieldVisibility = {
      kind: "hypequery-field-visibility",
      version: 1,
      datasets: { activity: { dimensions: ["eventName", "occurredAt", "userId"], measures: [] } },
    };
    const constraint = { filter: "plan", operator: "eq", value: "pro" };
    await dispatchEventRequest(
      input(funnel, { tenantId: "acme", constraints: [constraint], fieldVisibility }),
      { pool, fetch: doFetch as never },
    );
    const envelope = sentEnvelope(doFetch);
    expect(envelope.tenantId).toBe("acme");
    expect(envelope.constraints).toHaveLength(1);
    expect(envelope.fieldVisibility).toBeDefined();
    expect(envelope.operation.filters).toEqual(range);
  });

  it("asks for every customer only as a member's read", async () => {
    await dispatchEventRequest(input(funnel, { customers: "all" }), {
      pool,
      fetch: doFetch as never,
    });
    expect(sentEnvelope(doFetch)).toMatchObject({ customers: "all", caller: "member" });
  });

  it("refuses a dataset that declares no events, before reading the body", async () => {
    const response = await dispatchEventRequest(input(funnel, { dataset: orders }), {
      pool,
      fetch: doFetch as never,
    });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.details.code).toBe("HQ_CLOUD_EVENT_DATASET_REQUIRED");
    expect(body.error.message).toContain("`orders` isn't an event dataset");
    expect(doFetch).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...funnel, limit: 10, measures: ["x"] }, ["limit", "measures"]],
    [{ ...funnel, grain: "week" }, ["grain"]],
    [{ ...retention, window: "7 day", steps: [] }, ["window", "steps"]],
  ])("refuses fields the operation doesn't have, by name", async (body, fields) => {
    const response = await dispatchEventRequest(input(body), { pool, fetch: doFetch as never });
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.error.details).toMatchObject({ code: "HQ_CLOUD_EVENT_FIELD_UNSUPPORTED", fields });
    for (const field of fields) expect(json.error.message).toContain(`\`${field}\``);
    expect(doFetch).not.toHaveBeenCalled();
  });

  it("ignores the body fields the dataset route ignores too", async () => {
    const response = await dispatchEventRequest(input({ ...funnel, tenantId: "x", token: "y" }), {
      pool,
      fetch: doFetch as never,
    });
    expect(response.status).toBe(200);
    expect(sentEnvelope(doFetch).operation).not.toHaveProperty("tenantId");
  });

  it.each([{}, { kind: "dataset", measures: ["x"] }, { kind: "paths" }])(
    "refuses a body without a funnel or retention kind",
    async (body) => {
      const response = await dispatchEventRequest(input(body), { pool, fetch: doFetch as never });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { details: { code: "HQ_CLOUD_EVENT_KIND_INVALID" } },
      });
    },
  );

  it("names where an invalid operation is wrong, never what it held", async () => {
    const secret = "secret-literal";
    const response = await dispatchEventRequest(
      input({
        ...funnel,
        steps: [
          { name: "a", where: [eq("eventName", secret)] },
          { name: "a", where: [eq("eventName", secret)] },
        ],
      }),
      { pool, fetch: doFetch as never },
    );
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(JSON.parse(text).error.details).toMatchObject({
      code: "HQ_CLOUD_EVENT_OPERATION_INVALID",
      path: "$.steps[1].name",
    });
    expect(text).not.toContain(secret);
    expect(doFetch).not.toHaveBeenCalled();
  });

  it("refuses anything but POST", async () => {
    const response = await dispatchEventRequest(
      input(undefined, {
        request: new Request("https://cloud.hypequery.com/api/gateway/acme/events/activity"),
      }),
      { pool, fetch: doFetch as never },
    );
    expect(response.status).toBe(405);
  });

  it("refuses an oversized body", async () => {
    const response = await dispatchEventRequest(input("x".repeat(129 * 1024)), {
      pool,
      fetch: doFetch as never,
    });
    expect(response.status).toBe(413);
  });

  it("maps the data plane's failure exactly as the dataset route does", async () => {
    const response = await dispatchEventRequest(input(funnel), {
      pool,
      fetch: executorReturning({
        ok: false,
        failure: {
          kind: "hypequery-semantic-invocation-failure",
          version: 1,
          category: "input-invalid",
          code: "HQ_SEMANTIC_INPUT_INVALID",
          message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES["input-invalid"],
          path: "$.operation.filters",
          retryable: false,
          relist: false,
        },
      }) as never,
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        type: "VALIDATION_ERROR",
        details: { category: "input-invalid", path: "$.operation.filters" },
      },
    });
  });

  it("lists exactly RFC 0027's fields for each kind", () => {
    expect([...EVENT_OPERATION_FIELDS.funnel].sort()).toEqual(
      [
        "breakdown",
        "breakdownLimit",
        "by",
        "entity",
        "filters",
        "kind",
        "order",
        "steps",
        "timezone",
        "window",
      ].sort(),
    );
    expect([...EVENT_OPERATION_FIELDS.retention].sort()).toEqual(
      [
        "breakdown",
        "breakdownLimit",
        "entity",
        "filters",
        "grain",
        "kind",
        "periods",
        "return",
        "start",
        "timezone",
      ].sort(),
    );
  });
});
