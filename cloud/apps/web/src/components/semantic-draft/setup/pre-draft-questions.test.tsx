// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { JoinCandidate } from "@hypequery/onboard-engine/join-candidates";
import type { OnboardingIssue } from "@/lib/semantic-draft/issues/issues";
import { preDraftQuestions } from "@/lib/semantic-draft/setup/pre-draft";
import { PreDraftQuestions } from "./pre-draft-questions";

afterEach(cleanup);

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
  proof: { sql: "SELECT 1", result: {}, at: "" },
  ...patch,
});
const candidates = [
  candidate({}),
  candidate({
    id: "b".repeat(64),
    child: { table: "responses", column: "booking_ref" },
    parent: { table: "bookings", column: "booking_ref" },
    outcome: "rejected",
    parentUniqueness: 0.993,
    repeatedParentKeys: 1_497,
  }),
  candidate({
    id: "c".repeat(64),
    child: { table: "responses", column: "agent_id" },
    parent: { table: "agents", column: "agent_id" },
    outcome: "skipped",
    reason: "Too many rows to read. No relationship was established.",
    containment: undefined,
    proof: undefined,
  }),
];
const schema = {
  database: "hq_feedback",
  truncated: false,
  tables: [],
  joinCandidates: { candidates, fingerprint: "fp", queries: 3, omitted: 0, at: "" },
} as DiscoveredSchema;
const tables = ["responses", "projects", "bookings", "agents"];
const issue = {
  id: "scale:responses:score",
  table: "responses",
  kind: "grain",
  evidence: "sample",
  finding: "responses.score mixes 0–10 and 1–5 scales.",
  proposedDefault: "Split scores by projects.score_type.",
  effect: "An average across scales means nothing.",
  fingerprint: "fp",
  measures: [],
  askBeforeDraft: true,
} as unknown as OnboardingIssue;

const SAFE = "responses.project_id → projects.project_id";
const REPEATS = "responses.booking_ref → bookings.booking_ref";
const UNMEASURED = "responses.agent_id → agents.agent_id";

describe("joins I'll add step", () => {
  it("lists each join with its evidence, safe ones kept, and keeps or removes one per row", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    render(
      <PreDraftQuestions
        questions={preDraftQuestions({ schema }, tables, "NPS responses by project")}
        onSubmit={submit}
      />,
    );
    expect(screen.getByText("Before I draft: the joins I'll add.")).toBeTruthy();
    expect(screen.getByText("Joins I'll add")).toBeTruthy();
    const safe = screen.getByRole("checkbox", { name: new RegExp(SAFE) });
    const repeats = screen.getByRole("checkbox", { name: new RegExp(REPEATS) });
    const unmeasured = screen.getByRole("checkbox", { name: new RegExp(UNMEASURED) });
    expect(safe.getAttribute("aria-checked")).toBe("true");
    expect(repeats.getAttribute("aria-checked")).toBe("false");
    expect(unmeasured.getAttribute("aria-checked")).toBe("false");
    expect(within(safe).getByText("every key matched, unique key")).toBeTruthy();
    expect(within(safe).getByText("Connects tables you mentioned")).toBeTruthy();
    expect(within(repeats).getByText("Suggested: Hold")).toBeTruthy();
    expect(within(repeats).getByText("1,497 keys repeat (99.3% unique)")).toBeTruthy();
    expect(within(unmeasured).getByText("Couldn't check")).toBeTruthy();
    expect(
      within(unmeasured).getByText("too much data to check within the read limit"),
    ).toBeTruthy();

    // Keep the repeated key, remove the safe one.
    await user.click(repeats);
    await user.click(safe);
    expect(safe.getAttribute("aria-checked")).toBe("false");
    await user.click(screen.getByRole("button", { name: "Draft with these answers" }));
    expect(submit.mock.calls[0]![0]).toEqual([
      { id: "joins", selected: [REPEATS], skipped: false },
    ]);
  });

  it("leaves every join out with Don't join any, which still counts as an answer", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    render(
      <PreDraftQuestions questions={preDraftQuestions({ schema }, tables)} onSubmit={submit} />,
    );
    const none = screen.getByRole("button", { name: "Don't join any" });
    expect(none.getAttribute("aria-pressed")).toBe("false");
    await user.click(none);
    expect(none.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen.getByRole("checkbox", { name: new RegExp(SAFE) }).getAttribute("aria-checked"),
    ).toBe("false");
    const draft = screen.getByRole("button", { name: "Draft with these answers" });
    expect(draft.hasAttribute("disabled")).toBe(false);
    await user.click(draft);
    expect(submit.mock.calls[0]![0]).toEqual([{ id: "joins", selected: [], skipped: false }]);
  });

  it("accepts the suggested joins and the other suggestions in one click", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const questions = preDraftQuestions({ schema, onboardingIssues: [issue] }, tables);
    render(<PreDraftQuestions questions={questions} onSubmit={submit} />);
    expect(
      screen.getByText(
        "Before I draft: the joins I'll add, and one thing the data can't settle that changes your numbers.",
      ),
    ).toBeTruthy();
    // Even after changing a row, Accept all takes the suggestions.
    await user.click(screen.getByRole("checkbox", { name: new RegExp(REPEATS) }));
    await user.click(screen.getAllByRole("button", { name: "Accept all suggested" })[0]!);
    expect(submit.mock.calls[0]![0]).toEqual([
      { id: "joins", selected: [SAFE] },
      { id: "issue-0", selected: ["Use the suggested default"] },
    ]);
  });
});
