// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { DraftChat } from "@/components/semantic-draft/chat/use-draft-chat";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { useSetupConversation } from "./setup-conversation";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const column = (name: string, type: string) => ({ name, type, supported: true, comment: "" });
const baseState = {
  deploymentDraftId: "draft",
  revision: 1,
  setupAnswers: null,
  businessProfile: {},
  draft: { datasets: [] },
  schema: {
    database: "hq_saas",
    truncated: false,
    tables: [
      {
        name: "invoices",
        supported: true,
        comment: "",
        rows: 1200,
        columns: [column("amount", "Decimal(18,2)"), column("created_at", "DateTime")],
      },
    ],
    analysis: {
      findings: [
        {
          id: "statuses:invoices:status",
          table: "invoices",
          column: "status",
          kind: "statuses",
          evidence: "sample",
          samples: ["paid", "draft", "void"],
          finding: "invoices.status contains multiple statuses in the sampled rows.",
          proposedDefault: "Hold",
          effect: "Totals may include drafts.",
        },
      ],
      queries: 0,
      elapsedMs: 1,
      checkedTables: [],
      skippedTables: [],
    },
  },
  onboardingIssues: [
    {
      id: "statuses:invoices:status",
      table: "invoices",
      column: "status",
      kind: "statuses",
      evidence: "sample",
      samples: ["paid", "draft", "void"],
      finding: "invoices.status contains multiple statuses in the sampled rows.",
      proposedDefault: "Hold",
      effect: "Totals may include drafts.",
      fingerprint: "fp",
      measures: [],
    },
  ],
} as unknown as DraftState;

function Harness({
  send,
  initial = baseState,
  rescan = vi.fn(),
}: {
  send: DraftChat["send"];
  initial?: DraftState;
  rescan?: () => void;
}) {
  const [state, setState] = useState<DraftState | null>(initial);
  const model = {
    state,
    setState,
    busy: false,
    readOnly: false,
    reload: vi.fn(async () => {}),
    rescan,
  } as unknown as DraftWorkingCopy;
  const chat = { entries: [], send, setInput: () => {} } as unknown as DraftChat;
  const setup = useSetupConversation(model, chat, true);
  return (
    <>
      {setup?.intro}
      {setup?.onSend ? (
        <button type="button" onClick={() => setup.onSend!("We sell invoicing software.")}>
          send
        </button>
      ) : null}
      {setup?.onSend ? (
        <button
          type="button"
          onClick={() => setup.onSend!("I changed the connection to hq_feedback.")}
        >
          send more
        </button>
      ) : null}
    </>
  );
}

