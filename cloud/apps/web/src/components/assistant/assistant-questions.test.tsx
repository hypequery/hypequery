// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AssistantQuestions } from "./assistant-questions";

afterEach(cleanup);
const questions = [
  {
    id: "staff",
    header: "Staff",
    question: "Should numbers on users include rows marked `is_internal`?",
    options: [{ label: "Exclude them" }, { label: "Include them" }],
    recommended: "Exclude them",
  },
  {
    id: "currency",
    header: "Currency",
    question: "MRR mixes 11 currencies. How should totals read?",
    options: [{ label: "Split totals by currency" }, { label: "Leave as is" }],
  },
];

describe("assistant questions", () => {
  it("asks related questions in one stepper and answers them together", async () => {
    const user = userEvent.setup();
    const send = vi.fn(async () => true);
    render(<AssistantQuestions questions={questions} send={send} />);
    expect(screen.getByRole("tab", { name: "Staff" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Currency" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Next" }));
    const currency = screen.getByRole("group", { name: "Currency" });
    await user.click(within(currency).getByRole("radio", { name: "Split totals by currency" }));
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(await screen.findByRole("button", { name: "Submit answers" }));
    expect(send).toHaveBeenCalledWith(expect.stringContaining("Exclude them"), {
      displayText: "Staff: Exclude them\nCurrency: Split totals by currency",
    });
  });

  it("takes free text about one question instead of an answer", async () => {
    const user = userEvent.setup();
    const send = vi.fn(async () => true);
    render(<AssistantQuestions questions={questions} send={send} />);
    const staff = screen.getByRole("group", { name: "Staff" });
    await user.click(within(staff).getByRole("button", { name: "Tell the assistant…" }));
    await user.type(
      within(staff).getByRole("textbox", { name: "Message to the assistant" }),
      "Staff use acme.com emails{Control>}{Enter}{/Control}",
    );
    expect(send).toHaveBeenCalledWith(
      "About the question “Should numbers on users include rows marked `is_internal`?”: Staff use acme.com emails",
      { displayText: "Staff: Staff use acme.com emails" },
    );
  });
});
