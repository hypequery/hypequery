// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import type { NumberFinding } from "@/lib/semantic-draft/evidence/number-findings";
import { worthKnowingMessage } from "@/lib/semantic-draft/client/worth-knowing-answers";
import { TELL_ASSISTANT_EVENT } from "@/lib/semantic-draft/client/chat-events";
import { WorthKnowing, worthKnowing } from "./worth-knowing";

afterEach(cleanup);
const staff = (
  id = "internal-rows:users.is_internal",
  extra: Partial<NumberFinding> = {},
): NumberFinding => ({
  id,
  kind: "internal-rows",
  table: "users",
  column: "is_internal",
  measures: ["users.user_count"],
  summary: "Numbers on users include rows marked `is_internal`.",
  effect: "users.user_count counts these rows too.",
  ask: {
    question: "Should numbers on users include rows marked is_internal?",
    options: ["Exclude them", "Include them"],
    recommended: "Exclude them",
  },
  fix: { label: "Exclude these rows", request: "Exclude rows where users.is_internal is true." },
  addressed: false,
  ...extra,
});
const currency: NumberFinding = {
  ...staff("mixed-units:subscriptions.currency"),
  kind: "mixed-units",
  table: "subscriptions",
  column: "currency",
  measures: ["subscriptions.mrr"],
  summary: "subscriptions.mrr adds up 11 currencies (`currency`) as if they were one.",
  effect: "A total across currencies isn't a meaningful number unless it is split by currency.",
  ask: {
    question: "How should totals read?",
    options: ["Split totals by currency", "Pick one currency", "Leave as is"],
    recommended: "Split totals by currency",
  },
  fix: { label: "Split by currency", request: "Split subscriptions.mrr by currency." },
};
const versioned = staff("versioned:users", { kind: "versioned", ask: undefined, fix: undefined });
const state = (numberFindings: NumberFinding[]) => ({ numberFindings }) as unknown as DraftState;
const listen = (name: string) => {
  const heard = vi.fn();
  const listener = (event: Event) => heard((event as CustomEvent).detail);
  window.addEventListener(name, listener);
  return { heard, stop: () => window.removeEventListener(name, listener) };
};

describe("worthKnowing", () => {
  it("asks only about open findings with a choice, those with a fix first", () => {
    const ordered = worthKnowing([
      versioned,
      staff("done", { addressed: true }),
      staff("no-fix", { fix: undefined }),
      staff(),
    ]);
    expect(ordered.map((item) => item.id)).toEqual(["internal-rows:users.is_internal", "no-fix"]);
  });
});

describe("worthKnowingMessage", () => {
  it("turns each choice into a request: the fix, keep as is (recorded), another option or free text", () => {
    const request = worthKnowingMessage(
      [staff(), currency, staff("x", { column: "is_test" }), staff("y", { column: "is_demo" })],
      [
        { id: "internal-rows:users.is_internal", selected: ["Exclude them"] },
        { id: "mixed-units:subscriptions.currency", selected: ["Leave as is"] },
        { id: "x", selected: [], other: "Only exclude test rows" },
        { id: "y", selected: [], skipped: true },
      ],
    );
    expect(request?.message.split("\n")).toEqual([
      "What to do about the findings worth knowing:",
      "- Exclude rows where users.is_internal is true.",
      "- Leave subscriptions.currency as is, and record in the business-profile caveats that subscriptions.currency was reviewed and kept as it is.",
      "- About the finding “Numbers on users include rows marked is_internal.”: Only exclude test rows",
    ]);
    expect(request?.displayText).toBe(
      "users: Exclude them · subscriptions: Leave as is · users: Only exclude test rows",
    );
  });
  it("sends nothing when every finding is skipped", () => {
    expect(
      worthKnowingMessage([staff()], [{ id: staff().id, selected: [], skipped: true }]),
    ).toBeNull();
  });
});

describe("WorthKnowing", () => {
  it("shows nothing when nothing needs a choice", () => {
    const { container } = render(<WorthKnowing state={state([versioned])} onSkip={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });

  it("counts a single finding in the singular", () => {
    render(<WorthKnowing state={state([currency])} onSkip={vi.fn()} />);
    expect(screen.getByText(/1 thing that changes your numbers/)).toBeTruthy();
  });

  it("asks one finding at a time and sends the choices to the assistant", async () => {
    const user = userEvent.setup();
    const chat = listen(TELL_ASSISTANT_EVENT);
    render(<WorthKnowing state={state([currency, staff()])} onSkip={vi.fn()} />);
    const card = screen.getByRole("region", { name: "Worth knowing" });
    expect(within(card).getByText(/2 things that change your numbers/)).toBeTruthy();
    await user.click(within(card).getByRole("radio", { name: /Split totals by currency/ }));
    await user.click(within(card).getByRole("button", { name: "Next" }));
    await user.click(await within(card).findByRole("radio", { name: /Include them/ }));
    await user.click(within(card).getByRole("button", { name: "Next" }));
    await user.click(await within(card).findByRole("button", { name: "Apply choices" }));
    expect(chat.heard).toHaveBeenCalledTimes(1);
    expect(chat.heard.mock.calls[0]![0].message).toContain("Split subscriptions.mrr by currency.");
    expect(chat.heard.mock.calls[0]![0].message).toContain("Leave users.is_internal as is");
    chat.stop();
  });

  it("hands skipped findings back so setup moves on, and sends only the choices made", async () => {
    const user = userEvent.setup();
    const chat = listen(TELL_ASSISTANT_EVENT);
    const onSkip = vi.fn();
    const { rerender } = render(<WorthKnowing state={state([staff()])} onSkip={onSkip} />);
    await user.click(screen.getByRole("button", { name: "Skip" }));
    expect(onSkip).toHaveBeenLastCalledWith([staff().id]);
    expect(chat.heard).not.toHaveBeenCalled();
    rerender(
      <WorthKnowing
        state={state([currency, staff()])}
        skipped={new Set([staff().id])}
        onSkip={onSkip}
      />,
    );
    expect(screen.getByText(/1 thing that changes your numbers/)).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: /Split totals by currency/ }));
    await user.click(await screen.findByRole("button", { name: "Apply choices" }));
    expect(chat.heard).toHaveBeenCalledTimes(1);
    expect(onSkip).toHaveBeenLastCalledWith([]);
    chat.stop();
  });

  it("offers a fix that needs no choice, such as recording the one currency", async () => {
    const user = userEvent.setup();
    const chat = listen(TELL_ASSISTANT_EVENT);
    render(
      <WorthKnowing
        onSkip={vi.fn()}
        state={state([
          staff("currency:invoices.currency", {
            kind: "currency",
            table: "invoices",
            column: "currency",
            summary: "`currency` holds one currency, EUR, so invoices.total is in EUR.",
            ask: undefined,
            fix: { label: "Record EUR", request: "Set currency EUR on invoices.total." },
          }),
        ])}
      />,
    );
    expect(screen.getByRole("radio", { name: /Leave as is/ })).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: /Record EUR/ }));
    await user.click(await screen.findByRole("button", { name: "Apply choices" }));
    expect(chat.heard.mock.calls[0]![0].message).toContain("Set currency EUR on invoices.total.");
    chat.stop();
  });
});
