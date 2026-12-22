import { describe, expect, it } from "vitest";

import {
  assignClusters,
  clusterId,
  feedbackGroupKey,
  normaliseFeedbackText,
  similarity,
  type ClusterableReport,
  type KnownCluster,
} from "./cluster";

function report(
  id: string,
  summary: string,
  overrides: Partial<ClusterableReport> = {},
): ClusterableReport {
  return {
    id,
    surface: "project_mcp",
    tool: "query_dataset",
    errorCode: "MCP_INVALID_ARGUMENTS",
    summary,
    createdAt: new Date(`2026-11-10T10:00:0${id.length % 10}Z`),
    ...overrides,
  };
}

function ids() {
  let next = 0;
  return () => `cluster-${++next}`;
}

describe("normaliseFeedbackText", () => {
  it("keeps the words that identify a problem", () => {
    expect(
      normaliseFeedbackText(
        "The grain=month filter on created_at was refused for request req_0a1b2c3d4e5f and id 3f2a1c9e-1b2d-4c3e-8f9a-0b1c2d3e4f5a [redacted:token]",
      ),
    ).toEqual(["created_at", "filter", "grain", "month", "refused", "request"]);
  });

  it("folds plurals and case", () => {
    expect(normaliseFeedbackText("Datasets QUERIES dataset query")).toEqual(["dataset", "query"]);
  });
});

describe("similarity", () => {
  it("is the share of words in common", () => {
    expect(similarity(["a", "b"], ["a", "b"])).toBe(1);
    expect(similarity(["a", "b"], ["b", "c"])).toBeCloseTo(1 / 3);
    expect(similarity([], [])).toBe(1);
    expect(similarity(["a"], [])).toBe(0);
  });
});

describe("feedbackGroupKey", () => {
  it("groups by surface, tool and error code", () => {
    expect(feedbackGroupKey({ surface: "v1", tool: " Query_Dataset ", errorCode: null })).toBe(
      "v1|query_dataset|-",
    );
  });
});

describe("assignClusters", () => {
  it("puts reports of the same problem together and different problems apart", () => {
    const { assignments, created } = assignClusters(
      [
        report("r1", "query_dataset refuses grain month on created_at"),
        report("r2", "grain month refused on created_at by query_dataset"),
        report("r3", "list_datasets returns nothing for the orders project"),
      ],
      [],
      ids(),
    );
    expect(created.map((cluster) => cluster.title)).toEqual([
      "query_dataset refuses grain month on created_at",
      "list_datasets returns nothing for the orders project",
    ]);
    expect(assignments.get("r1")).toBe(assignments.get("r2"));
    expect(assignments.get("r3")).not.toBe(assignments.get("r1"));
  });

  it("never merges reports from different tools, error codes or surfaces", () => {
    const summary = "the tenant was not found";
    const { created } = assignClusters(
      [
        report("a", summary),
        report("b", summary, { tool: "list_datasets" }),
        report("c", summary, { errorCode: "MCP_UNAUTHORIZED" }),
        report("d", summary, { surface: "connector" }),
      ],
      [],
      ids(),
    );
    expect(created).toHaveLength(4);
  });

  it("joins an existing cluster before starting a new one", () => {
    const existing: KnownCluster = {
      id: "known",
      groupKey: "project_mcp|query_dataset|mcp_invalid_arguments",
      signature: normaliseFeedbackText("query_dataset refuses grain month on created_at"),
      createdAt: new Date("2026-11-01T00:00:00Z"),
    };
    const { assignments, created } = assignClusters(
      [report("r1", "Query_dataset refused the month grain for created_at")],
      [existing],
      ids(),
    );
    expect(created).toEqual([]);
    expect(assignments.get("r1")).toBe("known");
  });

  it("names a new cluster after its group and first report, so two runs create the same one", () => {
    const reports = [
      report("r1", "query_dataset refuses grain month on created_at"),
      report("r2", "grain month refused on created_at by query_dataset"),
    ];
    const first = assignClusters(reports, []);
    const second = assignClusters(reports, []);
    expect(first.created.map(({ id }) => id)).toEqual([
      clusterId("project_mcp|query_dataset|mcp_invalid_arguments", "r1"),
    ]);
    expect(second.created.map(({ id }) => id)).toEqual(first.created.map(({ id }) => id));
    expect([...second.assignments]).toEqual([...first.assignments]);
    expect(clusterId("a|b|c", "r1")).not.toBe(clusterId("a|b|d", "r1"));
    expect(clusterId("a|b|c", "r1")).not.toBe(clusterId("a|b|c", "r2"));
  });

  it("gives the same clusters whatever order the reports arrive in", () => {
    const reports = [
      report("r1", "schema notes missing for revenue measure", {
        createdAt: new Date("2026-11-10T01:00:00Z"),
      }),
      report("r2", "revenue measure schema notes are missing", {
        createdAt: new Date("2026-11-10T02:00:00Z"),
      }),
      report("r3", "orders dataset times out", { createdAt: new Date("2026-11-10T03:00:00Z") }),
    ];
    const forward = assignClusters(reports, [], ids());
    const backward = assignClusters([...reports].reverse(), [], ids());
    expect([...backward.assignments.entries()].sort()).toEqual(
      [...forward.assignments.entries()].sort(),
    );
  });
});
