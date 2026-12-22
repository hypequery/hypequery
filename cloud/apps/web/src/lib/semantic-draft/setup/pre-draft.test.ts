import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { JoinCandidate } from "@hypequery/onboard-engine/join-candidates";
import type { OnboardingIssue } from "../issues/issues";
import {
  DONT_JOIN_ANY,
  JOINS_QUESTION_ID,
  USED_BY_DESCRIPTION,
  heldJoins,
  joinChoices,
  joinRows,
  preDraftIssueAnswers,
  preDraftQuestions,
  preDraftRequest,
  settledJoins,
} from "./pre-draft";

const proof = (childRows: number) => ({
  sql: "SELECT 1",
  result: { child_rows: childRows },
  at: "",
});
const candidate = (patch: Partial<JoinCandidate>): JoinCandidate => ({
  id: "a".repeat(64),
  child: { table: "responses", column: "project_id" },
  parent: { table: "projects", column: "project_id" },
  sources: ["name"],
  entityNameMatch: true,
  fingerprint: "fp",
  outcome: "proposed",
  reason: "",
  containment: 1,
  parentUniqueness: 1,
  repeatedParentKeys: 0,
  fanOutRows: 0,
  proof: proof(10_000),
  ...patch,
});
// The two hq_feedback cases: booking refs reused across flights, telco-only customer refs.
const bookings = candidate({
  id: "b".repeat(64),
  child: { table: "responses", column: "booking_ref" },
  parent: { table: "bookings", column: "booking_ref" },
  outcome: "rejected",
  cardinality: "N:M",
  parentUniqueness: 216_509 / 218_006,
  repeatedParentKeys: 1_497,
  fanOutRows: 325,
  proof: proof(25_633),
});
const subscribers = candidate({
  id: "c".repeat(64),
  child: { table: "responses", column: "customer_ref" },
  parent: { table: "subscribers", column: "subscriber_id" },
  sources: ["key"],
  outcome: "rejected",
  containment: 0.45,
  split: {
    table: "projects",
    column: "source",
    via: { childColumn: "project_id", parentColumn: "project_id" },
    groups: [
      { value: "survey", childRows: 2_796, matchedRows: 0 },
      { value: "tickets", childRows: 18_425, matchedRows: 18_425 },
    ],
    truncated: false,
    conditional: true,
  },
});
const projects = candidate({});
const schema = (candidates: JoinCandidate[]): DiscoveredSchema => ({
  database: "hq_feedback",
  truncated: false,
  tables: [],
  joinCandidates: { candidates, fingerprint: "fp", queries: 3, omitted: 0, at: "" },
});
const tables = ["responses", "bookings", "projects", "subscribers"];
const issue = (patch: Partial<OnboardingIssue>): OnboardingIssue =>
  ({
    id: "scale:responses:score",
    table: "responses",
    kind: "grain",
    evidence: "sample",
    finding: "responses.score mixes 0–10 and 1–5 scales.",
    proposedDefault: "Split scores by projects.score_type.",
    effect: "An average across scales means nothing.",
    fingerprint: "fp",
    measures: [],
    ...patch,
  }) as OnboardingIssue;

const skipped = (id: string, reason: string, patch: Partial<JoinCandidate> = {}) =>
  candidate({
    id: id.repeat(64),
    child: { table: "responses", column: `${id}_id` },
    parent: { table: "projects", column: `${id}_id` },
    outcome: "skipped",
    reason,
    containment: undefined,
    parentUniqueness: undefined,
    repeatedParentKeys: undefined,
    proof: undefined,
    ...patch,
  });
const partial = candidate({
  id: "d".repeat(64),
  child: { table: "responses", column: "agent_id" },
  parent: { table: "subscribers", column: "agent_id" },
  containment: 0.82,
});
const manyToMany = candidate({
  id: "e".repeat(64),
  child: { table: "responses", column: "channel_id" },
  parent: { table: "bookings", column: "channel_id" },
  outcome: "rejected",
  cardinality: "N:M",
  parentUniqueness: 0.2,
  repeatedParentKeys: 40_000,
});
const poor = candidate({
  id: "f".repeat(64),
  child: { table: "bookings", column: "project_id" },
  parent: { table: "projects", column: "project_id" },
  outcome: "rejected",
  containment: 0.3,
});

