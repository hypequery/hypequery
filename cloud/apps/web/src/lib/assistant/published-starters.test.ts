import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import {
  publishedDataSummary,
  publishedStarterChips,
  publishedStarters,
} from "./published-starters";

const dataset = (name = "orders") => ({
  name,
  tenant: { kind: "not-required" },
  endpoint: {
    path: `/api/${name}/query`,
    tenant: { kind: "not-required" },
    access: { kind: "authenticated", roles: [], scopes: [] },
  },
  dimensions: [{ name: "status", label: "Status", type: "string", groupable: true }],
  measures: [{ name: "revenue", label: "Revenue", aggregation: "sum" }],
});
const model = (datasets: unknown[]) => ({ datasets }) as unknown as ProtocolDeploymentContract;

describe("first-publish live questions", () => {
  it("uses exact semantic fields, explicit grouping and bounded result sizes", () => {
    const answers = publishedStarters(model([dataset()]), "member");
    expect(answers.map((answer) => answer.query)).toEqual([
      { dimensions: [], measures: ["revenue"], limit: 1 },
      {
        dimensions: ["status"],
        measures: ["revenue"],
        orderBy: [{ field: "revenue", direction: "desc" }],
        limit: 10,
      },
    ]);
    expect(answers[0]?.title).toBe("What is Revenue in orders?");
    expect(answers.every((answer) => answer.dataset === "orders")).toBe(true);
    expect(answers.every((answer) => !("rows" in answer))).toBe(true);
  });

  it("caps questions at three and prefers different datasets", () => {
    const answers = publishedStarters(
      model([dataset("a"), dataset("b"), dataset("c"), dataset("d")]),
      "member",
    );
    expect(answers.map((answer) => answer.dataset)).toEqual(["a", "b", "c"]);
    expect(new Set(answers.map((answer) => answer.answerId)).size).toBe(3);
  });

  it("excludes unpublished, role-blocked and scope-blocked endpoints; tenant-scoped ones read across customers", () => {
    const hidden = { ...dataset("hidden"), endpoint: undefined };
    const tenant = dataset("tenant");
    const endpointTenant = dataset("endpointTenant");
    const restricted = dataset("restricted");
    const scoped = dataset("scoped");
    const allowed = dataset("allowed");
    const deployment = model([
      hidden,
      { ...tenant, tenant: { kind: "required", field: "org_id" } },
      {
        ...endpointTenant,
        endpoint: { ...endpointTenant.endpoint, tenant: { kind: "required", column: "org_id" } },
      },
      {
        ...restricted,
        endpoint: {
          ...restricted.endpoint,
          access: { kind: "authenticated", roles: ["admin"], scopes: [] },
        },
      },
      {
        ...scoped,
        endpoint: {
          ...scoped.endpoint,
          access: { kind: "authenticated", roles: [], scopes: ["data:read"] },
        },
      },
      {
        ...allowed,
        endpoint: {
          ...allowed.endpoint,
          access: { kind: "authenticated", roles: ["member"], scopes: [] },
        },
      },
    ]);
    // Every role reads tenant-scoped datasets across customers in the app (decision 0022).
    expect(publishedStarters(deployment, "member").map((answer) => answer.dataset)).toEqual([
      "tenant",
      "endpointTenant",
      "allowed",
    ]);
  });

  it("does not invent measures or duplicate a question when the model is small", () => {
    expect(publishedStarters(model([{ ...dataset(), measures: [] }]), "member")).toEqual([]);
    expect(publishedStarters(model([{ ...dataset(), dimensions: [] }]), "member")).toHaveLength(1);
  });
});

describe("the Production chat's suggestion chips", () => {
  it("asks about the model's own measures, one per dataset", () => {
    const subscriptions = {
      ...dataset("subscriptions"),
      timeField: "created_at",
      measures: [{ name: "mrr", label: "MRR", aggregation: "sum" }],
    };
    const tenants = {
      ...dataset("tenants"),
      dimensions: [{ name: "plan", label: "plan", type: "string", groupable: true }],
      measures: [{ name: "account_count", aggregation: "count" }],
    };
    const events = { ...dataset("events"), dimensions: [], measures: [{ name: "sessions" }] };
    expect(
      publishedStarterChips(model([subscriptions, tenants, events]), "member").map(
        (chip) => chip.label,
      ),
    ).toEqual(["MRR over the last 12 months", "Account count by plan", "Total sessions"]);
  });

  it("names the dataset when two chips would otherwise read the same", () => {
    const measures = [{ name: "row_count", label: "Row count", aggregation: "count" }];
    const events = { ...dataset("events"), timeField: "created_at", measures };
    const users = { ...dataset("user_accounts"), timeField: "created_at", measures };
    const plans = { ...dataset("plans"), measures };
    expect(
      publishedStarterChips(model([events, users, plans]), "member").map((chip) => chip.label),
    ).toEqual([
      "Row count in events over the last 12 months",
      "Row count in user accounts over the last 12 months",
      "Row count by Status",
    ]);
  });

  it("names the dataset in matching breakdowns and totals too", () => {
    const labels = (datasets: unknown[]) =>
      publishedStarterChips(model(datasets), "member").map((chip) => chip.label);
    expect(labels([dataset("orders"), dataset("refunds")])).toEqual([
      "Revenue in orders by Status",
      "Revenue in refunds by Status",
    ]);
    const total = (name: string) => ({ ...dataset(name), dimensions: [] });
    expect(labels([total("orders"), total("refunds")])).toEqual([
      "Total Revenue in orders",
      "Total Revenue in refunds",
    ]);
  });

  it("offers no chips when nothing can be asked yet", () => {
    expect(publishedStarterChips(model([]), "member")).toEqual([]);
  });
});

describe("the chat's \"What's in your data\" card", () => {
  it("counts the measures and names a few in plain words, one per dataset first", () => {
    const orders = {
      ...dataset("orders"),
      measures: [
        { name: "revenue", label: "Revenue", aggregation: "sum" },
        { name: "order_count", aggregation: "count" },
      ],
    };
    const events = { ...dataset("events"), measures: [{ name: "active_users" }] };
    expect(publishedDataSummary(model([orders, events]), "analyst")).toEqual({
      measures: 3,
      examples: ["Revenue", "active users", "order count"],
    });
  });

  it("has nothing to say when there is nothing to ask", () => {
    expect(publishedDataSummary(model([{ ...dataset(), measures: [] }]), "member")).toBeNull();
  });
});
