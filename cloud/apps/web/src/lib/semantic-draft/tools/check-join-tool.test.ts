import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { joinProblem, type JoinCheck } from "@hypequery/onboard-engine/join-check";
import { checkJoinInput, joinCheckForModel, joinCheckRequest } from "./check-join-tool";
import { toolActivity, toolStep } from "@/lib/chat/activity";
import { toolsFor } from "@/lib/assistant/tools";

const column = (name: string, type = "UInt32") => ({ name, type, comment: "", supported: true });
const schema: DiscoveredSchema = {
  database: "hq_feedback",
  truncated: false,
  tables: [
    {
      name: "responses",
      comment: "",
      supported: true,
      columns: [
        column("project_id"),
        column("customer_ref", "Nullable(String)"),
        { ...column("touchpoint", "LowCardinality(String)"), stats: { distinct: 4 } },
      ],
    },
    {
      name: "projects",
      comment: "",
      supported: true,
      columns: [column("project_id"), column("source", "Enum8('survey' = 1, 'tickets' = 3)")],
    },
    {
      name: "subscribers",
      comment: "",
      supported: true,
      columns: [column("subscriber_id", "String")],
    },
  ],
};
const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "responses",
      source: "responses",
      dimensions: [{ name: "customer", source: { kind: "column", column: "customer_ref" } }],
      measures: [],
      filters: [],
      relationships: [
        {
          name: "project",
          kind: "belongsTo",
          target: "projects",
          from: "project_id",
          to: "project_id",
          queryable: true,
        },
      ],
    },
    {
      name: "projects",
      source: "projects",
      dimensions: [],
      measures: [],
      filters: [],
      relationships: [],
    },
  ],
} as unknown as ProtocolDeploymentContract;

const telco: JoinCheck = {
  child: { table: "responses", column: "customer_ref" },
  parent: { table: "subscribers", column: "subscriber_id" },
  status: "measured",
  reason: "45% of 400 sampled customer_ref values match subscribers.subscriber_id.",
  childRows: 1000,
  childKeys: 400,
  matchedKeys: 180,
  containment: 0.45,
  parentRows: 500,
  parentKeys: 500,
  repeatedKeys: 0,
  unique: true,
  fanOutRows: 0,
  split: {
    table: "projects",
    column: "source",
    via: { childColumn: "project_id", parentColumn: "project_id" },
    groups: [
      { value: "tickets", childRows: 450, matchedRows: 450 },
      { value: "survey", childRows: 550, matchedRows: 0 },
    ],
    truncated: false,
    conditional: true,
  },
};

describe("check_join", () => {
  it("is offered in drafts only and labelled in chat activity", () => {
    const names = (kind: "draft" | "published") =>
      toolsFor({ kind } as never).map((spec) => spec.tool.name);
    expect(names("draft")).toContain("check_join");
    expect(names("published")).not.toContain("check_join");
    const input = {
      dataset: "responses",
      from: "customer",
      target: "subscribers",
      to: "subscriber_id",
    };
    expect(toolActivity("check_join", input)).toBe("Checking the join responses → subscribers");
    expect(toolStep("check_join", input, true)).toBe("Checked the join responses → subscribers");
  });

  it("reads datasets, dimensions and tables, and splits through an existing belongsTo", () => {
    const input = checkJoinInput.parse({
      dataset: "responses",
      from: "customer",
      target: "subscribers",
      to: "subscriber_id",
      split_by: "project.source",
    });
    expect(joinCheckRequest(input, contract, schema)).toEqual({
      child: { table: "responses", column: "customer_ref" },
      parent: { table: "subscribers", column: "subscriber_id" },
      split: {
        table: "projects",
        column: "source",
        via: { childColumn: "project_id", parentColumn: "project_id" },
      },
    });
    expect(joinCheckRequest({ ...input, split_by: "touchpoint" }, contract, schema)).toMatchObject({
      split: { table: "responses", column: "touchpoint" },
    });
    expect(joinCheckRequest({ ...input, split_by: "nope.source" }, contract, schema)).toContain(
      "isn't a many-to-one relationship",
    );
    expect(checkJoinInput.safeParse({ ...input, split_by: "a.b.c" }).success).toBe(false);
  });

  it("says the match depends on the split, and sends only declared split values", () => {
    const shown = joinCheckForModel(telco, schema, { mode: "none", overrides: [] });
    expect(shown.split).toMatchObject({ by: "projects.source", matchDependsOnIt: true });
    // Enum values are declared in the type, so even "none" may name them.
    expect(shown.split!.groups[0]).toEqual({ value: "tickets", rows: 450, matchedRows: 450 });
    expect(shown.manyToOne).toContain("Not safe to add as belongsTo/hasOne without asking");

    const sampled = {
      ...telco,
      split: { ...telco.split!, table: "responses", column: "touchpoint", via: undefined },
    };
    const hidden = joinCheckForModel(sampled, schema, { mode: "none", overrides: [] });
    expect(JSON.stringify(hidden)).not.toContain("tickets");
    expect(hidden.split!.groups[0]!.value).toBe("value 1");
  });

  it("treats only an exactly unique, well-matched key as safe", () => {
    expect(joinProblem({ ...telco, containment: 1, split: undefined })).toBeNull();
    expect(joinProblem({ ...telco, containment: 1, unique: false, repeatedKeys: 1 })).toContain(
      "repeat",
    );
    expect(joinProblem({ ...telco, status: "skipped", reason: "Too many rows." })).toContain(
      "couldn't be measured",
    );
    expect(joinProblem(undefined)).toContain("No check_join evidence");
  });
});
