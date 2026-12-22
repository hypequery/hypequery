import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type {
  DiscoveredColumn,
  DiscoveredSchema,
  DiscoveredTable,
} from "@hypequery/onboard-engine/introspection";
import {
  runMeasureFindings,
  scalesOf,
  separation,
  share,
  withMeasureFindings,
} from "@hypequery/onboard-engine/measure-findings";
import { preDraftQuestions } from "../setup/pre-draft";
import { additivityOf, snapshotColumns } from "@hypequery/onboard-engine/column-semantics-reasons";
import { applyIssueAnswers, onboardingIssues } from "./issues";
import { heldMeasureIssues } from "@/lib/semantic-draft/checks/held-measure-issues";
import { numberFindings } from "../evidence/number-findings";
import { worthKnowingMessage } from "../client/worth-knowing-answers";

// hq_feedback (re-test 2026-11-02, rows 9–11): canned results in ClickHouse's shapes, with
// the sample's real numbers; measure-findings.clickhouse.test.ts runs the same SQL for real.
const column = (name: string, type: string): DiscoveredColumn => ({
  name,
  type,
  comment: "",
  supported: true,
});
const table = (
  name: string,
  rows: number,
  sortingKey: string,
  columns: DiscoveredColumn[],
): DiscoveredTable => ({
  name,
  rows,
  sortingKey,
  columns,
  supported: true,
  comment: "",
  engine: "MergeTree",
});
const base: DiscoveredSchema = {
  database: "hq_feedback",
  truncated: false,
  tables: [
    table("projects", 30, "org_id, project_id", [
      column("project_id", "UInt32"),
      column("score_type", "Enum8('none' = 0, 'nps' = 1, 'csat' = 2, 'stars' = 3, 'enps' = 4)"),
    ]),
    table("responses", 94_434, "response_id", [
      column("response_id", "UInt64"),
      column("project_id", "UInt32"),
      column("score", "Nullable(UInt8)"),
      column("nps_group", "Enum8('none' = 0, 'detractor' = 1, 'passive' = 2, 'promoter' = 3)"),
      column("is_test", "Bool"),
    ]),
    table("comments", 72_407, "comment_id", [
      column("comment_id", "UInt64"),
      column("response_id", "UInt64"),
      column("is_empty_answer", "Bool"),
    ]),
    table("org_unit_headcount", 696, "unit_id, month", [
      column("unit_id", "UInt32"),
      column("month", "Date"),
      column("headcount", "UInt32"),
    ]),
  ],
};
const map = (entries: Record<string, number | string>) => [
  Object.keys(entries),
  Object.values(entries),
];
const canned = (sql: string) => {
  if (sql.includes("minMap"))
    return {
      rows: "90000",
      fractional: "0",
      lo: 0,
      hi: 10,
      // nps_group buckets one scale: never mixed scales.
      mn0: map({ none: 1, detractor: 0, passive: 7, promoter: 9 }),
      mx0: map({ none: 5, detractor: 6, passive: 8, promoter: 10 }),
      n0: map({ none: "44901", detractor: "22930", passive: "10046", promoter: "16557" }),
      mn1: map({ false: 0, true: 0 }),
      mx1: map({ false: 10, true: 10 }),
      n1: map({ false: "89900", true: "100" }),
      mn2: map({ csat: 1, enps: 0, nps: 0, stars: 1 }),
      mx2: map({ csat: 5, enps: 10, nps: 10, stars: 5 }),
      n2: map({ csat: "26098", enps: "1243", nps: "48290", stars: "14560" }),
      z0: map({ enps: "1200", nps: "48000" }),
    };
  if (sql.includes("uniqExact(tuple"))
    return sql.includes("org_unit_headcount")
      ? { rows: "696", k0: "696", e0: "29", d0: "24" }
      : { rows: "1000", k0: "1000", e0: "1000", d0: "1000" };
  if (sql.includes("comments")) return { rows: "72407", g0: "2889", h0: "81" };
  return { rows: "94434", g0: "102" };
};
const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "responses",
      source: "responses",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      relationships: [],
      measures: [
        { name: "avg_score", aggregation: "avg", field: "score", filters: [] },
        { name: "response_count", aggregation: "count", field: "response_id", filters: [] },
      ],
    },
    {
      name: "comments",
      source: "comments",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      relationships: [],
      measures: [{ name: "comment_count", aggregation: "count", field: "comment_id", filters: [] }],
    },
    {
      name: "headcount",
      source: "org_unit_headcount",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      relationships: [],
      measures: [{ name: "headcount", aggregation: "sum", field: "headcount", filters: [] }],
    },
  ],
} as unknown as ProtocolDeploymentContract;

