// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { DraftReview } from "@/lib/deployments/draft-review";
import { PublishDialog } from "./publish-dialogs";
import { UnscopedDatasetsWarning } from "./unscoped-datasets-warning";

afterEach(cleanup);

const subscriptions = { dataset: "subscriptions", column: "tenant_id", via: null };
const topics = { dataset: "topics", column: "project_id", via: "projects" };
const review = (over: Partial<DraftReview>) =>
  ({
    draftId: "a b",
    source: "chat",
    archived: false,
    canPublish: true,
    unscopedDatasets: [subscriptions],
    ...over,
  }) as DraftReview;

it("names the dataset and its column, and links to both ways to settle it", () => {
  render(<UnscopedDatasetsWarning review={review({})} />);
  const note = screen.getByRole("note");
  expect(note.textContent).toContain("subscriptions has a tenant_id column");
  expect(note.textContent).toContain("Any API key can read every customer's rows.");
  expect(
    screen.getByRole("link", { name: "Limit subscriptions per customer" }).getAttribute("href"),
  ).toBe("/datasets?draft=a+b&dataset=subscriptions&tab=measures");
  expect(screen.getByRole("link", { name: "Customer access" }).getAttribute("href")).toBe(
    "/settings/customers/setup",
  );
});

it("says what a dataset without its own customer column belongs to", () => {
  render(
    <UnscopedDatasetsWarning review={review({ unscopedDatasets: [subscriptions, topics] })} />,
  );
  const text = screen.getByRole("note").textContent;
  expect(text).toContain("2 datasets aren't scoped to each customer");
  expect(text).toContain("topics belongs to projects by project_id");
});

it("sends a code project to its code, not the Data Model", () => {
  render(<UnscopedDatasetsWarning review={review({ source: "code" })} />);
  expect(screen.getByRole("note").textContent).toContain("set tenantKey in your code");
  expect(screen.queryByRole("link", { name: "Limit subscriptions per customer" })).toBeNull();
});

it("shows nothing when every dataset is settled", () => {
  render(<UnscopedDatasetsWarning review={review({ unscopedDatasets: [] })} />);
  expect(screen.queryByRole("note")).toBeNull();
});

it("says it again in the confirmation, and still lets it publish", () => {
  render(
    <PublishDialog
      open
      review={review({})}
      breakage={null}
      pending={false}
      onConfirm={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  expect(screen.getByRole("dialog").textContent).toContain(
    "Any API key will be able to read every customer's rows in subscriptions.",
  );
  expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});
