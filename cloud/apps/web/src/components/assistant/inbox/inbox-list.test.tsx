// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { InboxItem } from "@/lib/assistant/inbox-items";
import { INBOX_CHANGED } from "./inbox-events";
import { InboxAccessNotice, InboxList } from "./inbox-list";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));

const DRAFT = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const at = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
const item = (over: Partial<InboxItem>): InboxItem => ({
  source: "feedback",
  id: "f1",
  kind: "flag",
  number: 12,
  thumbsDown: false,
  from: "Ana",
  createdAt: at,
  title: "Revenue by region",
  question: "What was revenue by region last month?",
  step: null,
  words: "Should be net of refunds.",
  cause: null,
  fix: null,
  draftSeed: "Flag #12 on “Revenue by region”. “Should be net of refunds.”",
  status: "open",
  draft: null,
  releasedIn: null,
  closedAt: null,
  closedBy: null,
  trace: null,
  change: null,
  answer: true,
  ...over,
});

const flag = item({});
const request = item({
  source: "request",
  id: "r1",
  kind: "request",
  number: null,
  title: null,
  words: "Churn by plan",
  draftSeed: "Churn by plan",
  from: "Bo",
});
const thumb = item({ id: "f2", number: 13, thumbsDown: true, words: null, draftSeed: null });
const fixProposed = item({
  id: "f4",
  number: 15,
  kind: "correction",
  words: null,
  fix: "Add “GBP” as a synonym of Fare revenue",
  cause: "Glossary missing or ambiguous: GBP isn't defined.",
});
const inDraft = item({
  id: "f3",
  number: 14,
  kind: "correction",
  status: "inDraft",
  draft: { id: DRAFT, name: "fix-revenue" },
  change: "Added “GBP” as a synonym of Fare revenue",
});

function mockFetch(open: InboxItem[], closed: InboxItem[] = [], patchStatus = 200) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/semantic-draft") return Response.json({ deploymentDraftId: DRAFT });
    if (init?.method === "PATCH")
      return Response.json(patchStatus === 200 ? { closed: true } : { error: "Nope." }, {
        status: patchStatus,
      });
    return Response.json({ items: url.includes("status=closed") ? closed : open });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const patchBodies = (fetchMock: ReturnType<typeof mockFetch>) =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method === "PATCH")
    .map(([, init]) => JSON.parse(String(init?.body)));

const renderInbox = (codeManaged = false) =>
  render(
    <TooltipProvider>
      <InboxList codeManaged={codeManaged} />
    </TooltipProvider>,
  );

