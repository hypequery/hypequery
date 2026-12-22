// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Answer } from "../protocol";
import { AnswerCard, AnswerSourceProvider, type AnswerSource } from "./answer-card";
import { correctionLine, type AnswerReadings } from "./answer-reading";

const answer: Answer = {
  answerId: "toolu_1",
  title: "Revenue by region",
  dataset: "orders",
  query: { measures: ["gross_revenue"], dimensions: ["country_region"] },
  chart: { type: "bar", x: "country_region", y: ["gross_revenue"] },
};

function setup(readings?: AnswerReadings, extra: Partial<AnswerSource> = {}) {
  const runQuery = vi.fn(async () => [{ country_region: "EU", gross_revenue: 10 }]);
  const source: AnswerSource = { runQuery, ...(readings ? { readings } : {}), ...extra };
  return { source, runQuery };
}

const renderCard = (source: AnswerSource) =>
  render(
    <AnswerSourceProvider source={source}>
      <AnswerCard answer={answer} />
    </AnswerSourceProvider>,
  );

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("explaining an answer from its card", () => {
  it("offers thumbs, Explain and Report a problem, and no inline description", async () => {
    const report = vi.fn();
    const rate = vi.fn(async () => "Thanks, noted.");
    const openTrace = vi.fn();
    renderCard(setup({ report, rate, openTrace }).source);
    const looksRight = await screen.findByRole("button", { name: "Looks right" });
    fireEvent.click(looksRight);
    expect(rate).toHaveBeenCalledWith("toolu_1", "up");
    expect(looksRight.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("Thanks, noted.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Something's wrong" }));
    expect(rate).toHaveBeenLastCalledWith("toolu_1", "down");
    // Thumbs-down opens the explanation, where each step can be corrected.
    expect(openTrace).toHaveBeenLastCalledWith("toolu_1");
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByText("Report a problem"));
    expect(report).toHaveBeenCalledWith("toolu_1");
    fireEvent.click(screen.getByRole("button", { name: "Explain" }));
    expect(openTrace).toHaveBeenCalledTimes(2);
    // Explain supersedes the card's own description of its query.
    expect(screen.queryByText("How it's calculated")).toBeNull();
    expect(screen.queryByText("Measures: gross_revenue")).toBeNull();
  });

  it("keeps Explain active while this answer's explanation is visible, and closes it on a second click", async () => {
    const openTrace = vi.fn();
    const closeTrace = vi.fn();
    renderCard(setup({ openTrace, closeTrace, activeTrace: "toolu_1" }).source);
    const explain = await screen.findByRole("button", { name: "Explain" });
    expect(explain.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(explain);
    expect(closeTrace).toHaveBeenCalledOnce();
    expect(openTrace).not.toHaveBeenCalled();
  });

  it("shows an error card's failure in the chart body, above the footer's separator", async () => {
    const source = {
      ...setup({ rate: vi.fn(async () => undefined) }).source,
      runQuery: vi.fn(async () => {
        throw new Error("The query took too long.");
      }),
    };
    renderCard(source);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The query took too long.");
    expect(alert.closest('[data-slot="answer-body"]')).toBeTruthy();
    // One alert, in the body: no second error row under the footer.
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("leaves the embed as it was: no thumbs, no Explain, How it's calculated", async () => {
    renderCard(setup().source);
    expect(await screen.findByText("How it's calculated")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Explain" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Looks right" })).toBeNull();
    expect(screen.getByText("Measures: gross_revenue")).toBeTruthy();
  });

  it.each([
    [{ number: 12, status: "open" as const }, "Correction #12 · open"],
    [
      { number: 12, status: "inDraft" as const, draftName: "fix-revenue" },
      "Correction #12 · in draft fix-revenue",
    ],
    [{ number: 12, status: "released" as const, releasedIn: 15 }, "Fixed and published"],
    [{ number: 12, status: "noChange" as const }, "Reviewed by your team: the answer is right"],
    [{ number: 12, status: "dismissed" as const }, "Reviewed by your team: won't change"],
  ])("says where a correction stands: %o", (correction, line) => {
    expect(correctionLine(correction)).toBe(line);
  });
});
