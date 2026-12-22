// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Answer, Row } from "../protocol";
import { AnswerCard, AnswerSourceProvider, type AnswerSource } from "./answer-card";
import { AnswerMenuItem } from "./answer-menu";
import { TurnSteps } from "./turn-steps";

/** Answers each query from a script; a string rejects with that message. */
function source(results: (readonly Row[] | string)[], extra: Partial<AnswerSource> = {}) {
  const runQuery = vi.fn(async () => {
    const next = results.shift();
    if (typeof next === "string") throw new Error(next);
    return next ?? [];
  });
  return { runQuery, ...extra } satisfies AnswerSource;
}
const renderCard = (answer: Answer, answers: AnswerSource) =>
  render(
    <AnswerSourceProvider source={answers}>
      <AnswerCard answer={answer} />
    </AnswerSourceProvider>,
  );

const kpi: Answer = {
  answerId: "toolu_1",
  title: "Total revenue",
  dataset: "orders",
  query: { measures: ["revenue"] },
  chart: { type: "kpi", y: ["revenue"], format: { kind: "currency", currency: "USD" } },
};
const trend: Answer = {
  answerId: "toolu_2",
  title: "Revenue by month",
  dataset: "orders",
  query: { measures: ["revenue"], by: "month" },
  chart: { type: "bar", x: "month", y: ["revenue"] },
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("answer cards", () => {
  it("notes when a compare covered only the first rows of a capped result", async () => {
    const compared: Answer = {
      answerId: "toolu_cmp",
      title: "Revenue, this month vs last",
      dataset: "orders",
      query: {
        measures: ["revenue"],
        by: "month",
        transforms: [
          {
            op: "compare",
            periodField: "period",
            current: "2026-02-01",
            previous: "2026-01-01",
            measures: ["revenue"],
            groupBy: [],
          },
        ],
      },
      chart: { type: "table" },
    };
    const runQuery = vi.fn(async () => ({
      rows: [
        { period: "2026-01-01", revenue: 10 },
        { period: "2026-02-01", revenue: 12 },
      ],
      page: { limit: 10_000, offset: 0, hasMore: true },
    }));
    renderCard(compared, { runQuery });
    expect(
      await screen.findByText(
        "Calculated from the first 2 rows only: more rows matched, so the comparisons and rankings may be incomplete.",
      ),
    ).toBeTruthy();
    // The first-page note would say the same thing less precisely: only one shows.
    expect(screen.queryByText(/more matched\. Totals and shares/)).toBeNull();
  });

  it("runs its own query and shows the number the data returned", async () => {
    const answers = source([[{ revenue: 1234.5 }]], { queryNote: "Run as you." });
    renderCard(kpi, answers);
    expect(await screen.findByText("$1,234.50")).toBeTruthy();
    expect(answers.runQuery).toHaveBeenCalledWith(
      "orders",
      { measures: ["revenue"] },
      expect.any(AbortSignal),
    );
    // How it's calculated, in plain words, with the host's note.
    expect(screen.getByText("Measures: revenue")).toBeTruthy();
    expect(screen.getByText("Run as you.")).toBeTruthy();
  });

  it("switches between the chart and a table of the same rows", async () => {
    renderCard(
      trend,
      source([
        [
          { month: "2026-01-01", revenue: 10 },
          { month: "2026-02-01", revenue: 20 },
        ],
      ]),
    );
    expect(await screen.findByRole("img", { name: "Revenue by month" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    const shown = screen.getByRole("group", { name: "Show as" });
    expect(screen.getByRole("menuitemradio", { name: "Bar" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(shown.closest('[role="menu"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Table" }));
    // Choosing closes the menu.
    expect(screen.queryByRole("menu", { name: "More actions" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "revenue" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "20" })).toBeTruthy();
    expect(screen.queryByRole("img", { name: "Revenue by month" })).toBeNull();
  });

  it("reapplies stored transforms without sending them to the data source", async () => {
    const answers = source([[{ events: 90, users: 30 }]]);
    renderCard(
      {
        answerId: "toolu_ratio",
        title: "Events per user",
        dataset: "events",
        query: {
          measures: ["events", "users"],
          transforms: [
            {
              op: "derive",
              name: "events_per_user",
              operator: "divide",
              left: "events",
              right: "users",
            },
          ],
        },
        chart: { type: "kpi", y: ["events_per_user"] },
      },
      answers,
    );
    expect(await screen.findByText("3")).toBeTruthy();
    expect(answers.runQuery).toHaveBeenCalledWith(
      "events",
      { measures: ["events", "users"], limit: 10_000 },
      expect.any(AbortSignal),
    );
  });

  it("fetches a transform's capped input in the same order on every run", async () => {
    const runQuery = vi.fn(async () => ({
      rows: [
        { carrier: "DHL", events: 90, users: 30 },
        { carrier: "UPS", events: 40, users: 20 },
      ],
      page: { limit: 10_000, offset: 0, hasMore: true },
    }));
    renderCard(
      {
        answerId: "toolu_ratio",
        title: "Events per user by carrier",
        dataset: "events",
        query: {
          dimensions: ["carrier"],
          measures: ["events", "users"],
          transforms: [
            {
              op: "derive",
              name: "events_per_user",
              operator: "divide",
              left: "events",
              right: "users",
            },
          ],
        },
        chart: { type: "table" },
      },
      { runQuery },
    );
    await screen.findByRole("cell", { name: "DHL" });
    // The same first rows on every run: ordered by the grouping column.
    expect(runQuery).toHaveBeenCalledWith(
      "events",
      {
        dimensions: ["carrier"],
        measures: ["events", "users"],
        orderBy: [{ field: "carrier", direction: "asc" }],
        limit: 10_000,
      },
      expect.any(AbortSignal),
    );
  });

  it("explains a refusal and can try again", async () => {
    const answers = source(["Your role cannot read orders.", [{ revenue: 7 }]]);
    renderCard(kpi, answers);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Your role cannot read orders.",
    );
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await screen.findByText("$7.00")).toBeTruthy();
    expect(answers.runQuery).toHaveBeenCalledTimes(2);
  });

  it("shows a failure in the chart's place, titled with the limit it hit", async () => {
    const limit = Object.assign(new Error("The result is too large: over 20,000 rows."), {
      code: "HQ_EXEC_QUERY_RESULT_LIMIT",
      retryable: false,
    });
    const runQuery = vi.fn(async () => {
      throw limit;
    });
    renderCard(trend, { runQuery });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("This result is too large");
    expect(alert.textContent).toContain("over 20,000 rows");
    // In the body, at the chart's height: not a one-line note under the footer.
    expect(alert.closest('[data-slot="answer-body"]')).toBeTruthy();
    expect(alert.getAttribute("style")).toContain("height: 220px");
    // Not load-dependent, so it isn't run again on its own.
    expect(runQuery).toHaveBeenCalledTimes(1);
  });

  it("runs a time-limited query once more on its own, since a busy ClickHouse can pass it next time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const slow = Object.assign(new Error("The query took longer than the 25-second limit."), {
        code: "HQ_EXEC_QUERY_TIME_LIMIT",
        retryable: true,
      });
      const results: (Error | Row[])[] = [slow, [{ revenue: 9 }]];
      const runQuery = vi.fn(async () => {
        const next = results.shift();
        if (next instanceof Error) throw next;
        return next ?? [];
      });
      renderCard(kpi, { runQuery });
      await vi.advanceTimersByTimeAsync(2_500);
      expect(await screen.findByText("$9.00")).toBeTruthy();
      expect(runQuery).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("shows live activity without a bordered steps card", () => {
  const { container } = render(<TurnSteps steps={[]} activity="Thinking" />);
  const activity = container.querySelector('[data-slot="turn-steps"]');
  expect(activity?.textContent).toContain("Thinking");
  expect(activity?.className).not.toContain("border");
  expect(activity?.className).not.toContain("bg-card");
});

it("adds the host's note for the answer's dataset to the details and the query step", async () => {
  const note = "Latest version of each row: orders keeps every version of each record.";
  const answers = source([[{ revenue: 1 }]], {
    datasetNotes: { orders: note, refunds: "Not this one." },
  });
  render(
    <AnswerSourceProvider source={answers}>
      <TurnSteps
        steps={[{ label: "Queried orders", ok: true, answerId: kpi.answerId }]}
        answers={[kpi]}
      />
      <AnswerCard answer={kpi} />
    </AnswerSourceProvider>,
  );
  expect(await screen.findByText("$1.00")).toBeTruthy();
  expect(screen.getAllByText(note)).toHaveLength(2);
  expect(screen.queryByText("Not this one.")).toBeNull();
  cleanup();
  renderCard(kpi, source([[{ revenue: 1 }]]));
  expect(await screen.findByText("$1.00")).toBeTruthy();
  expect(document.querySelector('[data-slot="dataset-note"]')).toBeNull();
});

it("keeps the request id as card metadata without showing it in the UI", async () => {
  const id = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
  const answers: AnswerSource = {
    runQuery: vi.fn(async () => ({ rows: [{ revenue: 5 }], requestId: id })),
  };
  // The turn's request is the assistant's; the card names its own fetch.
  renderCard({ ...kpi, requestId: "turn-request" }, answers);
  expect(await screen.findByText("$5.00")).toBeTruthy();
  expect(document.querySelector('[data-slot="answer-card"]')?.getAttribute("data-request-id")).toBe(
    id,
  );
  expect(screen.queryByText(id)).toBeNull();
  cleanup();
  // A source returning rows alone shows none.
  renderCard(kpi, source([[{ revenue: 1 }]]));
  expect(await screen.findByText("$1.00")).toBeTruthy();
  expect(document.querySelector('[data-slot="request-id"]')).toBeNull();
  expect(document.querySelector("[data-request-id]")).toBeNull();
});

it("does not expose the request id for a refused query", async () => {
  const refusal = Object.assign(new Error("Your role cannot read orders."), {
    requestId: "9b1ec6b0-45b1-431b-b32d-7439c22e82f8",
  });
  renderCard(kpi, {
    runQuery: vi.fn(async () => {
      throw refusal;
    }),
  });
  expect((await screen.findByRole("alert")).textContent).toContain("Your role cannot read orders.");
  expect(screen.queryByText(/9b1ec6b0-45b1-431b-b32d-7439c22e82f8/)).toBeNull();
});

it("hides how it's calculated when the source says so", async () => {
  renderCard(kpi, source([[{ revenue: 1 }]], { showQuery: false }));
  expect(await screen.findByText("$1.00")).toBeTruthy();
  expect(screen.queryByText("How it's calculated")).toBeNull();
});

it("shows a host's chart and pin actions in the header, and none by default", async () => {
  const { container } = renderCard(kpi, source([[{ revenue: 1 }]]));
  expect(await screen.findByText("$1.00")).toBeTruthy();
  expect(container.querySelector('[data-slot="answer-actions"]')).toBeNull();
  cleanup();
  render(
    <AnswerSourceProvider source={source([[{ revenue: 1 }]])}>
      <AnswerCard answer={kpi} actions={<span>Pin it</span>} />
    </AnswerSourceProvider>,
  );
  const card = screen.getByRole("region", { name: "Answer: Total revenue" });
  const actions = card.querySelector('[data-slot="answer-actions"]');
  expect(actions?.textContent).toBe("Pin it");
  expect(actions?.closest("header")).toBeTruthy();
});

const download = () => screen.getByRole("menuitem", { name: /^Download/ }) as HTMLButtonElement;

it("offers no download of the last result once a rerun of a new query failed", async () => {
  const answers = source([[{ revenue: 1 }], "The query timed out."]);
  const { rerender } = renderCard(kpi, answers);
  expect(await screen.findByText("$1.00")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  expect(download().disabled).toBe(false);
  rerender(
    <AnswerSourceProvider source={answers}>
      <AnswerCard answer={{ ...kpi, query: { measures: ["revenue"], filters: [] } }} />
    </AnswerSourceProvider>,
  );
  expect((await screen.findByRole("alert")).textContent).toContain("The query timed out.");
  // The old number stays drawn, dimmed, but isn't this query's to download.
  expect(screen.getByText("$1.00")).toBeTruthy();
  expect(download().disabled).toBe(true);
});

it("isn't busy for good when its server table fails to run", async () => {
  const table: Answer = { ...trend, chart: { type: "table" } };
  const answers = source([], {
    runTile: vi.fn(async () => {
      throw new Error("The table could not run.");
    }),
  });
  renderCard(table, answers);
  expect((await screen.findByRole("alert")).textContent).toContain("The table could not run.");
  // It reports the run over, so the card says it's done (a null "rows" can't tell).
  await waitFor(() =>
    expect(
      document.querySelector('[data-slot="answer-card"]')?.getAttribute("aria-busy"),
    ).toBeNull(),
  );
});

describe("the card's More actions menu", () => {
  const rows = [
    { month: "2026-01-01", revenue: 10 },
    { month: "2026-02-01", revenue: 20 },
  ];
  const renderWith = (actions?: React.ReactNode, extra: Partial<AnswerSource> = {}) =>
    render(
      <AnswerSourceProvider source={source([rows], extra)}>
        <AnswerCard answer={trend} actions={actions} />
      </AnswerSourceProvider>,
    );
  const hostItems = (onEdit: () => void, onPin: () => void) => (
    <>
      <AnswerMenuItem icon={<svg />} onSelect={onEdit}>
        Edit chart, fields or filters
      </AnswerMenuItem>
      <AnswerMenuItem icon={<svg />} hint="Production only" onSelect={onPin}>
        Add to dashboard
      </AnswerMenuItem>
    </>
  );

  it("puts the host's actions, Download and the chart types in one menu, in that order", async () => {
    const onEdit = vi.fn();
    renderWith(hostItems(onEdit, vi.fn()));
    expect(await screen.findByRole("img", { name: "Revenue by month" })).toBeTruthy();
    const header = screen
      .getByRole("region", { name: "Answer: Revenue by month" })
      .querySelector("header")!;
    // One button in the header, not a row of them.
    expect(
      within(header)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["More actions"]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More actions" }));
    const menu = await screen.findByRole("menu", { name: "More actions" });
    const items = [...menu.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent);
    expect(items.slice(0, 3)).toEqual([
      "Edit chart, fields or filters",
      "Add to dashboard Production only",
      "Download",
    ]);
    const shownAs = within(menu).getByRole("group", { name: "Show as" });
    expect(
      within(shownAs).getByRole("menuitemradio", { name: "Bar" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(shownAs).getByRole("menuitemradio", { name: "Table" }).getAttribute("aria-checked"),
    ).toBe("false");
    await user.click(within(menu).getByRole("menuitem", { name: "Edit chart, fields or filters" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu", { name: "More actions" })).toBeNull();
  });

  it("moves between items with the arrow keys and gives focus back on Escape", async () => {
    renderWith(hostItems(vi.fn(), vi.fn()));
    expect(await screen.findByRole("img", { name: "Revenue by month" })).toBeTruthy();
    const user = userEvent.setup();
    const trigger = screen.getByRole("button", { name: "More actions" });
    await user.click(trigger);
    const menu = await screen.findByRole("menu", { name: "More actions" });
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Edit chart, fields or filters"),
    );
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("Add to dashboard");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    // Up from the first wraps to the last: the last chart type.
    const choices = within(menu).getAllByRole("menuitemradio");
    expect(document.activeElement).toBe(choices[choices.length - 1]);
    await user.keyboard("{Home}");
    expect(document.activeElement?.textContent).toBe("Edit chart, fields or filters");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu", { name: "More actions" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("opens the download formats by its button, and returns focus there", async () => {
    renderWith();
    expect(await screen.findByRole("img", { name: "Revenue by month" })).toBeTruthy();
    const user = userEvent.setup();
    const trigger = screen.getByRole("button", { name: "More actions" });
    await user.click(trigger);
    // No host actions: Download first, then the chart types after a separator.
    const menu = await screen.findByRole("menu", { name: "More actions" });
    expect(within(menu).getAllByRole("separator")).toHaveLength(1);
    await user.click(within(menu).getByRole("menuitem", { name: "Download" }));
    expect(await screen.findByRole("menu", { name: "Download Revenue by month" })).toBeTruthy();
    expect(screen.queryByRole("menu", { name: "More actions" })).toBeNull();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("CSV"));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu", { name: "Download Revenue by month" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("leaves out what the card can't offer, and the button when nothing is left", async () => {
    renderWith(undefined, { allowExport: false });
    expect(await screen.findByRole("img", { name: "Revenue by month" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    const menu = await screen.findByRole("menu", { name: "More actions" });
    expect(within(menu).queryByRole("menuitem", { name: "Download" })).toBeNull();
    // Nothing before the chart types, so no separator.
    expect(within(menu).queryByRole("separator")).toBeNull();
    cleanup();
    // No rows: no chart types to pick and nothing to download.
    const answers = source([[]], { allowExport: false });
    renderCard(trend, answers);
    await waitFor(() => expect(answers.runQuery).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="answer-card"]')?.getAttribute("aria-busy"),
      ).toBeNull(),
    );
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });
});

it("gives a pressed thumb a background, not just its icon", async () => {
  const rate = vi.fn(async () => "Thanks, noted.");
  render(
    <AnswerSourceProvider source={source([[{ revenue: 1 }]], { readings: { rate } })}>
      <AnswerCard answer={kpi} />
    </AnswerSourceProvider>,
  );
  const up = await screen.findByRole("button", { name: "Looks right" });
  const down = screen.getByRole("button", { name: "Something's wrong" });
  for (const thumb of [up, down]) {
    expect(thumb.className).toContain("aria-pressed:bg-accent-soft");
    expect(thumb.className).toContain("aria-pressed:text-foreground");
  }
  fireEvent.click(up);
  expect(up.getAttribute("aria-pressed")).toBe("true");
  expect(down.getAttribute("aria-pressed")).toBe("false");
});

it("shows the team's reply on an answer the member sent them", async () => {
  const rate = vi.fn(async () => undefined);
  const replyOf = vi.fn((answerId: string) =>
    answerId === kpi.answerId ? "Reviewed by your team: the answer is right" : undefined,
  );
  render(
    <AnswerSourceProvider source={source([[{ revenue: 1 }]], { readings: { rate, replyOf } })}>
      <AnswerCard answer={kpi} />
    </AnswerSourceProvider>,
  );
  expect(await screen.findByText("Reviewed by your team: the answer is right")).toBeTruthy();
});
