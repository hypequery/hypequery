// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TraceData } from "./trace-data";

const mocks = vi.hoisted(() => ({ data: null as TraceData | null, loading: false }));
vi.mock("./trace-data", () => ({
  useTrace: () => ({ data: mocks.data, error: null, loading: mocks.loading }),
}));
/** The assistant's requests, and whether Undo's fails to reach the server. */
const fetches = vi.hoisted(() => ({
  calls: [] as { path: string; body: unknown }[],
  undoOffline: false,
}));
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const toasts = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  custom: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: toasts }));
/** The member's drafts (`GET /api/drafts`) and the ones created (`POST`). */
const drafts = vi.hoisted(() => ({
  list: [] as { id: string; name: string; source: string; updatedAt?: string }[],
  created: [] as unknown[],
}));
vi.stubGlobal("fetch", async (url: string, init: { method?: string; body?: string } = {}) => {
  const body = JSON.parse(init.body ?? "{}") as { name: string; draftId: string };
  if (url.startsWith("/api/assistant/")) {
    if (url.endsWith("/undo") && fetches.undoOffline) throw new TypeError("Failed to fetch");
    fetches.calls.push({ path: url, body });
    if (url.endsWith("/fixes"))
      return Response.json({
        draftId: body.draftId,
        draftName: "fix-revenue",
        applied: true,
        revision: 5,
      });
    if (url.endsWith("/preview"))
      return Response.json({ preview: { before: 1240000, after: 1110000 } });
    return Response.json({ ok: true });
  }
  if (init.method === "POST") {
    drafts.created.push(body.name);
    return Response.json({ draft: { id: "draft-new", name: body.name } });
  }
  return Response.json({ drafts: drafts.list });
});
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import { correctionsFor } from "./correction-options";
import { TraceView } from "./trace-view";

const event = (seq: number, kind: string, body: Record<string, unknown>, answerId?: string) => ({
  seq,
  kind,
  answerId: answerId ?? null,
  actorId: null,
  body,
  at: "2026-11-22T14:02:00.000Z",
});

function trace(editor: boolean): TraceData {
  return {
    editor,
    reading: {
      summary: "orders · 2 queries",
      question: "What was our revenue by region?",
      dataset: "orders",
      alsoRead: { businessContext: true, earlierTurns: 2 },
      parts: [
        {
          id: "measure:gross_revenue",
          kind: "measure",
          label: "Gross revenue",
          phrase: "revenue",
          state: "two-readings",
          labelText: "Two readings",
          origin: "defined",
          confidence: "medium",
          field: "orders.gross_revenue",
          checks: [
            { source: "glossary", found: false },
            { source: "field", found: true, detail: "synonym “revenue” on orders.gross_revenue" },
          ],
          matched: "synonym “revenue” on orders.gross_revenue",
          reason: "gross is the only field named revenue",
          measureConfidence: "medium",
          verified: "correction",
          correction: 12,
          alternatives: [
            {
              id: "field:orders.net_revenue",
              label: "Net revenue",
              detail: "orders.net_revenue",
              score: 48,
            },
          ],
          ...(editor ? { score: 52 } : {}),
        },
        {
          id: "filter:0",
          kind: "filter",
          label: "Region = EU",
          state: "carried",
          origin: "earlier",
          carriedFrom: 2,
        },
      ],
    },
    record: {
      id: "record-1",
      projectId: "project-1",
      threadId: "thread-1",
      turnIndex: 3,
      surface: "published",
      actorKind: "member",
      actorId: "user-1",
      assistantRequestId: "11111111-2222-4333-8444-555555555555",
      releaseIdentity: "release-abcdef123456",
      activationRevision: "rev-1",
      draftId: null,
      context: { model: "claude-opus-5-5" },
      outcome: "answered",
      errorCode: null,
      inputTokens: 1200,
      outputTokens: 80,
      creditMicros: 21000,
      durationMs: 4200,
      startedAt: "2026-11-22T14:02:00.000Z",
      completedAt: "2026-11-22T14:02:04.000Z",
      events: [
        event(1, "query.attempt", {
          toolUseId: "toolu_0",
          attempt: 1,
          display: "answer",
          dataset: "orders",
          outcome: "refused",
          code: "HQ_UNKNOWN_FIELD",
          message: "Unknown measure revenue.",
        }),
        event(2, "query.attempt", {
          toolUseId: "toolu_1",
          attempt: 2,
          display: "answer",
          dataset: "orders",
          outcome: "ok",
          retryOf: "toolu_0",
        }),
        event(
          3,
          "query.result",
          {
            toolUseId: "toolu_1",
            display: "answer",
            dataset: "orders",
            rowCount: 25,
            truncated: true,
          },
          "toolu_1",
        ),
        event(
          4,
          "answer",
          { answerId: "toolu_1", title: "Revenue by region", dataset: "orders" },
          "toolu_1",
        ),
      ],
    },
  };
}

