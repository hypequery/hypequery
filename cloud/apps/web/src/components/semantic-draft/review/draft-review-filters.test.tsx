// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { diffContracts } from "@/lib/semantic-draft/review/diff";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DraftReview } from "@/lib/deployments/draft-review";
import { DraftReviewComparison } from "./draft-review-comparison";
const measure = (name: string, label = name) => ({
  name,
  label,
  aggregation: "sum",
  field: "amount",
});
const contract = (measures: unknown[]) =>
  ({
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "orders",
        measures,
        dimensions: [],
        filters: [],
        relationships: [],
      },
    ],
  }) as unknown as ProtocolDeploymentContract;
const before = contract([measure("modified_measure", "Old label"), measure("removed_measure")]);
const after = contract([measure("modified_measure", "New label"), measure("added_measure")]);
const review = {
  name: "Sales fix",
  before,
  after,
  diff: diffContracts(before, after),
} as DraftReview;
afterEach(cleanup);
it("filters badges and keeps the selected detail within the visible changes", async () => {
  const user = userEvent.setup();
  render(<DraftReviewComparison review={review} />);
  for (const kind of ["removed", "added", "modified"]) {
    const badge = screen.getByRole("button", { name: `Filter ${kind} changes` });
    await user.click(badge);
    expect(badge.getAttribute("aria-pressed")).toBe("true");
    const list = within(screen.getByRole("complementary", { name: "Changes by dataset" }));
    expect(list.getByText(`${kind}_measure`)).toBeTruthy();
    for (const other of ["removed", "added", "modified"].filter((value) => value !== kind))
      expect(list.queryByText(`${other}_measure`)).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Selected change" })).getByRole("heading", {
        name: `orders.${kind}_measure`,
      }),
    ).toBeTruthy();
  }
  await user.click(screen.getByRole("button", { name: "Show all changes" }));
  expect(
    within(screen.getByRole("complementary", { name: "Changes by dataset" })).getAllByRole(
      "button",
    ),
  ).toHaveLength(3);
});
it("filters breaking changes and toggles the active badge back to all", async () => {
  const user = userEvent.setup();
  render(<DraftReviewComparison review={review} />);
  const badge = screen.getByRole("button", { name: "Filter breaking changes" });
  await user.click(badge);
  const list = within(screen.getByRole("complementary", { name: "Changes by dataset" }));
  expect(list.getByText("removed_measure")).toBeTruthy();
  expect(list.queryByText("added_measure")).toBeNull();
  await user.click(badge);
  expect(badge.getAttribute("aria-pressed")).toBe("false");
  expect(list.getAllByRole("button")).toHaveLength(3);
});
it("shows an empty category without stale selected detail", async () => {
  const user = userEvent.setup();
  const diff = {
    ...review.diff,
    changes: review.diff.changes.filter((change) => change.change !== "removed"),
    summary: { ...review.diff.summary, removed: 0 },
  };
  render(<DraftReviewComparison review={{ ...review, diff }} />);
  await user.click(screen.getByRole("button", { name: "Filter removed changes" }));
  expect(screen.getByRole("status").textContent).toBe("No removed changes.");
  expect(screen.queryByRole("region", { name: "Selected change" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Show all changes" }));
  expect(screen.getByRole("region", { name: "Selected change" })).toBeTruthy();
});
