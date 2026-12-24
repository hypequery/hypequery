// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QuestionStepper } from "./question-stepper";

afterEach(cleanup);
const questions = [
  {
    id: "currency",
    header: "Currency",
    question: "How should amounts in 11 currencies be reported?",
    options: [{ label: "Per currency" }, { label: "Convert to EUR" }],
    recommended: "Per currency",
  },
  {
    id: "audience",
    header: "Audience",
    question: "Who sees these dashboards?",
    options: [{ label: "Only our team" }, { label: "Our customers too" }],
  },
  {
    id: "statuses",
    header: "Invoices",
    question: "Which invoice statuses count?",
    options: [{ label: "paid" }, { label: "open" }, { label: "void" }],
    multiSelect: true,
  },
];

describe("question stepper", () => {
  it("shows one question at a time and records each decision before submitting", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    render(<QuestionStepper questions={questions} onSubmit={submit} />);
    expect(screen.getByRole("group", { name: "Currency" }).getAttribute("aria-hidden")).toBe(
      "false",
    );
    expect(screen.getByRole("radio", { name: /Per currency/ }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.getByText("Suggested")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Next" }));
    // Choosing only selects; Next moves on.
    await user.click(screen.getByRole("radio", { name: "Our customers too" }));
    expect(screen.queryByRole("checkbox", { name: "paid" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("checkbox", { name: "paid" })).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "paid" }));
    await user.type(screen.getByRole("textbox", { name: "Other answer for Invoices" }), "refunded");
    await user.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByText("Review your answers")).toBeTruthy();
    const review = within(screen.getByRole("group", { name: "Review" }));
    expect(review.getByText("Our customers too")).toBeTruthy();
    expect(review.getByText("paid, refunded")).toBeTruthy();
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    await user.click(screen.getByRole("button", { name: "Submit answers" }));
    expect(submit.mock.calls[0]![0]).toEqual([
      { id: "currency", selected: ["Per currency"] },
      { id: "audience", selected: ["Our customers too"], other: undefined, skipped: false },
      { id: "statuses", selected: ["paid"], other: "refunded", skipped: false },
    ]);
  });

  it("lets a question be skipped and revisited from its chip", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    render(
      <QuestionStepper questions={questions.slice(0, 2)} onSubmit={submit} skipLabel="Later" />,
    );
    await user.click(screen.getByRole("button", { name: "Later" }));
    await user.click(screen.getByRole("tab", { name: "Currency" }));
    expect(screen.getByRole("group", { name: "Currency" }).getAttribute("aria-hidden")).toBe(
      "false",
    );
    await user.click(screen.getByRole("tab", { name: "Review" }));
    expect(screen.getByText("Skipped")).toBeTruthy();
  });
  it("asks a single question without chips or a review step", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    render(<QuestionStepper questions={[questions[1]!]} onSubmit={submit} submitLabel="Answer" />);
    expect(screen.queryByRole("tab")).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Only our team" }));
    expect(submit).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Answer" }));
    expect(submit.mock.calls[0]![0]).toEqual([
      { id: "audience", selected: ["Only our team"], other: undefined, skipped: false },
    ]);
  });

  it("stays on a single question when the arrow keys are pressed", async () => {
    const user = userEvent.setup();
    render(<QuestionStepper questions={[questions[0]!]} onSubmit={vi.fn()} />);
    screen.getByRole("radio", { name: /Per currency/ }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("group", { name: "Currency" }).getAttribute("aria-hidden")).toBe(
      "false",
    );
  });

  it("accepts every suggested option in one click and skips questions without one", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    render(
      <QuestionStepper
        questions={questions}
        onSubmit={submit}
        acceptAllLabel="Accept all suggested"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Accept all suggested" }));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]![0]).toEqual([
      { id: "currency", selected: ["Per currency"] },
      { id: "audience", selected: [], skipped: true },
      { id: "statuses", selected: [], skipped: true },
    ]);
  });
  it("leaves the arrow keys to a text field, and moves between questions with them elsewhere", async () => {
    const user = userEvent.setup();
    render(
      <QuestionStepper
        questions={questions}
        onSubmit={vi.fn()}
        tell={() => <textarea aria-label="Tell the assistant" />}
      />,
    );
    const shown = (name: string) =>
      screen.getByRole("group", { name }).getAttribute("aria-hidden") === "false";
    await user.type(
      screen.getByRole("textbox", { name: "Tell the assistant" }),
      "hello{ArrowRight}",
    );
    expect(shown("Currency")).toBe(true);
    screen.getByRole("radio", { name: /Per currency/ }).focus();
    await user.keyboard("{ArrowRight}");
    expect(shown("Audience")).toBe(true);
  });
  it("offers no accept-all when nothing is suggested", () => {
    render(
      <QuestionStepper
        questions={questions.slice(1)}
        onSubmit={vi.fn()}
        acceptAllLabel="Accept all suggested"
      />,
    );
    expect(screen.queryByRole("button", { name: "Accept all suggested" })).toBeNull();
  });
});