describe("setup conversation", () => {
  it("re-reads the schema when the connection now reads another database", async () => {
    const connection = (database: string) =>
      vi.fn(async (url: string) =>
        url === "/api/clickhouse/connection"
          ? new Response(JSON.stringify({ connection: { database } }))
          : new Response(JSON.stringify({ run: null, revision: 1 })),
      );
    const stale = vi.fn();
    vi.stubGlobal("fetch", connection("hq_feedback"));
    render(<Harness send={vi.fn()} rescan={stale} />);
    await waitFor(() => expect(stale).toHaveBeenCalledTimes(1));
    cleanup();
    const current = vi.fn();
    vi.stubGlobal("fetch", connection("hq_saas"));
    render(<Harness send={vi.fn()} rescan={current} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(current).not.toHaveBeenCalled();
  });

  it("shows a message after the opening answer as its own turn and says where it went", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) =>
        url === "/api/semantic-draft/setup"
          ? new Response(
              JSON.stringify({ revision: 2, answers: JSON.parse(String(init!.body)).answers }),
            )
          : new Response(JSON.stringify({ run: null, revision: 1 })),
      ),
    );
    render(<Harness send={vi.fn().mockResolvedValue(true)} />);
    await user.click(screen.getByRole("button", { name: "send" }));
    await user.click(screen.getByRole("button", { name: "send more" }));
    expect(screen.getByText("I changed the connection to hq_feedback.")).toBeTruthy();
    expect(screen.getByText(/Added to your business context/)).toBeTruthy();
    // The opening answer keeps its own bubble; the note isn't glued onto it.
    expect(screen.getByText("We sell invoicing software.")).toBeTruthy();
  });

  it("keeps the opening answer when the business context can't be saved", async () => {
    const user = userEvent.setup();
    const saved = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/semantic-draft/business-profile") throw new TypeError("Failed to fetch");
        if (url !== "/api/semantic-draft/setup") return Response.json({ run: null, revision: 1 });
        const { answers } = JSON.parse(String(init!.body)) as { answers: { description: string } };
        saved(answers.description);
        return Response.json({ revision: 2, answers });
      }),
    );
    render(<Harness send={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "send" }));
    // Setup goes on to the tables, and the answer is saved with the setup answers.
    expect(await screen.findByText("Which tables do you want to report on?")).toBeTruthy();
    expect(screen.getByText("We sell invoicing software.")).toBeTruthy();
    await waitFor(() => expect(saved).toHaveBeenCalledWith("We sell invoicing software."));
  });

  it("starts the analysis from the revision its own save made", async () => {
    const user = userEvent.setup();
    const started = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        // Each save moves the draft on from the revision it names.
        if (url === "/api/semantic-draft/setup")
          return Response.json({ revision: body.revision + 1, answers: body.answers });
        if (init?.method === "POST") started(body);
        return Response.json({ run: null, revision: 1 });
      }),
    );
    render(<Harness send={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "send" }));
    // Clicked before autosave, so Analyse saves the answers itself.
    await user.click(await screen.findByRole("button", { name: "Analyse 1 table" }));
    await waitFor(() => expect(started).toHaveBeenCalledWith({ action: "start", revision: 2 }));
  });

  it("says why the analysis couldn't start, once", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/semantic-draft/setup")
          return Response.json({ revision: 2, answers: JSON.parse(String(init!.body)).answers });
        if (init?.method === "POST")
          return Response.json({ error: "Another analysis is running." }, { status: 409 });
        return Response.json({ run: null, revision: 1 });
      }),
    );
    render(<Harness send={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "send" }));
    await user.click(await screen.findByRole("button", { name: "Analyse 1 table" }));
    expect(await screen.findByText("Another analysis is running.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
  });

  it("asks the business first, picks tables, runs the analysis, then drafts without status questions", async () => {
    const user = userEvent.setup();
    let run: unknown = null;
    const cells = [
      { id: "grain:invoices", check: "grain", table: "invoices", status: "pending" },
      { id: "semantics:invoices", check: "semantics", table: "invoices", status: "pending" },
      { id: "joins:model", check: "joins", status: "pending" },
      { id: "measures:model", check: "measures", status: "pending" },
    ];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/clickhouse/query-history")
        return new Response(JSON.stringify({ canManage: false, consent: { enabled: false } }));
      if (url === "/api/semantic-draft/setup")
        return new Response(
          JSON.stringify({ revision: 2, answers: JSON.parse(String(init!.body)).answers }),
        );
      if (url.startsWith("/api/semantic-draft/runs")) {
        if (init?.method === "POST")
          run = { id: "run", status: "running", cells: cells.map((cell) => ({ ...cell })) };
        return new Response(JSON.stringify({ run, revision: 2 }), {
          status: init?.method === "POST" ? 202 : 200,
        });
      }
      return new Response(JSON.stringify({ revision: 3, request: "" }));
    });
    vi.stubGlobal("fetch", fetch);
    const send = vi.fn().mockResolvedValue(true);
    render(<Harness send={send} />);
    expect(screen.getByText(/I can see 1 table in/)).toBeTruthy();
    expect(
      screen.getByText("What does your business do, and which numbers matter most?"),
    ).toBeTruthy();
    expect(screen.queryByText("Which tables do you want to report on?")).toBeNull();

    await user.click(screen.getByRole("button", { name: "send" }));
    expect(screen.getByText("We sell invoicing software.")).toBeTruthy();
    const profile = fetch.mock.calls.find(
      ([url]) => url === "/api/semantic-draft/business-profile",
    );
    expect(JSON.parse(String(profile![1]!.body)).profile.summary).toBe(
      "We sell invoicing software.",
    );
    expect(await screen.findByText("Which tables do you want to report on?")).toBeTruthy();

    await user.click(await screen.findByRole("button", { name: "Analyse 1 table" }));
    expect(
      await screen.findByText(/Checking invoices for repeated and deleted records/),
    ).toBeTruthy();
    // Nothing is asked until the findings are in; numbers are checked before publishing.
    expect(screen.queryByText("Is there one number I can check the model against?")).toBeNull();
    expect(send).not.toHaveBeenCalled();

    run = {
      id: "run",
      status: "completed",
      cells: cells.map((cell) => ({ ...cell, status: "observed" })),
    };
    // Once the analysis is in, it drafts: status is a dimension, so nothing is asked first.
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(send.mock.calls[0]![0]).toContain("Draft a data model from these tables: invoices.");
    expect(screen.getByText("Analysed 1 table")).toBeTruthy();
    expect(screen.queryByText(/values count toward your totals/)).toBeNull();
    // No join candidates: no joins step, and the request names no joins.
    expect(screen.queryByText("Joins I'll add")).toBeNull();
    expect(send.mock.calls[0]![0]).not.toContain("Joins the user decided");
    expect(fetch.mock.calls.some(([url]) => url === "/api/semantic-draft/issues")).toBe(false);
    expect(fetch.mock.calls.some(([url]) => url === "/api/semantic-draft/grain-checks")).toBe(
      false,
    );
  });

  it("asks what the evidence can't settle before drafting, then drafts from the suggested answers", async () => {
    const user = userEvent.setup();
    const marked = {
      ...baseState.onboardingIssues![0]!,
      id: "scale:invoices:amount",
      kind: "grain",
      column: "amount",
      samples: undefined,
      finding: "invoices.amount mixes gross and net amounts.",
      proposedDefault: "Sum net amounts only.",
      effect: "Revenue would add gross and net together.",
      askBeforeDraft: true,
    };
    const initial = {
      ...baseState,
      onboardingIssues: [...baseState.onboardingIssues!, marked],
    } as DraftState;
    let run: unknown = null;
    const cells = [{ id: "joins:model", check: "joins", status: "pending" }];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/semantic-draft/setup")
        return new Response(
          JSON.stringify({ revision: 2, answers: JSON.parse(String(init!.body)).answers }),
        );
      if (url.startsWith("/api/semantic-draft/runs")) {
        if (init?.method === "POST") run = { id: "run", status: "running", cells };
        return new Response(JSON.stringify({ run, revision: 2 }), {
          status: init?.method === "POST" ? 202 : 200,
        });
      }
      return new Response(JSON.stringify({ revision: 3, request: "" }));
    });
    vi.stubGlobal("fetch", fetch);
    const send = vi.fn().mockResolvedValue(true);
    render(<Harness send={send} initial={initial} />);
    await user.click(screen.getByRole("button", { name: "send" }));
    await user.click(await screen.findByRole("button", { name: "Analyse 1 table" }));
    run = { id: "run", status: "completed", cells: [{ ...cells[0], status: "observed" }] };

    expect(
      await screen.findByText(/Before I draft: one thing/, {}, { timeout: 3000 }),
    ).toBeTruthy();
    expect(screen.getByText("invoices.amount mixes gross and net amounts.")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Accept all suggested" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const request = send.mock.calls[0]![0] as string;
    expect(request).toContain("Draft a data model from these tables: invoices.");
    expect(request).toContain("Answered before the draft");
    expect(request).toContain(
      "Finding scale:invoices:amount on invoices (invoices.amount mixes gross and net amounts.): Use the suggested default.",
    );
  });

  it("lists the joins before drafting, adds the kept ones and records the removed ones as rejected", async () => {
    const user = userEvent.setup();
    const join = (id: string, childColumn: string, parent: string, patch: object = {}) => ({
      id: id.repeat(64),
      child: { table: "invoices", column: childColumn },
      parent: { table: parent, column: "id" },
      sources: ["name"],
      entityNameMatch: true,
      fingerprint: "fp",
      outcome: "proposed",
      reason: "",
      containment: 1,
      parentUniqueness: 1,
      repeatedParentKeys: 0,
      proof: { sql: "SELECT 1", result: {}, at: "" },
      ...patch,
    });
    const table = (name: string) => ({
      name,
      supported: true,
      comment: "",
      rows: 500,
      columns: [column("id", "UInt64"), column("name", "String")],
    });
    const initial = {
      ...baseState,
      onboardingIssues: [],
      schema: {
        ...baseState.schema,
        tables: [
          {
            ...baseState.schema.tables[0]!,
            columns: [
              ...baseState.schema.tables[0]!.columns,
              column("customer_id", "UInt64"),
              column("plan_id", "UInt64"),
            ],
          },
          table("customers"),
          table("plans"),
        ],
        joinCandidates: {
          candidates: [join("a", "customer_id", "customers"), join("b", "plan_id", "plans")],
          fingerprint: "fp",
          queries: 2,
          omitted: 0,
          at: "",
        },
      },
    } as unknown as DraftState;
    let run: unknown = null;
    const cells = [{ id: "joins:model", check: "joins", status: "pending" }];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/semantic-draft/setup")
        return new Response(
          JSON.stringify({ revision: 2, answers: JSON.parse(String(init!.body)).answers }),
        );
      if (url.startsWith("/api/semantic-draft/runs")) {
        if (init?.method === "POST") run = { id: "run", status: "running", cells };
        return new Response(JSON.stringify({ run, revision: 2 }), {
          status: init?.method === "POST" ? 202 : 200,
        });
      }
      return new Response(JSON.stringify({ revision: 3, request: "" }));
    });
    vi.stubGlobal("fetch", fetch);
    const send = vi.fn().mockResolvedValue(true);
    render(<Harness send={send} initial={initial} />);
    await user.click(screen.getByRole("button", { name: "send" }));
    await user.click(await screen.findByRole("checkbox", { name: /customers/ }));
    await user.click(screen.getByRole("checkbox", { name: /plans/ }));
    await user.click(await screen.findByRole("button", { name: "Analyse 3 tables" }));
    run = { id: "run", status: "completed", cells: [{ ...cells[0], status: "observed" }] };

    expect(await screen.findByText("Joins I'll add", {}, { timeout: 3000 })).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    // Both are safe and pre-ticked; the member removes the plans join.
    await user.click(screen.getByRole("checkbox", { name: /invoices\.plan_id → plans\.id/ }));
    await user.click(screen.getByRole("button", { name: "Draft with these answers" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    const rejects = fetch.mock.calls.filter(
      ([url]) => url === "/api/semantic-draft/join-candidates",
    );
    expect(rejects.map(([, init]) => JSON.parse(String(init!.body)))).toEqual([
      { action: "reject", revision: 2, candidateId: "b".repeat(64) },
    ]);
    const request = send.mock.calls[0]![0] as string;
    expect(request).toContain(
      "- Add invoices.customer_id → customers.id: add it after check_join.",
    );
    expect(request).toContain(
      "- Leave out invoices.plan_id → plans.id: recorded as rejected; don't add it.",
    );
    expect(request).toContain("list the joins added and the joins left out");
  });

  describe("setup phase", () => {
    /** The setup, run and draft routes, with the run's GET answer set by the test. */
    function routes(
      options: { setup?: () => Response; runPost?: (body: unknown) => Response } = {},
    ) {
      const state: { run: unknown } = { run: null };
      const fetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/semantic-draft/setup")
          return (
            options.setup?.() ||
            new Response(
              JSON.stringify({ revision: 2, answers: JSON.parse(String(init!.body)).answers }),
            )
          );
        if (url.startsWith("/api/semantic-draft/runs")) {
          if (init?.method === "POST") {
            const body = JSON.parse(String(init.body));
            if (options.runPost) return options.runPost(body);
            state.run = { id: "run", status: "running", cells: [] };
            return new Response(JSON.stringify({ run: state.run, revision: 2 }), { status: 202 });
          }
          return new Response(JSON.stringify({ run: state.run, revision: 2 }));
        }
        return new Response(JSON.stringify({ revision: 3, request: "" }));
      });
      vi.stubGlobal("fetch", fetch);
      return { fetch, state };
    }

    it("shows a refused draft request with Try again, without re-sending on its own", async () => {
      const user = userEvent.setup();
      const { state } = routes();
      const send = vi.fn().mockResolvedValue(false);
      render(
        <Harness send={send} initial={{ ...baseState, onboardingIssues: [] } as DraftState} />,
      );
      await user.click(screen.getByRole("button", { name: "send" }));
      await user.click(await screen.findByRole("button", { name: "Analyse 1 table" }));
      state.run = { id: "run", status: "completed", cells: [] };
      expect(
        await screen.findByText("Could not start the draft.", {}, { timeout: 3000 }),
      ).toBeTruthy();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(send).toHaveBeenCalledTimes(1);
      send.mockResolvedValue(true);
      await user.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByText("Could not start the draft.")).toBeNull());
    });

    it("surfaces a failed answer save with Retry instead of looping the draft", async () => {
      const user = userEvent.setup();
      let failing = false;
      const { fetch, state } = routes({
        setup: () =>
          failing
            ? new Response(JSON.stringify({ error: "Setup context is unavailable." }), {
                status: 500,
              })
            : (null as unknown as Response),
      });
      const send = vi.fn().mockResolvedValue(true);
      render(
        <Harness send={send} initial={{ ...baseState, onboardingIssues: [] } as DraftState} />,
      );
      await user.click(screen.getByRole("button", { name: "send" }));
      await user.click(await screen.findByRole("button", { name: "Analyse 1 table" }));
      // The answers change while the analysis runs, and every save of them fails.
      failing = true;
      await user.click(screen.getByRole("button", { name: "send more" }));
      state.run = { id: "run", status: "completed", cells: [] };
      expect(
        await screen.findByText("Could not save your answers.", {}, { timeout: 3000 }),
      ).toBeTruthy();
      expect(screen.getByText(/^Setup context is unavailable\./)).toBeTruthy();
      const saves = () =>
        fetch.mock.calls.filter(([url]) => url === "/api/semantic-draft/setup").length;
      const before = saves();
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(saves()).toBe(before);
      expect(send).not.toHaveBeenCalled();
      failing = false;
      await user.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(screen.queryByText(/^Setup context is unavailable\./)).toBeNull());
      await user.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    });

    it("offers to resume a cancelled analysis instead of a dead end", async () => {
      const user = userEvent.setup();
      const posts: unknown[] = [];
      const { state } = routes({
        runPost: (body) => {
          posts.push(body);
          state.run = { id: "run", status: "running", cells: [] };
          return new Response(JSON.stringify({ run: state.run, revision: 2 }), { status: 202 });
        },
      });
      state.run = {
        id: "run",
        status: "cancelled",
        cells: [{ id: "grain:invoices", check: "grain", table: "invoices", status: "observed" }],
      };
      render(
        <Harness
          send={vi.fn().mockResolvedValue(true)}
          initial={
            {
              ...baseState,
              onboardingIssues: [],
              setupAnswers: {
                description: "We sell invoicing software.",
                audiences: [],
                tables: ["invoices"],
                priorityMetrics: "",
                anchor: { metric: "", value: "", period: "", source: "" },
              },
            } as unknown as DraftState
          }
        />,
      );
      await user.click(await screen.findByRole("button", { name: "Resume analysis" }));
      await waitFor(() =>
        expect(posts).toContainEqual({ action: "resume", revision: 2, runId: "run" }),
      );
    });

    it("analyses again when a schema re-read wiped the last analysis", async () => {
      const { state } = routes();
      state.run = { id: "run", status: "completed", stale: true, cells: [] };
      const send = vi.fn().mockResolvedValue(true);
      render(
        <Harness
          send={send}
          initial={
            {
              ...baseState,
              onboardingIssues: [],
              setupAnswers: {
                description: "We sell invoicing software.",
                audiences: [],
                tables: ["invoices"],
                priorityMetrics: "",
                anchor: { metric: "", value: "", period: "", source: "" },
              },
            } as unknown as DraftState
          }
        />,
      );
      expect(await screen.findByText(/re-read since the last analysis/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Analyse 1 table" })).toBeTruthy();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(send).not.toHaveBeenCalled();
    });
  });
});