beforeEach(() => {
  push.mockReset();
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("inbox list", () => {
  it("says what each item is: type, number, question, words or proposal, cause, sender and when", async () => {
    mockFetch([flag, request, thumb, fixProposed]);
    renderInbox();
    const list = await screen.findByRole("list", { name: "Open items" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(rows[0]!.textContent).toContain("Flag #12");
    expect(rows[0]!.textContent).toContain("Revenue by region");
    expect(rows[0]!.textContent).toContain("They asked “What was revenue by region last month?”");
    expect(rows[0]!.textContent).toContain("“Should be net of refunds.”");
    expect(rows[0]!.textContent).toContain("Ana · 2 days ago");
    expect(rows[1]!.textContent).toContain("Request");
    expect(rows[1]!.textContent).toContain("Churn by plan");
    // A bare thumbs-down says so, with the question, so the Editor can open the answer.
    expect(rows[2]!.textContent).toContain("thumbs down");
    expect(rows[2]!.textContent).toContain("No comment");
    expect(
      within(rows[2]!).getByRole("button", { name: "View the answer for Flag #13" }),
    ).toBeTruthy();
    expect(rows[3]!.textContent).toContain("Proposed: Add “GBP” as a synonym of Fare revenue");
    expect(rows[3]!.textContent).toContain("Cause: Glossary missing or ambiguous");
    expect(rows[3]!.textContent).not.toContain("No comment");
  });

  it("says so, kindly, when nothing is waiting", async () => {
    mockFetch([]);
    renderInbox();
    const empty = await screen.findByRole("status");
    expect(empty.textContent).toContain("All caught up");
    expect(empty.textContent).toContain("it lands here");
  });

  it("has one primary action per row: Start a draft when there is something to fix, else Close", async () => {
    mockFetch([flag, thumb, inDraft]);
    renderInbox();
    const rows = within(await screen.findByRole("list", { name: "Open items" })).getAllByRole(
      "listitem",
    );
    expect(within(rows[0]!).getByRole("button", { name: "Start a draft" })).toBeTruthy();
    expect(within(rows[1]!).getByRole("button", { name: "Close Flag #13" })).toBeTruthy();
    expect(within(rows[1]!).queryByRole("button", { name: "Start a draft" })).toBeNull();
    // Already in a draft: Close, with Open draft in the menu.
    expect(within(rows[2]!).getByRole("button", { name: "Close Correction #14" })).toBeTruthy();
    expect(rows[2]!.textContent).toContain("In draft fix-revenue");
    expect(rows[2]!.textContent).toContain(
      "In the draft: Added “GBP” as a synonym of Fare revenue",
    );
    expect(
      within(rows[2]!)
        .getAllByRole("link", { name: "In draft fix-revenue" })
        .every((link) => link.getAttribute("href") === `/chat?draft=${DRAFT}`),
    ).toBe(true);
    await userEvent.click(
      within(rows[2]!).getByRole("button", { name: "Options for Correction #14" }),
    );
    expect(screen.getByRole("menuitem", { name: "Open draft" }).getAttribute("href")).toBe(
      `/chat?draft=${DRAFT}`,
    );
  });

  it("Start a draft opens a draft, puts the feedback in it and hands its text on", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetch([flag]);
    const changed = vi.fn();
    window.addEventListener(INBOX_CHANGED, changed);
    renderInbox();
    await user.click(await screen.findByRole("button", { name: "Start a draft" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/chat?draft=${DRAFT}`));
    expect(patchBodies(fetchMock)).toEqual([
      { source: "feedback", id: "f1", action: "drafted", draftId: DRAFT },
    ]);
    expect(JSON.parse(window.sessionStorage.getItem("hypequery:chat-handoff")!)).toEqual({
      draftId: DRAFT,
      message: flag.draftSeed,
      started: true,
    });
    expect(changed).toHaveBeenCalled();
    window.removeEventListener(INBOX_CHANGED, changed);
  });

  it("Start a draft on a request closes it as drafted, as the request card did", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetch([request]);
    renderInbox();
    await user.click(await screen.findByRole("button", { name: "Start a draft" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/chat?draft=${DRAFT}`));
    expect(patchBodies(fetchMock)).toEqual([{ source: "request", id: "r1", action: "drafted" }]);
  });

  it("closes with a reply: the answer is right, won't change; done, won't do", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetch([thumb, flag, request]);
    renderInbox();
    await user.click(await screen.findByRole("button", { name: "Close Flag #13" }));
    await user.click(screen.getByRole("menuitem", { name: "The answer is right" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Close Flag #13" })).toBeNull(),
    );
    // With Start a draft as the primary, the replies are in the menu.
    await user.click(screen.getByRole("button", { name: "Options for Flag #12" }));
    await user.click(screen.getByRole("menuitem", { name: "Close: won't change" }));
    await user.click(await screen.findByRole("button", { name: "Options for Request" }));
    await user.click(screen.getByRole("menuitem", { name: "Close: won't do" }));
    await waitFor(() => expect(screen.queryByText("Churn by plan")).toBeNull());
    expect(patchBodies(fetchMock)).toEqual([
      { source: "feedback", id: "f2", action: "noChange" },
      { source: "feedback", id: "f1", action: "dismissed" },
      { source: "request", id: "r1", action: "dismissed" },
    ]);
    expect(push).not.toHaveBeenCalled();
  });

  it("forgets a failed load once the other list or a retry loads", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetch([flag]);
    fetchMock.mockResolvedValueOnce(Response.json({ error: "Not now." }, { status: 503 }));
    renderInbox();
    expect((await screen.findByRole("alert")).textContent).toContain("Not now.");
    await user.click(screen.getByRole("tab", { name: "Closed" }));
    await screen.findByText("Nothing closed yet.");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Open" }));
    await screen.findByRole("list", { name: "Open items" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("loads the answer again after a failure", async () => {
    const user = userEvent.setup();
    mockFetch([flag]);
    renderInbox();
    const view = await screen.findByRole("button", { name: "View the answer for Flag #12" });
    const failing = vi.fn(async () => Response.json({ error: "Gone." }, { status: 404 }));
    vi.stubGlobal("fetch", failing);
    await user.click(view);
    expect((await screen.findByRole("alert")).textContent).toContain("Gone.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(failing).toHaveBeenCalledTimes(2));
  });

  it("keeps the item and says why when closing fails", async () => {
    const user = userEvent.setup();
    mockFetch([thumb], [], 500);
    renderInbox();
    await user.click(await screen.findByRole("button", { name: "Close Flag #13" }));
    await user.click(screen.getByRole("menuitem", { name: "Won't change" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Nope.");
    expect(screen.getAllByText(/thumbs down/i).length).toBeGreaterThan(0);
  });

  it("shows the closed history: the reply, who sent it, and the same detail", async () => {
    const user = userEvent.setup();
    mockFetch(
      [],
      [
        item({ status: "released", releasedIn: 15, closedAt: at }),
        item({ id: "f9", number: 9, status: "noChange", closedBy: "Dev", closedAt: at }),
        item({
          id: "r2",
          source: "request",
          kind: "request",
          number: null,
          title: null,
          question: null,
          words: "ARR",
          status: "dismissed",
          closedBy: "Dev",
          closedAt: at,
        }),
        item({
          id: "r3",
          source: "request",
          kind: "request",
          number: null,
          title: null,
          question: null,
          words: "NRR",
          status: "drafted",
          closedBy: "Dev",
          closedAt: at,
        }),
      ],
    );
    renderInbox();
    await screen.findByText(/All caught up/);
    await user.click(screen.getByRole("tab", { name: "Closed" }));
    const rows = within(await screen.findByRole("list", { name: "Closed items" })).getAllByRole(
      "listitem",
    );
    expect(rows[0]!.textContent).toContain("Fixed and published");
    expect(rows[0]!.textContent).toContain("They asked “What was revenue by region last month?”");
    expect(rows[0]!.textContent).toContain("“Should be net of refunds.”");
    expect(rows[1]!.textContent).toContain("The answer is right by Dev");
    expect(rows[2]!.textContent).toContain("Won't do by Dev");
    expect(rows[3]!.textContent).toContain("Done by Dev");
    expect(screen.queryByRole("button", { name: /Start a draft|Close/ })).toBeNull();
  });

  it("opens the answer an item is about, read-only, with its question", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetch([flag]);
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith("/api/assistant/inbox/answer")
        ? Response.json({
            question: "What was revenue?",
            answer: {
              answerId: "a1",
              title: "Revenue",
              dataset: "orders",
              query: {},
              chart: { type: "bar" },
            },
          })
        : Response.json({ items: [flag] }),
    );
    renderInbox();
    await user.click(await screen.findByRole("button", { name: "View the answer for Flag #12" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/assistant/inbox/answer?id=f1",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(await screen.findByText(/What was revenue\?/)).toBeTruthy();
  });

  it("on a code-managed project closes instead of drafting, with Copy as text in the menu", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const fetchMock = mockFetch([flag, request]);
    renderInbox(true);
    await screen.findByRole("list", { name: "Open items" });
    expect(screen.queryByRole("button", { name: "Start a draft" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Options for Flag #12" }));
    await user.click(screen.getByRole("menuitem", { name: "Copy as text" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("Flag #12: Revenue by region"));
    expect(String(writeText.mock.calls[0]![0])).toContain(
      "They asked: “What was revenue by region last month?”",
    );
    await user.click(screen.getByRole("button", { name: "Close Request" }));
    await user.click(screen.getByRole("menuitem", { name: "Done" }));
    await waitFor(() =>
      expect(patchBodies(fetchMock)).toEqual([{ source: "request", id: "r1", action: "drafted" }]),
    );
  });
});

describe("the Inbox for other roles", () => {
  it("says the Inbox is for Developers and Admins who maintain the data model", () => {
    render(<InboxAccessNotice />);
    expect(screen.getByText(/The Inbox is for Developers and Admins/).textContent).toContain(
      "maintain the data model",
    );
  });
});
