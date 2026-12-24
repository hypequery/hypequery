// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UNREACHABLE } from "@/lib/client/fetch";
import { ChatSidebar } from "./chat-sidebar";
import type { ThreadListItem } from "./chat-thread-row";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode; href: string }) => (
    <a {...props}>{children}</a>
  ),
}));

const thread = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Revenue",
  lastActivityAt: new Date().toISOString(),
  handoffDraft: null,
};

function mockFetch(
  patch: () => Promise<Response>,
  remove: () => Promise<Response> = async () => Response.json({ deleted: true }),
) {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "PATCH"
      ? patch()
      : init?.method === "DELETE"
        ? remove()
        : Response.json({ threads: [thread] }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const patches = (fetchMock: ReturnType<typeof mockFetch>) =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");

function renderSidebar(initialThreads?: ThreadListItem[]) {
  render(
    <TooltipProvider>
      <ChatSidebar
        activeId={null}
        refreshKey={0}
        initialThreads={initialThreads}
        onSelect={() => {}}
        onNew={() => {}}
        onDeletedActive={() => {}}
      />
    </TooltipProvider>,
  );
}

async function startRename(name: string) {
  await userEvent.click(await screen.findByRole("button", { name: "Options for Revenue" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
  const box = screen.getByLabelText("Chat name");
  await userEvent.clear(box);
  await userEvent.type(box, name);
  return box;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a chat's row in the sidebar", () => {
  it("saves a rename once, though Enter also blurs the box", async () => {
    const fetchMock = mockFetch(async () => Response.json({ thread }));
    renderSidebar();
    await startRename("Margins{Enter}");
    await waitFor(() => expect(patches(fetchMock)).toHaveLength(1));
    expect(screen.queryByLabelText("Chat name")).toBeNull();
  });

  it("shows the chat's own title after a refused rename, and clears the error on the next try", async () => {
    mockFetch(async () => Response.json({ error: "Chat not found." }, { status: 404 }));
    renderSidebar();
    await startRename("Margins{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("Chat not found.");
    expect(screen.getByText("Revenue")).toBeTruthy();
    const box = await startRename("Other");
    expect(screen.queryByRole("alert")).toBeNull();
    expect((box as HTMLInputElement).value).toBe("Other");
  });

  it("says so when the rename can't reach the server", async () => {
    mockFetch(async () => {
      throw new TypeError("Failed to fetch");
    });
    renderSidebar();
    await startRename("Margins{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe(UNREACHABLE);
  });

  it("says so when an unpin is refused without a reason", async () => {
    mockFetch(async () => new Response("", { status: 502 }));
    renderSidebar([{ ...thread, pinnedAt: thread.lastActivityAt }]);
    await userEvent.click(await screen.findByRole("button", { name: "Options for Revenue" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Could not unpin this chat.");
  });
});

describe("deleting a chat", () => {
  it("keeps the dialog open with the server's reason when the delete fails", async () => {
    const fetchMock = mockFetch(
      async () => Response.json({ thread }),
      async () => Response.json({ error: "Chat not found." }, { status: 404 }),
    );
    // The page's list shows at once and isn't fetched again.
    renderSidebar([thread]);
    await userEvent.click(await screen.findByRole("button", { name: "Options for Revenue" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete chat" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("Chat not found.");
    expect(fetchMock.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual(["DELETE"]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Revenue")).toBeTruthy();
  });
});