async function analysed() {
  let schema = base;
  for (const { name } of base.tables) {
    const report = await runMeasureFindings({
      schema: base,
      contract,
      table: name,
      selected: base.tables.map((item) => item.name),
      query: async (sql) => JSON.stringify(canned(sql)),
    });
    schema = withMeasureFindings(schema, name, report.findings);
  }
  return schema;
}

describe("measure findings", () => {
  it("tells scales from buckets of one scale, and words small shares honestly", () => {
    const group = (key: string, min: number, max: number) => ({ key, min, max, rows: 100 });
    expect(scalesOf([group("nps", 0, 10), group("csat", 1, 5)], 200)).toEqual([
      [0, 10],
      [1, 5],
    ]);
    expect(
      scalesOf([group("detractor", 0, 6), group("none", 1, 5), group("promoter", 9, 10)], 300),
    ).toEqual([]);
    // Counts that differ by project (topic_daily.positive by projects.source) are not scales.
    expect(
      scalesOf([group("survey", 0, 97), group("reviews", 0, 78), group("tickets", 0, 21)], 300),
    ).toEqual([]);
    expect(scalesOf([group("survey", 0, 50), group("reviews", 0, 33)], 200)).toEqual([]);
    expect(scalesOf([group("survey", 0, 10), group("reviews", 0, 33)], 200)).toEqual([]);
    expect([share(2889, 72407), share(102, 94434), share(1, 94434)]).toEqual([
      "4%",
      "0.1%",
      "under 0.1%",
    ]);
  });

  it("picks the split whose groups each hold one scale", () => {
    // Cells keyed `score_type␟source`: survey projects hold both nps (0–10) and csat (1–5).
    const cell = (type: string, source: string, min: number, max: number, rows = 100) => ({
      key: `${type}\x1f${source}`,
      min,
      max,
      rows,
    });
    const cells = [
      cell("nps", "survey", 0, 10, 500),
      cell("csat", "survey", 1, 5, 80),
      cell("csat", "tickets", 1, 5, 180),
      cell("stars", "reviews", 1, 5, 150),
      cell("enps", "employee_survey", 0, 10, 12),
    ];
    expect(separation(cells, 0, 922)).toBe(1);
    expect(separation(cells, 1, 922)).toBeLessThan(0.5);
  });

  it("asks to read a rollup's source instead, before the draft", async () => {
    const rollup: DiscoveredSchema = {
      ...base,
      tables: [
        ...base.tables,
        {
          ...table("comment_topics", 113_851, "project_id, topic_id, comment_id", [
            column("comment_id", "UInt64"),
            column("version", "UInt32"),
          ]),
          engine: "ReplacingMergeTree",
          engineMetadata: { family: "ReplacingMergeTree", versionColumn: "version" },
        },
        {
          ...table("topic_daily", 37_616, "project_id, topic_id, day", [
            column("day", "Date"),
            column("positive", "UInt64"),
          ]),
          engine: "SummingMergeTree",
        },
        {
          ...table("topic_daily_mv", 0, "", []),
          engine: "MaterializedView",
          engineMetadata: {
            family: "MaterializedView",
            target: "topic_daily",
            source: "comment_topics",
          },
        },
      ],
    };
    const drafted = {
      ...contract,
      datasets: [
        ...contract.datasets,
        {
          name: "topic_daily",
          source: "topic_daily",
          tenant: { kind: "not-required" },
          dimensions: [],
          filters: [],
          relationships: [],
          measures: [{ name: "positive", aggregation: "sum", field: "positive", filters: [] }],
        },
      ],
    } as unknown as ProtocolDeploymentContract;
    const report = await runMeasureFindings({
      schema: rollup,
      contract: drafted,
      table: "topic_daily",
      selected: ["comment_topics", "topic_daily"],
      query: async () => {
        throw new Error("no query expected");
      },
    });
    expect(report.queries).toBe(0);
    const schema = withMeasureFindings(rollup, "topic_daily", report.findings);
    const issue = onboardingIssues(schema, drafted).find((item) => item.kind === "rollup")!;
    expect(issue).toMatchObject({
      id: "rollup:topic_daily",
      askBeforeDraft: true,
      measures: ["topic_daily.positive"],
    });
    expect(issue.finding).toContain("counts that row twice");
    const [question] = preDraftQuestions({ schema, onboardingIssues: [issue] }, ["topic_daily"]);
    expect(question!.options.map((option) => option.label)).toEqual([
      "Use comment_topics instead",
      "Keep both",
    ]);
    const finding = numberFindings(schema, drafted, {}, [issue]).find(
      (item) => item.kind === "rollup",
    )!;
    expect(finding.fix?.request).toContain("Leave topic_daily out of the model");
    expect(finding.ask?.requests?.["Keep both"]).toContain("caveats");
  });

  it("raises each finding as an issue to ask before the first draft, naming only the measures it changes", async () => {
    const schema = await analysed();
    const issues = onboardingIssues(schema, contract);
    expect(issues.map((issue) => [issue.id, issue.askBeforeDraft, issue.measures])).toEqual([
      ["mixed-scale:responses.score", true, ["responses.avg_score"]],
      ["mixed-scale:responses.nps_group", true, []],
      ["flag-rows:responses.is_test", true, ["responses.avg_score", "responses.response_count"]],
      ["flag-rows:comments.is_empty_answer", true, ["comments.comment_count"]],
      ["snapshot:org_unit_headcount.headcount", true, ["headcount.headcount"]],
    ]);
    expect(issues[0]!.finding).toBe("`score` mixes 0–10 and 1–5 scales (projects.score_type).");
    // Questions, not holds: the answer changes the draft.
    expect(heldMeasureIssues(contract, [], schema)).toEqual([]);
  });

  it("asks with the suggested option first and applies the chosen option to the draft", async () => {
    const schema = await analysed();
    const issues = onboardingIssues(schema, contract);
    const findings = numberFindings(schema, contract, {}, issues);
    const scale = findings.find((item) => item.id === "mixed-scale:responses.score")!;
    expect(scale.summary).toBe(
      "responses.avg_score mixes 0–10 and 1–5 scales (projects.score_type).",
    );
    expect(scale.ask).toMatchObject({
      options: ["Separate measure per score type", "Split by score type", "Leave as is"],
      recommended: "Separate measure per score type",
    });
    const snapshot = findings.find((item) => item.kind === "snapshot")!;
    expect(snapshot.ask?.options).toEqual([
      "Latest period",
      "Average over the period",
      "Add up (it's a flow)",
    ]);
    expect(snapshot.fix?.request).toContain("from sum to argMax");
    // The measured flag replaces the name-only staff question for the same column.
    expect(findings.some((item) => item.id === "internal-rows:responses.is_test")).toBe(false);
    expect(
      findings.find((item) => item.id === "flag-rows:comments.is_empty_answer")?.fix?.request,
    ).toContain("is_empty_answer = false");
    const message = worthKnowingMessage(findings, [
      { id: snapshot.id, selected: ["Add up (it's a flow)"], text: "" },
    ] as never);
    expect(message?.message).toContain("Keep headcount.headcount as sums");

    const id = (value: string) => issues.find((issue) => issue.id === value)!;
    const { resolutions } = applyIssueAnswers({
      schema,
      contract,
      userId: "u1",
      now: "2026-11-02T00:00:00Z",
      answers: [
        {
          issueId: id("mixed-scale:responses.score").id,
          fingerprint: id("mixed-scale:responses.score").fingerprint,
          answer: "approve",
        },
        {
          issueId: id("snapshot:org_unit_headcount.headcount").id,
          fingerprint: id("snapshot:org_unit_headcount.headcount").fingerprint,
          answer: "reject",
          text: "Average over the period",
        },
      ],
    });
    // A scale reached through a relationship can't be a measure filter yet.
    expect(resolutions[0]).toMatchObject({ hold: false, answer: "approve" });
    expect(resolutions[0]!.claim).toContain("through a relationship yet");
    expect(resolutions[0]!.claim).not.toMatch(/K-\d+/);
    expect(resolutions[1]!.claim).toContain("from sum to avg");
    expect(
      numberFindings(schema, contract, {}, onboardingIssues(schema, contract, resolutions)).find(
        (item) => item.kind === "snapshot",
      )?.addressed,
    ).toBe(true);
  });

  it("asks about a child table's rows on excluded parent rows once the parent's are excluded", async () => {
    const schema = await analysed();
    const before = onboardingIssues(schema, contract);
    expect(before.some((issue) => issue.id === "flag-rows:comments<-responses.is_test")).toBe(
      false,
    );
    const parent = before.find((issue) => issue.id === "flag-rows:responses.is_test")!;
    const { resolutions } = applyIssueAnswers({
      schema,
      contract,
      userId: "u1",
      answers: [{ issueId: parent.id, fingerprint: parent.fingerprint, answer: "approve" }],
    });
    expect(resolutions[0]!.claim).toContain("is_test = false");
    const child = onboardingIssues(schema, contract, resolutions).find(
      (issue) => issue.id === "flag-rows:comments<-responses.is_test",
    );
    expect(child).toMatchObject({
      askBeforeDraft: true,
      column: "response_id",
      measures: ["comments.comment_count"],
    });
    const asked = numberFindings(
      schema,
      contract,
      {},
      onboardingIssues(schema, contract, resolutions),
    ).find((item) => item.id === child!.id);
    // Measure filters can't reach responses.is_test, so the fix is a view, not response.is_test.
    expect(asked?.fix?.request).toContain("CREATE VIEW");
    expect(asked?.fix?.request).not.toMatch(/K-\d+/);
    // Including the parent's rows asks nothing about the child.
    const kept = applyIssueAnswers({
      schema,
      contract,
      userId: "u1",
      answers: [
        {
          issueId: parent.id,
          fingerprint: parent.fingerprint,
          answer: "reject",
          text: "Include them",
        },
      ],
    });
    expect(
      onboardingIssues(schema, contract, kept.resolutions).some((issue) => issue.id === child!.id),
    ).toBe(false);
  });

  it("feeds the snapshot finding into additivity", async () => {
    const schema = await analysed();
    expect(snapshotColumns(schema, "org_unit_headcount")).toEqual(new Set(["headcount"]));
    const sum = { name: "headcount", aggregation: "sum", field: "headcount", filters: [] } as never;
    expect(additivityOf(sum, true)).toMatchObject({
      kind: "possible-semi-additive",
      basis: "sample",
    });
    // Without the measured snapshot, only a level-like name is a hint; headcount needs the data.
    expect(additivityOf(sum).kind).toBe("unknown");
    expect(additivityOf({ ...(sum as object), field: "balance" } as never).kind).toBe(
      "possible-semi-additive",
    );
    expect(additivityOf({ ...(sum as object), field: "amount" } as never).kind).toBe("unknown");
  });
});
