// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NotIncluded, notIncluded, notIncludedSummary, setupCoverage } from "./not-included";
import type { DraftState } from "@/lib/semantic-draft/draft-state";

afterEach(cleanup);
const column = (name: string, type = "String", supported = true) => ({ name, type, supported });
const state = {
  setupAnswers: {
    tables: ["subscriptions", "events", "daily_active_users", "daily_active_users_mv", "notes"],
  },
  draft: { datasets: [{ name: "events", source: "events" }] },
  schema: {
    tables: [
      {
        name: "events",
        columns: [
          column("event_name"),
          column("device", "Array(String)", false),
          // A named tuple is read through its elements, so it isn't listed.
          column("pickup", "Tuple(city String)", false),
        ],
      },
      {
        name: "subscriptions",
        engine: "CollapsingMergeTree",
        engineMetadata: { family: "CollapsingMergeTree" },
        columns: [column("mrr", "Float64")],
      },
      {
        name: "daily_active_users",
        engine: "SharedAggregatingMergeTree",
        columns: [column("users", "AggregateFunction(uniq, UUID)", false)],
      },
      {
        name: "daily_active_users_mv",
        engine: "MaterializedView",
        engineMetadata: { family: "MaterializedView", target: "daily_active_users" },
        columns: [],
      },
      { name: "notes", columns: [column("body")] },
      { name: "unpicked", columns: [column("x", "Map(String, String)", false)] },
    ],
  },
  onboardingIssues: [
    { id: "statuses:subscriptions:status", table: "subscriptions", kind: "statuses" },
  ],
} as unknown as DraftState;

describe("not included yet", () => {
  it("gives every chosen table that isn't fully modelled one line with its reason", () => {
    expect(notIncluded(state)).toEqual([
      "subscriptions: keeps several versions of each record, and I can't pick the latest one yet, so its totals would count old versions.",
      // Its uniq states are read with a merge measure: nothing keeps it out.
      "daily_active_users: nothing stops it being added; ask the assistant to add it.",
      "daily_active_users_mv: only fills daily_active_users, so its data is modelled through that table.",
      "notes: nothing stops it being added; ask the assistant to add it.",
      // In the model, missing one column: last, and it says it's in.
      "events (in the model): column device uses a format the model can't read yet.",
    ]);
  });
  it("leads with how many chosen tables became datasets", () => {
    expect(setupCoverage(state)).toEqual({ chosen: 5, used: 1 });
    render(<NotIncluded state={state} />);
    expect(screen.getByText("1 of 5 tables you chose is in the model so far")).toBeTruthy();
  });
  it("says every table was used, then what is partly missing, with each line's reason", () => {
    const allUsed = {
      ...state,
      setupAnswers: { tables: ["events", "notes"] },
      draft: {
        datasets: [
          { name: "events", source: "events" },
          { name: "notes", source: "notes" },
        ],
      },
      onboardingIssues: [],
    } as unknown as DraftState;
    expect(notIncludedSummary(allUsed)).toBe(
      "All 2 tables became datasets. 1 has columns the model can't read yet",
    );
    const { container } = render(<NotIncluded state={allUsed} />);
    // Opening it shows each reason, not an empty line.
    const details = container.querySelector("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(
      screen.getByText(
        "events (in the model): column device uses a format the model can't read yet.",
      ),
    ).toBeTruthy();
  });
  it("says how many aren't fully included when the reasons aren't only columns", () => {
    const blocked = {
      ...state,
      setupAnswers: { tables: ["subscriptions"] },
      draft: { datasets: [{ name: "subscriptions", source: "subscriptions" }] },
    } as unknown as DraftState;
    expect(notIncludedSummary(blocked)).toBe(
      "Your table became a dataset. It isn't fully included yet",
    );
  });
});
