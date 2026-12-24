// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SetupEnd, SetupReady } from "./setup-ready";
import { TELL_ASSISTANT_EVENT } from "@/lib/semantic-draft/client/chat-events";
import { unverifiedReason } from "@/components/semantic-draft/checks/use-auto-staging";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const model = () =>
  ({
    state: {
      deploymentDraftId: "draft",
      draftIdentity: "id-1",
      revision: 4,
      schema: { measureConfirmations: [] },
      draft: {
        datasets: [
          {
            name: "invoices",
            measures: [
              {
                name: "paid_amount",
                label: "Paid amount",
                aggregation: "sum",
                field: "total",
                filters: [],
              },
              { name: "other", aggregation: "count", field: "id", filters: [] },
            ],
          },
          {
            name: "events",
            measures: [{ name: "event_count", aggregation: "count", field: "id", filters: [] }],
          },
        ],
      },
    },
    busy: false,
    checking: false,
    reload: vi.fn(async () => {}),
    runChecks: vi.fn(async () => null),
    doSave: vi.fn(async () => "release-1"),
  }) as unknown as DraftWorkingCopy;

describe("end of setup", () => {
  it("offers Run checks anyway for No limits to Owners and Admins only", async () => {
    const fetchMock = vi.fn(async () => Response.json({ state: { allowed: false, asked: true } }));
    vi.stubGlobal("fetch", fetchMock);
    const noLimits =
      "M2: This connection's settings profile sets no time, memory or thread limits and refuses hypequery's, so hypequery doesn't run data checks on it. Apply the recommended profile in Settings → Connection, or confirm this measure.";
    const staging = {
      kind: "unverified" as const,
      count: 1,
      reason: "x",
      confirmable: true,
      measures: [{ dataset: "events", measure: "event_count", reasons: [noLimits] }],
    };
    const { unmount } = render(<SetupReady model={model()} staging={staging} />);
    expect(screen.queryByRole("button", { name: "Run checks anyway" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    unmount();
    const admin = model();
    (admin.state as { canVerifyMeasures?: boolean }).canVerifyMeasures = true;
    render(<SetupReady model={admin} staging={staging} />);
    expect(await screen.findByRole("button", { name: "Run checks anyway" })).toBeTruthy();
  });

  it("offers Confirm as correct to Owners and Admins only, recording a confirmation per measure", async () => {
    const user = userEvent.setup();
    const posts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/semantic-draft") return Response.json({ revision: 4 });
        posts.push(JSON.parse(String(init!.body)));
        return Response.json({ confirmed: true });
      }),
    );
    const staging = {
      kind: "unverified" as const,
      count: 1,
      reason: "x",
      confirmable: true,
      measures: [{ dataset: "events", measure: "event_count", reasons: [] }],
    };
    const developer = model();
    const { unmount } = render(<SetupReady model={developer} staging={staging} />);
    expect(screen.queryByRole("button", { name: "Confirm as correct" })).toBeNull();
    expect(screen.getByRole("button", { name: "Accept as unverified" })).toBeTruthy();
    unmount();
    const admin = model();
    (admin.state as { canVerifyMeasures?: boolean }).canVerifyMeasures = true;
    render(<SetupReady model={admin} staging={staging} />);
    expect(
      screen.getByText(
        "These couldn't be checked automatically. Reasons are listed with each. Review them manually.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Accept as unverified" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Confirm as correct" }));
    await waitFor(() => expect(admin.reload).toHaveBeenCalledTimes(1));
    // An Admin who accepts as unverified instead says so: it stays unverified (0014).
    await user.click(screen.getByRole("button", { name: "Accept as unverified" }));
    await waitFor(() => expect(admin.reload).toHaveBeenCalledTimes(2));
    const sent = { expectedWorkingRevision: 4, dataset: "events", measure: "event_count" };
    expect(posts).toEqual([
      { ...sent, confirmed: true, asVerified: true },
      { ...sent, confirmed: true, asVerified: false },
    ]);
  });

  it("checks again on request, e.g. after a ClickHouse settings change", async () => {
    const user = userEvent.setup();
    const working = model();
    render(
      <SetupReady
        model={working}
        staging={{
          kind: "unverified",
          count: 1,
          reason: "These couldn't be checked automatically.",
          confirmable: true,
          measures: [{ dataset: "events", measure: "event_count", reasons: [] }],
        }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(working.runChecks).toHaveBeenCalled();
  });
  it("says what it can't verify and why, and accepts them in one step", async () => {
    const user = userEvent.setup();
    let revision = 4;
    const posts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/semantic-draft") return Response.json({ revision });
        posts.push(JSON.parse(String(init!.body)));
        revision++;
        return Response.json({ confirmed: true });
      }),
    );
    const working = model();
    render(
      <SetupReady
        model={working}
        staging={{
          kind: "unverified",
          count: 2,
          reason: unverifiedReason([
            "M1: This check exceeds the verification read limits. Confirm it.",
            "M2: Too few distinct rows for an independent sum reconciliation.",
          ]),
          confirmable: true,
          measures: [
            {
              dataset: "events",
              measure: "event_count",
              reasons: ["M1: This check exceeds the verification read limits. Confirm it."],
            },
            {
              dataset: "invoices",
              measure: "paid_amount",
              reasons: ["M2: Too few distinct rows for an independent sum reconciliation."],
            },
          ],
        }}
      />,
    );
    expect(screen.getByText(/2 measures can.t be verified automatically/)).toBeTruthy();
    expect(screen.getByText(/Reasons are listed with each/)).toBeTruthy();
    // Each measure is listed under why it couldn't be verified.
    expect(screen.getByText("Too much data to check")).toBeTruthy();
    expect(screen.getByText("Too few rows to cross-check")).toBeTruthy();
    expect(screen.queryByText(/Couldn.t prepare/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Accept as unverified" }));
    await waitFor(() => expect(working.reload).toHaveBeenCalled());
    // Confirming was all that held them: it saves at once, with no check run here.
    expect(working.doSave).toHaveBeenCalledWith("id-1", { quiet: true });
    expect(working.runChecks).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(posts).toEqual([
      {
        expectedWorkingRevision: 4,
        dataset: "events",
        measure: "event_count",
        confirmed: true,
        asVerified: false,
      },
      {
        expectedWorkingRevision: 5,
        dataset: "invoices",
        measure: "paid_amount",
        confirmed: true,
        asVerified: false,
      },
    ]);
  });
  it("shows what each unverified measure computes before it is accepted", () => {
    render(
      <SetupReady
        model={model()}
        staging={{
          kind: "unverified",
          count: 1,
          reason: "There's no independent way to check these measures yet.",
          confirmable: true,
          measures: [{ dataset: "invoices", measure: "paid_amount", reasons: [] }],
        }}
      />,
    );
    expect(screen.getByText("Paid amount")).toBeTruthy();
    // Named once, then what it computes.
    expect(screen.getByText("invoices")).toBeTruthy();
    expect(screen.getByText(/^Sum of/).textContent).toBe("Sum of total");
    expect(screen.getAllByRole("button", { name: "Tell the assistant…" })).toHaveLength(1);
  });
  it("steers the unverified measures in the chat", async () => {
    const user = userEvent.setup();
    const heard = vi.fn();
    const listener = (event: Event) => heard((event as CustomEvent).detail);
    window.addEventListener(TELL_ASSISTANT_EVENT, listener);
    render(
      <SetupReady
        model={model()}
        staging={{
          kind: "unverified",
          count: 1,
          reason: "There's no independent way to check these measures yet.",
          confirmable: false,
          measures: [{ dataset: "invoices", measure: "paid_amount", reasons: [] }],
        }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Tell the assistant…" }));
    await user.type(screen.getByRole("textbox"), "Drop it for now{Control>}{Enter}{/Control}");
    expect(heard).toHaveBeenCalledWith({
      message: "About the unverified measures: Drop it for now",
    });
    window.removeEventListener(TELL_ASSISTANT_EVENT, listener);
  });
  it("keeps the card while Check again runs, with only that button loading", () => {
    const working = { ...model(), checking: true } as unknown as DraftWorkingCopy;
    render(
      <SetupEnd
        model={working}
        staging={{
          kind: "unverified",
          count: 1,
          reason: "These couldn't be checked automatically. Reasons are listed with each.",
          confirmable: true,
          measures: [{ dataset: "invoices", measure: "paid_amount", reasons: [] }],
        }}
        reviewable={false}
      />,
    );
    expect(screen.getByRole("region", { name: "Unverified measures" })).toBeTruthy();
    const again = screen.getByRole("button", { name: /Check again/ });
    expect(again.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText(/Checking .* against ClickHouse/)).toBeNull();
  });
  it("says Checking only while checks run, not during the pause before them", () => {
    const { rerender } = render(
      <SetupEnd model={model()} staging={{ kind: "waiting" }} reviewable={false} />,
    );
    expect(screen.queryByText(/Checking .* against ClickHouse/)).toBeNull();
    rerender(<SetupEnd model={model()} staging={{ kind: "preparing" }} reviewable={false} />);
    expect(screen.getByText(/Checking .* against ClickHouse/)).toBeTruthy();
  });

  it("leaves an unreachable ClickHouse to the chat's own card, without a second notice", () => {
    const working = {
      ...model(),
      checked: { gates: [{ gate: "execution", ok: false, unreachable: true, issues: [] }] },
    } as unknown as DraftWorkingCopy;
    const { container, rerender } = render(
      <SetupReady model={working} staging={{ kind: "unreachable" }} />,
    );
    expect(container.innerHTML).toBe("");
    // A failed run with no failing gate has no other card: say so here.
    rerender(<SetupReady model={model()} staging={{ kind: "unreachable" }} />);
    expect(screen.getByText(/Couldn.t run the checks against ClickHouse/)).toBeTruthy();
  });
  it("leaves a ready model to the banner pinned above the chat", () => {
    const { container } = render(<SetupReady model={model()} staging={{ kind: "ready" }} />);
    expect(container.innerHTML).toBe("");
  });
});
