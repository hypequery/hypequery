// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UNREACHABLE } from "@/lib/client/fetch";
import { onDraftsChanged } from "@/lib/client/drafts-refresh";
import type { DraftSummary } from "@/lib/deployments/drafts";
import { DeleteDialog, RenameDialog } from "./draft-management-dialogs";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const draft = { id: "d1", name: "pricing" } as DraftSummary;

it("unlocks Rename and says why when the request can't be sent", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
  );
  const onDone = vi.fn();
  const user = userEvent.setup();
  render(<RenameDialog draft={draft} onClose={() => {}} onDone={onDone} />);
  await user.click(screen.getByRole("button", { name: "Rename" }));
  expect((await screen.findByRole("alert")).textContent).toContain(UNREACHABLE);
  expect((screen.getByRole("button", { name: "Rename" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
  expect(onDone).not.toHaveBeenCalled();
});

it("shows the server's reason for a refused delete, and forgets it once closed", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: "Draft is publishing." }, { status: 409 })),
  );
  const user = userEvent.setup();
  const view = render(<DeleteDialog draft={draft} onClose={() => {}} onDone={() => {}} />);
  await user.click(screen.getByRole("button", { name: "Delete" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Draft is publishing.");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  view.rerender(
    <DeleteDialog draft={{ ...draft, id: "d2" }} onClose={() => {}} onDone={() => {}} />,
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

it("tells the header's draft list about a rename and a delete", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ deleted: true })),
  );
  const changed = vi.fn();
  const stop = onDraftsChanged(changed);
  const user = userEvent.setup();
  render(<RenameDialog draft={draft} onClose={() => {}} onDone={() => {}} />);
  await user.click(screen.getByRole("button", { name: "Rename" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  cleanup();
  render(<DeleteDialog draft={draft} onClose={() => {}} onDone={() => {}} />);
  await user.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  stop();
});
