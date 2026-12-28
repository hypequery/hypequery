// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { TELL_ASSISTANT_EVENT } from "@/lib/semantic-draft/client/chat-events";
import type { MeasureConfidence } from "@/lib/semantic-draft/checks/measure-confidence";
import { SetupEnd } from "../setup/setup-ready";
import { reviewQuestions } from "./measure-review-queue";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const measure = (name: string, label: string, filters: unknown[] = []) => ({
  name,
  label,
  aggregation: "countDistinct",
  field: "tenant_id",
  filters,
});
const draft = {
  datasets: [
    {
      name: "customers",
      source: "customers",
      measures: [measure("all", "All customers"), measure("churned", "Churned customers")],
    },
  ],
};
const scores: MeasureConfidence[] = [
  { dataset: "customers", measure: "all", level: "high", reasons: [] },
  {
    dataset: "customers",
    measure: "churned",
    level: "review-suggested",
    reasons: ['Its name says "churned", but nothing in its definition picks out churned rows.'],
  },
  {
    dataset: "customers",
    measure: "trials",
    level: "needs-review",
    reasons: ["A second, independent calculation gives a different total."],
    confirmable: false,
  },
  { dataset: "customers", measure: "seen", level: "needs-review", reasons: [], reviewed: true },
];

function serve() {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/semantic-draft/measure-confidence")
      return Response.json({ revision: 4, measures: scores });
    if (url === "/api/semantic-draft") return Response.json({ revision: 4 });
    if (url === "/api/semantic-draft/measure-confirmations" && init?.method === "POST")
      return Response.json({ confirmed: true, checks: [] });
    return Response.json({ error: "Unexpected" }, { status: 500 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("measure review queue", () => {
  it("steps through unreviewed measures below High, the least certain first", async () => {
    const user = userEvent.setup();
    const fetch = serve();
    const reload = vi.fn();
    const sent = vi.fn();
    window.addEventListener(TELL_ASSISTANT_EVENT, (event) => sent((event as CustomEvent).detail));
    const model = {
      state: { deploymentDraftId: "draft-1", revision: 4, draft, schema: { tables: [] } },
      reload,
      busy: false,
    } as unknown as DraftWorkingCopy;
    render(<SetupEnd model={model} staging={{ kind: "ready" }} reviewable />);

    // Once nothing is unverified, the review is its own step, already open.
    expect(await screen.findByText(/2 measures to double-check/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review them" })).toBeNull();
    // Review & publish is the pinned banner's, not repeated in the card.
    expect(screen.queryByRole("link", { name: "Review & publish" })).toBeNull();
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["trials", "Churned customers", "Review"]);

    // A failed check can't be confirmed away: only change it or ask.
    const trials = within(screen.getByRole("group", { name: "trials" }));
    expect(trials.queryByRole("radio", { name: /^Looks right/ })).toBeNull();
    await user.click(trials.getByRole("radio", { name: /^Change it/ }));
    await user.click(screen.getByRole("button", { name: "Next" }));

    const churned = within(await screen.findByRole("group", { name: "Churned customers" }));
    expect(churned.getByText(/nothing in its definition picks out churned rows/)).toBeTruthy();
    expect(churned.getByText("tenant_id")).toBeTruthy();
    await user.click(churned.getByRole("radio", { name: /^Looks right/ }));
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(await screen.findByRole("button", { name: "Apply choices" }));

    await waitFor(() => expect(reload).toHaveBeenCalled());
    const confirm = fetch.mock.calls.find(([, init]) => init?.method === "POST")!;
    expect(JSON.parse(String(confirm[1]!.body))).toEqual({
      expectedWorkingRevision: 4,
      dataset: "customers",
      measure: "churned",
      confirmed: true,
      asVerified: true,
    });
    expect(sent).toHaveBeenCalledWith(
      expect.objectContaining({ displayText: "trials: Change it" }),
    );
  });
});

describe("confirming the review in one go", () => {
  it("confirms every measure that only needs a look, leaving the rest to change", async () => {
    const user = userEvent.setup();
    const fetch = serve();
    const reload = vi.fn();
    const model = {
      state: { deploymentDraftId: "draft-1", revision: 4, draft, schema: { tables: [] } },
      reload,
      busy: false,
    } as unknown as DraftWorkingCopy;
    render(<SetupEnd model={model} staging={{ kind: "ready" }} reviewable />);
    // "trials" failed a check, so the lot is 1 of the 2.
    await user.click(await screen.findByRole("button", { name: "Looks right for 1" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    const confirmed = fetch.mock.calls
      .filter(([, init]) => init?.method === "POST")
      .map(([, init]) => JSON.parse(String(init!.body)).measure);
    expect(confirmed).toEqual(["churned"]);
  });
});

describe("one card where setup ends", () => {
  it("reviews only the unverified card's measures, in that card", async () => {
    const user = userEvent.setup();
    serve();
    const model = {
      state: { deploymentDraftId: "draft-1", revision: 4, draft, schema: { tables: [] } },
      reload: vi.fn(),
      busy: false,
    } as unknown as DraftWorkingCopy;
    render(
      <SetupEnd
        model={model}
        staging={{
          kind: "unverified",
          count: 2,
          reason: "These couldn't be checked automatically. Reasons are listed with each.",
          confirmable: true,
          measures: [{ dataset: "customers", measure: "churned", reasons: [] }],
        }}
        reviewable
      />,
    );
    const card = screen.getByRole("region", { name: "Unverified measures" });
    await user.click(await within(card).findByRole("button", { name: "Review them" }));
    // Only the measure this card lists; the other low-confidence ones come after.
    expect(within(card).getByRole("group", { name: "Churned customers" })).toBeTruthy();
    expect(within(card).queryByText("trials")).toBeNull();
    expect(screen.queryByRole("region", { name: "Measures that need a look" })).toBeNull();
  });
  it("waits while something else is still being asked", async () => {
    const fetch = serve();
    const model = {
      state: { deploymentDraftId: "draft-1", revision: 4, draft, schema: { tables: [] } },
      busy: false,
    } as unknown as DraftWorkingCopy;
    render(<SetupEnd model={model} staging={{ kind: "ready" }} reviewable={false} />);
    expect(screen.queryByRole("button", { name: "Review them" })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("review questions", () => {
  it("names the dataset when two measures share a name", () => {
    const twice = {
      datasets: [
        { name: "events", source: "events", measures: [measure("users", "Active users")] },
        { name: "daily", source: "daily", measures: [measure("users", "Active users")] },
      ],
    };
    const headers = reviewQuestions(
      [
        { dataset: "events", measure: "users", level: "review-suggested", reasons: [] },
        { dataset: "daily", measure: "users", level: "review-suggested", reasons: [] },
      ],
      twice as never,
    ).map((question) => question.header);
    expect(headers).toEqual(["Active users · events", "Active users · daily"]);
  });
});
