import { describe, expect, it } from "vitest";
import { retainedDatasetQuery, retainedRequestBody } from "./semantic-body";

describe("retained dataset query", () => {
  it("keeps a validated semantic query", () => {
    expect(
      retainedDatasetQuery({
        kind: "dataset",
        dataset: "orders",
        measures: ["revenue"],
        filters: [
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "status" },
            right: { kind: "literal", value: "private-value" },
          },
        ],
      }),
    ).toEqual({
      kind: "dataset",
      dataset: "orders",
      measures: ["revenue"],
      filters: [
        {
          kind: "comparison",
          operator: "eq",
          left: { kind: "reference", name: "status" },
          right: { kind: "literal", value: "private-value" },
        },
      ],
    });
  });

  it("keeps an extension 2 query, which request history showed with no body", () => {
    const body = {
      kind: "dataset",
      dataset: "events",
      measures: ["account.account_count"],
      segments: ["paid"],
      by: "hour",
      includeMeta: true,
    };
    expect(retainedDatasetQuery(body)).toEqual(body);
    expect(retainedRequestBody(body)).toEqual(body);
  });

  it("drops raw fields and invalid bodies while preserving the outcome row", () => {
    expect(
      retainedDatasetQuery({ kind: "dataset", dataset: "orders", token: "secret" }),
    ).toBeNull();
    expect(
      retainedDatasetQuery({ kind: "dataset", dataset: "orders", limit: "invalid" }),
    ).toBeNull();
    expect(
      retainedDatasetQuery({ kind: "dataset", dataset: "orders", segments: ["paid"], token: "x" }),
    ).toBeNull();
    expect(retainedDatasetQuery(null)).toBeNull();
  });
});

describe("retained request body", () => {
  const ref = (name: string) => ({ kind: "reference", name });
  const step = (name: string, value: string) => ({
    name,
    where: [
      {
        kind: "comparison",
        operator: "eq",
        left: ref("eventName"),
        right: { kind: "literal", value },
      },
    ],
  });
  const funnel = {
    kind: "funnel",
    dataset: "activity",
    steps: [step("signed_up", "signup"), step("first_query", "query_run")],
    window: "7 day",
    filters: [
      {
        kind: "comparison",
        operator: "gte",
        left: ref("occurredAt"),
        right: { kind: "literal", value: "2026-10-01" },
      },
    ],
  };

  it("keeps a validated funnel or retention, and a dataset query as before", () => {
    expect(retainedRequestBody(funnel)).toMatchObject({ kind: "funnel", dataset: "activity" });
    expect(
      retainedRequestBody({ kind: "dataset", dataset: "orders", measures: ["revenue"] }),
    ).toEqual({ kind: "dataset", dataset: "orders", measures: ["revenue"] });
    // Impact replay reads dataset queries only.
    expect(retainedDatasetQuery(funnel)).toBeNull();
  });

  it("drops an event body that isn't a valid operation", () => {
    expect(retainedRequestBody({ ...funnel, token: "secret" })).toBeNull();
    expect(retainedRequestBody({ kind: "retention" })).toBeNull();
  });
});
