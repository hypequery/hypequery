// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DataSummaryCard, WHAT_CAN_I_ASK } from "./data-summary-card";

afterEach(cleanup);

describe("the chat's \"What's in your data\" card", () => {
  it("names a few measures, counts the rest, and asks what else can be asked", async () => {
    const onAsk = vi.fn();
    render(
      <DataSummaryCard
        summary={{ measures: 12, examples: ["MRR", "account count", "sessions"] }}
        onAsk={onAsk}
      />,
    );
    const card = screen.getByRole("region", { name: "What's in your data" });
    expect(card.textContent).toContain(
      "12 measures to ask about: MRR, account count, sessions and 9 more.",
    );
    await userEvent.setup().click(screen.getByRole("button", { name: WHAT_CAN_I_ASK }));
    expect(onAsk).toHaveBeenCalledWith(WHAT_CAN_I_ASK);
  });

  it("lists every measure when there are only a few", () => {
    render(
      <DataSummaryCard summary={{ measures: 2, examples: ["MRR", "seats"] }} onAsk={() => {}} />,
    );
    expect(screen.getByRole("region").textContent).toContain(
      "2 measures to ask about: MRR and seats.",
    );
  });
});
