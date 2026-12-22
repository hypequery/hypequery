// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Answer } from "../protocol";
import { AnswerCard, AnswerSourceProvider, type AnswerSource } from "./answer-card";
import { ReportProblemDialog, useReportProblem, type SendReport } from "./report-problem";

afterEach(cleanup);

const SHARED = "Your question and this answer will be sent to the team.";

const kpi: Answer = {
  answerId: "toolu_1",
  title: "Total revenue",
  dataset: "orders",
  query: { measures: ["revenue"] },
  chart: { type: "kpi", y: ["revenue"], format: { kind: "currency", currency: "USD" } },
};

describe("Report a problem", () => {
  it("sends the person's own words, says who will see them, and confirms", async () => {
    const send = vi.fn<SendReport>(async () => undefined);
    const onClose = vi.fn();
    render(<ReportProblemDialog answerId="toolu_1" send={send} onClose={onClose} />);
    expect(screen.getByRole("dialog", { name: "Report a problem" })).toBeTruthy();
    expect(screen.getByText(SHARED)).toBeTruthy();
    const box = screen.getByLabelText("What looks wrong?") as HTMLTextAreaElement;
    expect(box.required).toBe(true);
    expect(box.maxLength).toBe(1000);
    const sendButton = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    // No words, no report.
    expect(sendButton.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "   " } });
    expect(sendButton.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "  Should exclude refunds  " } });
    fireEvent.click(sendButton);
    expect(await screen.findByText("Sent to the team. Thanks for telling us.")).toBeTruthy();
    expect(send).toHaveBeenCalledWith("toolu_1", "Should exclude refunds");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps the words and says why when a report can't be sent", async () => {
    const send = vi.fn<SendReport>(async () => {
      throw new Error("You've sent a lot of reports. Try again later.");
    });
    render(<ReportProblemDialog answerId="toolu_1" send={send} onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText("What looks wrong?"), { target: { value: "Wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("You've sent a lot of reports. Try again later.")).toBeTruthy();
    expect((screen.getByLabelText("What looks wrong?") as HTMLTextAreaElement).value).toBe("Wrong");
  });

  it("Cancel closes without sending", () => {
    const send = vi.fn<SendReport>(async () => undefined);
    const onClose = vi.fn();
    render(<ReportProblemDialog answerId="toolu_1" send={send} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

/** The embed's answers: a source whose readings are only `report`, as `EmbedAnswers` builds it. */
function EmbedHost({ send, children }: { send: SendReport; children: ReactNode }) {
  const { readings, dialog } = useReportProblem(send);
  const source: AnswerSource = { runQuery: async () => [{ revenue: 1 }], readings };
  return (
    <AnswerSourceProvider source={source}>
      {children}
      {dialog}
    </AnswerSourceProvider>
  );
}

describe("the embed's readings host", () => {
  it("offers only Report a problem in the card's menu, which opens the form for that answer", async () => {
    const send = vi.fn<SendReport>(async () => undefined);
    render(
      <EmbedHost send={send}>
        <AnswerCard answer={kpi} />
      </EmbedHost>,
    );
    expect(await screen.findByText("$1.00")).toBeTruthy();
    // No thumbs and no Explain: an end user has no trace to open.
    expect(screen.queryByRole("button", { name: "Looks right" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Something's wrong" })).toBeNull();
    expect(screen.queryByText("Explain")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByText("Report a problem"));
    expect(await screen.findByRole("dialog", { name: "Report a problem" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("What looks wrong?"), {
      target: { value: "Looks too high" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("toolu_1", "Looks too high"));
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