describe("joins I'll add", () => {
  it("lists each measured join with its evidence and suggestion, and leaves rejected ones out", () => {
    const rows = joinRows(
      schema([
        projects,
        bookings,
        subscribers,
        partial,
        manyToMany,
        poor,
        skipped("1", "Too many rows to read. No relationship was established."),
        skipped("2", "Timeout exceeded: elapsed 30s. No relationship was established."),
        skipped("3", "Empty or low-cardinality input cannot establish a join.", {
          proof: proof(4),
        }),
        skipped("4", "Key type mismatch: String vs UInt64."),
        candidate({ id: "9".repeat(64), decision: { kind: "rejected", userId: "u", at: "" } }),
      ]),
      tables,
    );
    expect(
      rows.map(({ join, case: kind, evidence, keep, suggestion }) => ({
        join,
        kind,
        evidence,
        keep,
        suggestion,
      })),
    ).toEqual([
      {
        join: "responses.project_id → projects.project_id",
        kind: "safe",
        evidence: "every key matched, unique key",
        keep: true,
        suggestion: "Keep",
      },
      {
        join: "responses.booking_ref → bookings.booking_ref",
        kind: "repeats",
        evidence: "1,497 keys repeat (99.3% unique)",
        keep: false,
        suggestion: "Hold",
      },
      {
        join: "responses.customer_ref → subscribers.subscriber_id",
        kind: "conditional",
        evidence: "matches only where projects.source is tickets",
        keep: true,
        suggestion: "Join for those rows",
      },
      {
        join: "responses.agent_id → subscribers.agent_id",
        kind: "partial",
        evidence: "only 82% of keys matched, unique key",
        keep: false,
        suggestion: "Don't join",
      },
      {
        join: "responses.1_id → projects.1_id",
        kind: "unmeasured",
        evidence: "too much data to check within the read limit",
        keep: false,
        suggestion: "Couldn't check",
      },
      {
        join: "responses.2_id → projects.2_id",
        kind: "unmeasured",
        evidence: "ran out of time",
        keep: false,
        suggestion: "Couldn't check",
      },
    ]);
    // Only the safe join is settled without a choice.
    expect(settledJoins(schema([projects, bookings, partial]), tables)).toEqual([projects]);
  });

  it.each([
    [
      "Most recently modified partition metadata is unavailable; no oldest-row fallback. No relationship was established.",
      "couldn't find recent rows to sample without reading the whole table",
    ],
    [
      "Engine row resolution is unsupported. No relationship was established.",
      "can't sample this kind of table yet, such as a view or materialized view",
    ],
    [
      "Query budget exhausted; no relationship was established.",
      "there were too many joins to check them all",
    ],
    [
      "Code: 241. DB::Exception: Query memory limit exceeded: would use 128.53 MiB (attempt to allocate chunk of 4.03 MiB), maximum: 128.00 MiB. No relationship was established.",
      "the table or query exceeds the memory limit for onboarding checks",
    ],
    [
      "Code: 241. DB::Exception: Memory limit (for query) exceeded. No relationship was established.",
      "the table or query exceeds the memory limit for onboarding checks",
    ],
    [
      "Code: 241. DB::Exception: Memory limit (total) exceeded. No relationship was established.",
      "ClickHouse ran out of memory",
    ],
    [
      "Code: 497. DB::Exception: reader: Not enough privileges. No relationship was established.",
      "this connection can't read one of the tables",
    ],
    [
      "The sampled child rows or the parent table had no keys to compare.",
      "one of the tables had no values in these columns to compare",
    ],
    ["Something unexpected. No relationship was established.", "something unexpected"],
    ["", "the check didn't run"],
  ])("explains a skipped check in plain words: %s", (reason, evidence) => {
    const [row] = joinRows(schema([skipped("5", reason)]), tables);
    expect(row).toMatchObject({ case: "unmeasured", evidence, suggestion: "Couldn't check" });
  });

  it("lists only joins among the chosen tables and reads unknown fields defensively", () => {
    const odd = { ...candidate({ id: "7".repeat(64) }), child: undefined } as never;
    expect(joinRows(schema([projects, bookings, odd]), ["responses", "projects"])).toHaveLength(1);
  });

  it("flags a join only when the business description names both of its tables", () => {
    const rows = joinRows(
      schema([projects, bookings, subscribers]),
      tables,
      "We track NPS responses per booking for our airline clients.",
    );
    expect(rows.map((row) => row.used)).toEqual([false, true, false]);
    const [question] = preDraftQuestions(
      { schema: schema([projects, bookings]) },
      tables,
      "Responses by project",
    );
    // "Responses" alone doesn't tag every join from responses: bookings isn't named.
    expect(question!.tags).toEqual({
      "responses.project_id → projects.project_id": ["Suggested: Keep", USED_BY_DESCRIPTION],
      "responses.booking_ref → bookings.booking_ref": ["Suggested: Hold"],
    });
  });

  it("doesn't flag a join because the description shares a word with its key column", () => {
    // "booking" names the key `booking_ref`, but not the responses table.
    const rows = joinRows(schema([bookings]), tables, "Booking refs per flight");
    expect(rows.map((row) => row.used)).toEqual([false]);
  });

  it("asks one joins step first, the kept joins pre-selected, and none when nothing is listed", () => {
    const questions = preDraftQuestions(
      {
        schema: schema([projects, bookings, subscribers]),
        onboardingIssues: [issue({ askBeforeDraft: true })],
      },
      tables,
    );
    expect(questions.map((question) => question.id)).toEqual([JOINS_QUESTION_ID, "issue-0"]);
    expect(questions[0]).toMatchObject({
      question: "Joins I'll add",
      multiSelect: true,
      noneLabel: DONT_JOIN_ANY,
      suggested: [
        "responses.project_id → projects.project_id",
        "responses.customer_ref → subscribers.subscriber_id",
      ],
    });
    expect(preDraftQuestions({ schema: schema([manyToMany, poor]) }, tables)).toEqual([]);
  });

  it("adds the kept joins, records the rest as rejected and never passes split values", () => {
    const questions = preDraftQuestions(
      { schema: schema([projects, bookings, subscribers, partial]) },
      tables,
    );
    // The member keeps the repeated key and drops the conditional one.
    const answers = [
      {
        id: JOINS_QUESTION_ID,
        selected: [
          "responses.project_id → projects.project_id",
          "responses.booking_ref → bookings.booking_ref",
        ],
      },
    ];
    expect(heldJoins(questions, answers)).toEqual(["c".repeat(64), "d".repeat(64)]);
    const request = preDraftRequest(questions, answers)!;
    expect(request).toContain("list the joins added and the joins left out");
    expect(request).toContain(
      "- Add responses.project_id → projects.project_id: add it after check_join.",
    );
    expect(request).toMatch(
      /- Add responses\.booking_ref → bookings\.booking_ref: the user kept it although its target key repeats; .*user_confirmed: true/,
    );
    expect(request).toContain(
      "- Leave out responses.customer_ref → subscribers.subscriber_id: recorded as rejected; don't add it.",
    );
    expect(request).not.toContain("tickets");
  });

  it("keeps the suggestions when skipped, and leaves every join out on Don't join any", () => {
    const questions = preDraftQuestions({ schema: schema([projects, bookings]) }, tables);
    const skippedAnswer = [{ id: JOINS_QUESTION_ID, selected: [], skipped: true }];
    expect(joinChoices(questions, skippedAnswer).kept.map((row) => row.case)).toEqual(["safe"]);
    const none = [{ id: JOINS_QUESTION_ID, selected: [] }];
    expect(heldJoins(questions, none)).toEqual(["a".repeat(64), "b".repeat(64)]);
    expect(preDraftRequest(questions, none)).not.toContain("- Add");
  });
});

