// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { diffContracts } from "@/lib/semantic-draft/review/diff";
import { diffBusinessProfiles } from "@/lib/semantic-draft/review/document-diff";
import type { DraftReview } from "@/lib/deployments/draft-review";
import { DraftReviewComparison } from "./draft-review-comparison";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const contract = (measures: string[]) =>
  ({
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "orders",
        measures: measures.map((name) => ({ name, aggregation: "sum", field: "amount" })),
        dimensions: [],
        filters: [],
        relationships: [],
      },
    ],
  }) as unknown as ProtocolDeploymentContract;
const documents = diffBusinessProfiles(
  {
    kpis: [{ name: "Churn", definition: "Subscribers lost." }],
    glossary: [{ term: "Box", meaning: "A shipment." }],
  },
  {
    summary: "Coffee by post.",
    glossary: [
      { term: "Box", meaning: "One monthly shipment." },
      { term: "Roaster", meaning: "A supplier." },
    ],
  },
);
const review = (after = contract([])) =>
  ({
    draftId: "draft-1",
    name: "Glossary update",
    source: "chat",
    before: contract([]),
    after,
    diff: diffContracts(contract([]), after),
    documents,
  }) as DraftReview;
const sidebar = () => within(screen.getByRole("complementary", { name: "Changes by dataset" }));
const detail = () => within(screen.getByRole("region", { name: "Selected change" }));
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

it("lists the documents in the sidebar and opens one at a time", async () => {
  const user = userEvent.setup();
  render(<DraftReviewComparison review={review()} />);
  expect(sidebar().getByRole("button", { name: /Business context.*1 change/ })).toBeTruthy();
  expect(sidebar().getByRole("button", { name: /KPIs.*1 change/ })).toBeTruthy();
  expect(sidebar().getByRole("button", { name: /Glossary.*2 changes/ })).toBeTruthy();
  // No dataset changes: the first document opens.
  expect(detail().getByRole("heading", { name: "Business context" })).toBeTruthy();
  expect(detail().getByText("Coffee by post.")).toBeTruthy();
  await user.click(sidebar().getByRole("button", { name: /Glossary/ }));
  expect(window.location.search).toBe("?doc=glossary");
  expect(detail().queryByText("Coffee by post.")).toBeNull();
  expect(detail().getByText("A shipment.")).toBeTruthy();
  expect(detail().getByText("One monthly shipment.")).toBeTruthy();
  expect(detail().getByText("Roaster")).toBeTruthy();
  expect(detail().queryByRole("link")).toBeNull();
});

it("counts documents in the summary and filters them with the datasets", async () => {
  const user = userEvent.setup();
  render(<DraftReviewComparison review={review(contract(["revenue"]))} />);
  // One added measure, plus the summary and the Roaster term.
  expect(screen.getByRole("button", { name: "Filter added changes" }).textContent).toContain("+3");
  expect(detail().getByRole("heading", { name: "orders.revenue" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Filter removed changes" }));
  expect(sidebar().getByRole("button", { name: /KPIs/ })).toBeTruthy();
  expect(sidebar().queryByRole("button", { name: /Glossary/ })).toBeNull();
  expect(sidebar().queryByText("revenue")).toBeNull();
  expect(detail().getByText("Churn")).toBeTruthy();
});

it("opens a linked document directly", () => {
  window.history.replaceState(null, "", "/?doc=kpis");
  render(<DraftReviewComparison review={review(contract(["revenue"]))} />);
  expect(detail().getByRole("heading", { name: "KPIs" })).toBeTruthy();
  expect(detail().getByText("Churn")).toBeTruthy();
});

it("lists no documents when they are unchanged", () => {
  render(
    <DraftReviewComparison
      review={{ ...review(), documents: diffBusinessProfiles({}, {}) } as DraftReview}
    />,
  );
  expect(screen.queryByText("Documents")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("No semantic changes from Production.");
});

it("shows a reordered glossary as a change", () => {
  const terms = [
    { term: "Box", meaning: "A shipment." },
    { term: "Roaster", meaning: "A supplier." },
  ];
  window.history.replaceState(null, "", "/?doc=glossary");
  render(
    <DraftReviewComparison
      review={
        {
          ...review(),
          documents: diffBusinessProfiles({ glossary: terms }, { glossary: [...terms].reverse() }),
        } as DraftReview
      }
    />,
  );
  expect(sidebar().getByRole("button", { name: /Glossary.*1 change/ })).toBeTruthy();
  expect(detail().getByText("Term order")).toBeTruthy();
  expect(detail().getByText("reordered", { exact: false })).toBeTruthy();
  expect(detail().getByText(/Roaster\s+Box/)).toBeTruthy();
});
