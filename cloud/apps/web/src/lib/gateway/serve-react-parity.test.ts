import { createHypequeryClient, HttpError } from "@hypequery/react";
import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import { describe, expect, it, vi } from "vitest";
import { INVALID_QUERY_MESSAGE } from "@/lib/execution/failure-text";
import { dispatchDatasetRequest } from "./dataset-dispatch";
import type { ExecutionPool } from "../execution/executor-destination";

const REVISION = "a".repeat(64);
const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
const DATASET_PATH = "/api/analytics/datasets/orders/query";

type AnalyticsApi = {
  "dataset:orders": {
    input: {
      dimensions?: string[];
      measures?: string[];
      limit?: number;
      offset?: number;
    };
    output: {
      data: Array<{ status: string; revenue: string; averageOrderValue: string }>;
      meta: {
        rowCount: number;
        pagination: { limit: number; offset: number; hasMore: boolean };
      };
    };
  };
};

const query = {
  dimensions: ["status"],
  measures: ["revenue", "averageOrderValue"],
  limit: 2,
  offset: 0,
};

const success = {
  data: [{ status: "paid", revenue: "100", averageOrderValue: "50" }],
  meta: { rowCount: 1, pagination: { limit: 2, offset: 0, hasMore: false } },
};

const pool: ExecutionPool = Object.freeze({
  name: "default",
  url: new URL("https://executor.internal"),
  token: "executor-token-that-is-long-enough-to-pass",
});

/** The application code. Only the host and fetch transport differ. */
function queryOrders(baseUrl: string, fetchFn: typeof fetch) {
  const client = createHypequeryClient<AnalyticsApi>({
    baseUrl,
    fetchFn,
    config: { "dataset:orders": { method: "POST", path: DATASET_PATH } },
  });
  return client.request("dataset:orders", query, "POST");
}

function serveFetch(response: unknown, status = 200): typeof fetch {
  return vi.fn(async () =>
    Response.json(response, { status, headers: { "cache-control": "no-store" } }),
  ) as unknown as typeof fetch;
}

function cloudFetch(executorResponse: unknown): typeof fetch {
  const executor = vi.fn(async () => Response.json(executorResponse));
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const request = new Request(url, init);
    return dispatchDatasetRequest(
      {
        request,
        requestId: REQUEST_ID,
        traceparent: `00-${"b".repeat(32)}-${"c".repeat(16)}-01`,
        projectId: "project-id",
        dataset: { name: "orders" } as never,
        activationRevision: REVISION,
        principal: { subject: "credential-id", roles: [], scopes: [] },
        tenantId: undefined,
      },
      { pool, fetch: executor as never },
    );
  }) as unknown as typeof fetch;
}

describe("Serve and the app's React client parity", () => {
  it("returns identical base, derived, and pagination results", async () => {
    const serve = await queryOrders("http://localhost:3000", serveFetch(success));
    const cloud = await queryOrders(
      "https://cloud.hypequery.com",
      cloudFetch({
        ok: true,
        result: {
          kind: "hypequery-semantic-invocation-result",
          version: 1,
          activationRevision: REVISION,
          ...success,
        },
      }),
    );

    expect(cloud).toEqual(serve);
    expect(cloud).toEqual(success);
  });

  it("gives the same React client a Serve-compatible validation error", async () => {
    const error = {
      error: {
        type: "VALIDATION_ERROR",
        message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES["input-invalid"],
        details: { category: "input-invalid", code: "HQ_SEMANTIC_INPUT_INVALID" },
      },
    };
    const cloudFailure = {
      ok: false,
      failure: {
        kind: "hypequery-semantic-invocation-failure",
        version: 1,
        category: "input-invalid",
        code: "HQ_SEMANTIC_INPUT_INVALID",
        message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES["input-invalid"],
        retryable: false,
        relist: false,
      },
    };

    const outcomes = await Promise.allSettled([
      queryOrders("http://localhost:3000", serveFetch(error, 400)),
      queryOrders("https://cloud.hypequery.com", cloudFetch(cloudFailure)),
    ]);
    const failures = outcomes.map((outcome) => {
      expect(outcome.status).toBe("rejected");
      return (outcome as PromiseRejectedResult).reason as HttpError;
    });

    expect(failures.map(({ status, body }) => ({ status, body }))).toEqual([
      { status: 400, body: error },
      {
        status: 400,
        body: {
          error: {
            ...error.error,
            // The same type and code; only the sentence is the app's own.
            message: INVALID_QUERY_MESSAGE,
            details: { ...error.error.details, retryable: false, relist: false },
          },
        },
      },
    ]);
  });
});