afterEach(() => {
  cleanup();
  mocks.data = null;
  mocks.loading = false;
  fetches.calls = [];
  fetches.undoOffline = false;
  drafts.list = [];
  drafts.created = [];
  toasts.success.mockReset();
  toasts.error.mockReset();
  window.localStorage.clear();
});

describe("the Explain panel", () => {
  it("uses a title skeleton while the explanation is loading", () => {
    mocks.loading = true;
    render(<TraceView answerId="toolu_1" />);
    expect(screen.getByLabelText("Loading the explanation")).toBeTruthy();
  });

  it("reads question, steps, outcome for the first part", () => {
    mocks.data = trace(true);
    render(<TraceView answerId="toolu_1" />);
    expect(screen.getByRole("heading", { name: "Revenue by region" })).toBeTruthy();
    expect(screen.getByText("revenue", { selector: "mark" })).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Gross revenueDefined · Verified",
      "Region = EUFrom earlier",
    ]);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(
      screen.getByText("Field synonyms: synonym “revenue” on orders.gross_revenue"),
    ).toBeTruthy();
    expect(screen.getByText("Glossary: none")).toBeTruthy();
    expect(screen.getAllByText("Defined · Verified")[0]!.getAttribute("title")).toMatch(
      /^From correction #12\./,
    );
    // Two readings outranks the score's own badge; Editors see the score on hover.
    expect(screen.getByText("Two readings").getAttribute("title")).toBe("Match score 52");
    expect(screen.getByText(/Why: “gross is the only field named revenue”/)).toBeTruthy();
    expect(screen.getByText(/25 rows · 2 queries · first rows only/)).toBeTruthy();
    expect(screen.getByText(/your business context, 2 earlier questions/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open in Logs" }).getAttribute("href")).toBe(
      "/logs?q=11111111-2222-4333-8444-555555555555&range=365d&source=cloud-chat",
    );
  });

  it("selects a part from its tab, and scrolls to the turn a carried part came from", () => {
    mocks.data = trace(true);
    const onSelect = vi.fn();
    const turn = document.createElement("div");
    turn.id = "turn-2";
    turn.scrollIntoView = vi.fn();
    document.body.append(turn);
    const { rerender } = render(<TraceView answerId="toolu_1" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("tab", { name: /Region = EU/ }));
    expect(onSelect).toHaveBeenCalledWith("filter:0");
    rerender(<TraceView answerId="toolu_1" selected="filter:0" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "From turn 3" }));
    expect(turn.scrollIntoView).toHaveBeenCalled();
    turn.remove();
  });

  it("saves a glossary entry into the member's draft without leaving, and says so", async () => {
    drafts.list = [{ id: "draft-1", name: "fix-revenue", source: "chat" }];
    mocks.data = trace(true);
    render(<TraceView answerId="toolu_1" onReanswer={vi.fn()} />);
    fireEvent.click(screen.getAllByRole("button", { name: /Correct/ })[0]!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add “revenue” to the glossary" }));
    fireEvent.change(screen.getByLabelText("What it means"), {
      target: { value: "Paid orders, after refunds" },
    });
    // The member's draft is chosen once the list arrives.
    expect((await screen.findAllByText("fix-revenue")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    // One next step on the card; the rest in its menu.
    expect(await screen.findByRole("button", { name: "Re-answer with this" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Review and publish" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More for this correction" }));
    expect(await screen.findByRole("menuitem", { name: "Undo" })).toBeTruthy();
    // Open draft lands on the glossary in that draft, to edit it there.
    fireEvent.click(screen.getByRole("menuitem", { name: "Open draft" }));
    expect(router.push).toHaveBeenLastCalledWith(
      "/datasets?draft=draft-1&view=documents&doc=glossary",
    );
    fireEvent.click(screen.getByRole("button", { name: "More for this correction" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Review and publish" }));
    expect(router.push).toHaveBeenLastCalledWith("/datasets/review?draft=draft-1");
    expect(fetches.calls[0]).toEqual({
      path: "/api/assistant/fixes",
      body: {
        answerId: "toolu_1",
        partId: "measure:gross_revenue",
        cause: "glossary-missing",
        draftId: "draft-1",
        fix: {
          target: "glossary",
          term: "revenue",
          meaning: "Paid orders, after refunds",
          field: "orders.gross_revenue",
        },
      },
    });
    // Our own toast layout, with Undo and Open draft on a row of their own.
    expect(toasts.custom).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("1.11M")).toBeTruthy();
  });

  it("beside a draft: saves into that draft, reloads it, and Open draft stays there", async () => {
    // Another draft is newer and was used last; the one the trace sits beside still wins.
    drafts.list = [
      { id: "draft-other", name: "newer-one", source: "chat", updatedAt: "2026-11-27T10:00:00Z" },
      { id: "draft-1", name: "fix-revenue", source: "chat", updatedAt: "2026-11-01T10:00:00Z" },
    ];
    window.localStorage.setItem("hypequery:correction-draft", "draft-other");
    router.push.mockClear();
    const beside = { draftId: "draft-1", onChanged: vi.fn(), onOpen: vi.fn() };
    mocks.data = trace(true);
    render(<TraceView answerId="toolu_1" onReanswer={vi.fn()} draft={beside} />);
    fireEvent.click(screen.getAllByRole("button", { name: /Correct/ })[0]!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add “revenue” to the glossary" }));
    fireEvent.change(screen.getByLabelText("What it means"), {
      target: { value: "Paid orders, after refunds" },
    });
    expect((await screen.findByText(/Saving to this draft/)).textContent).toContain("fix-revenue");
    expect(screen.queryByLabelText("Save to")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("button", { name: "Re-answer with this" })).toBeTruthy();
    expect((fetches.calls[0]!.body as { draftId: string }).draftId).toBe("draft-1");
    // The draft's working copy reloads, so the editor shows the correction.
    expect(beside.onChanged).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "More for this correction" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open draft" }));
    expect(beside.onOpen).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
    // Taking it back out reloads the draft again.
    fireEvent.click(screen.getByRole("button", { name: "More for this correction" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Undo" }));
    await waitFor(() => expect(beside.onChanged).toHaveBeenCalledTimes(2));
  });

  it("asks for a name before saving into a new draft, and never makes one up", async () => {
    mocks.data = trace(true);
    render(<TraceView answerId="toolu_1" />);
    fireEvent.click(screen.getAllByRole("button", { name: /Correct/ })[0]!);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Add “revenue” as a synonym on a field" }),
    );
    const name = await screen.findByLabelText("New draft name");
    expect((name as HTMLInputElement).value).toBe("");
    // The name is required: without it the form doesn't submit.
    expect((name as HTMLInputElement).required).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(drafts.created).toEqual([]);
    expect(fetches.calls).toEqual([]);
    fireEvent.change(name, { target: { value: "plan-synonyms" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    // Without re-answering here, the next step is to review and publish.
    expect(await screen.findByRole("link", { name: "Review and publish" })).toBeTruthy();
    expect(drafts.created).toEqual(["plan-synonyms"]);
    expect(fetches.calls[0]?.body).toMatchObject({ draftId: "draft-new" });
  });

  it("sends an Analyst's correction to the team", async () => {
    mocks.data = trace(false);
    render(<TraceView answerId="toolu_1" />);
    fireEvent.click(screen.getAllByRole("button", { name: /Correct/ })[0]!);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Add “revenue” as a synonym on a field" }),
    );
    // An Analyst has no draft to pick, and is told what the team will see.
    expect(screen.queryByLabelText("Save to")).toBeNull();
    expect(
      screen.getByText("Your question and this answer will be sent to your team."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send to your team" }));
    await vi.waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith("Sent to your team", expect.anything()),
    );
    expect(fetches.calls[0]?.path).toBe("/api/assistant/corrections");
  });

  it("re-answers with another reading", () => {
    mocks.data = trace(true);
    const onReanswer = vi.fn();
    render(<TraceView answerId="toolu_1" onReanswer={onReanswer} />);
    fireEvent.click(screen.getByRole("button", { name: "Use this instead" }));
    expect(onReanswer).toHaveBeenCalledWith(
      expect.stringContaining("use “Net revenue” instead of “Gross revenue”"),
      "Re-answer with Net revenue",
    );
  });

  it("corrects a part once: the glossary, a synonym or a new measure", async () => {
    mocks.data = trace(true);
    render(<TraceView answerId="toolu_1" />);
    const menus = screen.getAllByRole("button", { name: /Correct/ });
    expect(menus).toHaveLength(1);
    fireEvent.click(menus[0]!);
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Add “revenue” to the glossary",
      "Add “revenue” as a synonym on a field",
      "Create a new measure",
    ]);
  });

  it("corrects a default with the glossary or a convention, and nothing carried over", () => {
    const base = { id: "x", label: "Plan", state: "assumed", origin: "default" } as const;
    expect(correctionsFor({ ...base, kind: "dimension" }).map((item) => item.kind)).toEqual([
      "glossary",
      "synonym",
    ]);
    expect(correctionsFor({ ...base, kind: "time", label: "All time" })).toEqual([
      { kind: "convention", label: "Set a default in your business context" },
    ]);
    expect(
      correctionsFor({ ...base, kind: "filter", state: "carried", origin: "earlier" }),
    ).toEqual([]);
  });

  it("offers no correction on a part carried from an earlier question", () => {
    mocks.data = trace(false);
    render(<TraceView answerId="toolu_1" selected="filter:0" />);
    expect(screen.queryByRole("button", { name: /Correct/ })).toBeNull();
  });

  it("links back to its chat on its own page", () => {
    mocks.data = trace(false);
    render(<TraceView answerId="toolu_1" backToChat />);
    expect(screen.getByRole("link", { name: "Back to the chat" }).getAttribute("href")).toBe(
      "/chat?thread=thread-1&trace=toolu_1",
    );
  });

  it("says so when Undo can't reach the server, and offers it again", async () => {
    drafts.list = [{ id: "draft-1", name: "fix-revenue", source: "chat" }];
    fetches.undoOffline = true;
    mocks.data = trace(true);
    render(<TraceView answerId="toolu_1" onReanswer={vi.fn()} />);
    fireEvent.click(screen.getAllByRole("button", { name: /Correct/ })[0]!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add “revenue” to the glossary" }));
    fireEvent.change(screen.getByLabelText("What it means"), { target: { value: "Paid orders" } });
    await screen.findAllByText("fix-revenue");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: "More for this correction" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Undo" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "More for this correction" }));
    expect(await screen.findByRole("menuitem", { name: "Undo" })).toBeTruthy();
  });

  it("drops a correction being written when another answer is shown", async () => {
    mocks.data = trace(true);
    const { rerender } = render(<TraceView answerId="toolu_1" />);
    fireEvent.click(screen.getAllByRole("button", { name: /Correct/ })[0]!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add “revenue” to the glossary" }));
    expect(screen.getByRole("form", { name: "Glossary entry" })).toBeTruthy();
    rerender(<TraceView answerId="toolu_2" />);
    expect(screen.queryByRole("form", { name: "Glossary entry" })).toBeNull();
  });
});
