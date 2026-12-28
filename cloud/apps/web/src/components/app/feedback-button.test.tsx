// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { FeedbackButton } from "./feedback-button";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("beta feedback", () => {
  it("opens accessibly and sends the selected report with bounded context", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ id: "feedback-123", received: true }, { status: 201 }),
    );
    vi.stubGlobal("fetch", fetcher);
    const user = userEvent.setup();
    render(<FeedbackButton />);

    await user.click(screen.getByRole("button", { name: "Feedback" }));
    expect(screen.getByRole("dialog", { name: "Send feedback" })).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "Something confusing" }));
    fireEvent.change(screen.getByLabelText("What happened?"), {
      target: { value: "I could not find the next step" },
    });
    await user.click(screen.getByRole("checkbox", { name: /blocked/ }));
    await user.click(screen.getByRole("button", { name: "Send feedback" }));

    expect(fetcher).toHaveBeenCalledWith(
      "/api/feedback",
      expect.objectContaining({ method: "POST" }),
    );
    const sent = JSON.parse(String((fetcher.mock.calls[0]![1] as RequestInit).body));
    expect(sent).toMatchObject({
      kind: "confusing",
      summary: "I could not find the next step",
      blocked: true,
      context: { viewport: expect.stringMatching(/small|medium|large/) },
    });
    expect(sent).not.toHaveProperty("organizationId");
    expect(await screen.findByText("Thanks—we received it")).toBeTruthy();
    expect(screen.getByText("feedback-123")).toBeTruthy();
  });

  it("keeps the dialog open with an actionable server error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "Try again shortly." }, { status: 429 })),
    );
    const user = userEvent.setup();
    render(<FeedbackButton />);
    await user.click(screen.getByRole("button", { name: "Feedback" }));
    fireEvent.change(screen.getByLabelText("What happened?"), {
      target: { value: "A repeatable problem" },
    });
    await user.click(screen.getByRole("button", { name: "Send feedback" }));
    expect(await screen.findByText("Try again shortly.")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Send feedback" })).toBeTruthy();
  });

  it("discards an unfinished report when Cancel closes the dialog", async () => {
    const user = userEvent.setup();
    render(<FeedbackButton />);
    await user.click(screen.getByRole("button", { name: "Feedback" }));
    fireEvent.change(screen.getByLabelText("What happened?"), {
      target: { value: "Do not keep this" },
    });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Feedback" }));
    expect((screen.getByLabelText("What happened?") as HTMLTextAreaElement).value).toBe("");
  });

  it("stays open while a report is sending, so its receipt can't greet the next one", async () => {
    let answer!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    );
    const user = userEvent.setup();
    render(<FeedbackButton />);
    await user.click(screen.getByRole("button", { name: "Feedback" }));
    fireEvent.change(screen.getByLabelText("What happened?"), {
      target: { value: "Sent, then Escape" },
    });
    await user.click(screen.getByRole("button", { name: "Send feedback" }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Send feedback" })).toBeTruthy();
    answer(Response.json({ id: "feedback-9", received: true }, { status: 201 }));
    expect(await screen.findByText("feedback-9")).toBeTruthy();
    // Once it has answered, closing works and the next open is a clean form.
    await user.click(screen.getByRole("button", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Feedback" }));
    expect(screen.queryByText("feedback-9")).toBeNull();
    expect((screen.getByLabelText("What happened?") as HTMLTextAreaElement).value).toBe("");
  });

  it("is an icon in the header and a labelled pill when floating, one shown at a time", () => {
    render(
      <>
        <FeedbackButton />
        <FeedbackButton placement="floating" />
      </>,
    );
    const [header, floating] = screen.getAllByRole("button", { name: "Feedback" });
    expect(header!.dataset.slot).toBe("feedback-header");
    expect(header!.className).toContain("xl:hidden");
    expect(header!.className).not.toContain("fixed");
    expect(floating!.dataset.slot).toBe("feedback-floating");
    expect(floating!.className).toMatch(/(^| )hidden( |$)/);
    expect(floating!.className).toContain("xl:inline-flex");
    expect(floating!.className).not.toMatch(/(^| )inline-flex( |$)/);
  });

  it("shows a focus treatment when a keyboard user reaches a feedback kind", async () => {
    const user = userEvent.setup();
    render(<FeedbackButton />);
    await user.click(screen.getByRole("button", { name: "Feedback" }));
    const bug = screen.getByRole("radio", { name: "Bug" });
    bug.focus();
    expect(document.activeElement).toBe(bug);
    expect(bug.closest("label")?.className).toContain("focus-within:ring-2");
  });
});