describe("pre-draft questions", () => {
  it("selects issues by askBeforeDraft, whatever their kind, and skips resolved ones", () => {
    const marked = issue({ askBeforeDraft: true, kind: "future-kind" as never });
    const resolved = issue({ id: "other", askBeforeDraft: true, resolution: {} as never });
    const questions = preDraftQuestions(
      { schema: schema([]), onboardingIssues: [marked, resolved, issue({ id: "later" })] },
      tables,
    );
    expect(questions.map((question) => question.subject)).toEqual([
      {
        kind: "issue",
        issueId: "scale:responses:score",
        table: "responses",
        fingerprint: "fp",
        recommended: "Use the suggested default",
        own: false,
      },
    ]);
    expect(questions[0]!.options[0]!.description).toBe("Split scores by projects.score_type.");
  });

  it("asks a measured finding with its own options and saves each answer as a decision", () => {
    const snapshot = issue({
      id: "snapshot:org_unit_headcount.headcount",
      table: "org_unit_headcount",
      kind: "snapshot" as never,
      askBeforeDraft: true,
      fingerprint: "snap",
      measures: ["org_unit_headcount.headcount"],
      detail: { kind: "snapshot", column: "headcount", entity: "unit_id", date: "month" },
    } as Partial<OnboardingIssue>);
    const flagged = issue({ id: "later-one", askBeforeDraft: true, fingerprint: "flag" });
    const questions = preDraftQuestions(
      { schema: schema([]), onboardingIssues: [snapshot, flagged] },
      ["org_unit_headcount", "responses"],
    );
    expect(questions[0]!.options.map((option) => option.label)).toEqual([
      "Latest period",
      "Average over the period",
      "Add up (it's a flow)",
    ]);
    expect(questions[0]!.recommended).toBe("Latest period");
    const pick = (index: number, label?: string) => ({
      id: questions[index]!.id,
      selected: label ? [label] : [],
    });
    expect(preDraftIssueAnswers(questions, [pick(0, "Average over the period"), pick(1)])).toEqual([
      {
        issueId: "snapshot:org_unit_headcount.headcount",
        fingerprint: "snap",
        answer: "reject",
        alternative: "custom",
        text: "Average over the period",
      },
      { issueId: "later-one", fingerprint: "flag", answer: "later" },
    ]);
    expect(preDraftIssueAnswers(questions, [pick(0, "Latest period")])[0]).toMatchObject({
      answer: "approve",
    });
    // Saved answers reach the draft as the server's request, not repeated as labels.
    const request = preDraftRequest(questions, [pick(0, "Latest period")], "SAVED REQUEST")!;
    expect(request).toContain("SAVED REQUEST");
    expect(request).not.toContain("Finding snapshot:org_unit_headcount.headcount");
  });
});
