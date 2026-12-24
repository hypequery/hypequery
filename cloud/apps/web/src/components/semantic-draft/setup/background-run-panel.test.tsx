// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { BackgroundRunPanel } from "./background-run-panel";

function model() {
  return {
    state: { deploymentDraftId: "draft-id", revision: 7 },
    reload: vi.fn(async () => {}),
    busy: false,
    checking: false,
    readOnly: false,
  } as unknown as DraftWorkingCopy;
}
const endpoint = "/api/semantic-draft/runs?draft=draft-id";
const run = {
  id: "run-1",
  status: "paused",
  updatedAt: "2026-10-26T00:00:00Z",
  coverage: { total: 3, finished: 2, passed: 0, findings: 0, observed: 1, skipped: 1 },
  cells: [
    {
      id: "history:model",
      check: "history",
      status: "skipped",
      attempts: 1,
      reason: "Query history is not opted in.",
    },
    {
      id: "semantics:orders",
      check: "semantics",
      table: "orders",
      status: "observed",
      attempts: 1,
    },
    { id: "grain:orders", check: "grain", table: "orders", status: "pending", attempts: 0 },
  ],
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("background onboarding controls", () => {
  it("starts server work with the selected draft and exact revision", async () => {
    const fetch = vi.fn(async (_url: string, options?: RequestInit) =>
      Response.json(
        options?.method === "POST"
          ? { run, revision: 7 }
          : { run: null, revision: 7, canManage: true },
      ),
    );
    vi.stubGlobal("fetch", fetch);
    render(<BackgroundRunPanel model={model()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Start checks" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        endpoint,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "start", revision: 7 }),
        }),
      ),
    );
  });
  it("starts a fresh run after completed checks", async () => {
    const fetch = vi.fn(async () =>
      Response.json({ run: { ...run, status: "completed" }, revision: 7, canManage: true }),
    );
    vi.stubGlobal("fetch", fetch);
    render(<BackgroundRunPanel model={model()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Run checks again" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        endpoint,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "start", revision: 7, runId: "run-1" }),
        }),
      ),
    );
    expect(screen.queryByRole("button", { name: "Resume checks" })).toBeNull();
  });
  it("resumes a cancelled run, keeping its finished checks, or rechecks all", async () => {
    const fetch = vi.fn(async () =>
      Response.json({ run: { ...run, status: "cancelled" }, revision: 7, canManage: true }),
    );
    vi.stubGlobal("fetch", fetch);
    render(<BackgroundRunPanel model={model()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Resume checks" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        endpoint,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "resume", revision: 7, runId: "run-1" }),
        }),
      ),
    );
    expect(screen.getByRole("button", { name: "Recheck all" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run checks again" })).toBeNull();
  });
  it("offers a fresh recheck alongside resuming a paused run", async () => {
    const fetch = vi.fn(async () => Response.json({ run, revision: 7, canManage: true }));
    vi.stubGlobal("fetch", fetch);
    render(<BackgroundRunPanel model={model()} />);
    await screen.findByRole("button", { name: "Resume checks" });
    fireEvent.click(screen.getByRole("button", { name: "Recheck all" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        endpoint,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "start", revision: 7, runId: "run-1" }),
        }),
      ),
    );
  });
  it("keeps observations and skips distinct from passing verification", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ run, revision: 7, canManage: true })),
    );
    render(<BackgroundRunPanel model={model()} />);
    expect(
      await screen.findByText("0 passed · 0 findings · 1 observations · 1 skipped"),
    ).toBeTruthy();
    expect(screen.getByText("Query history is not opted in.")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("value")).toBe("2");
    expect(screen.getByRole("button", { name: "Resume checks" })).toBeTruthy();
  });
  it("requires explicit loading of newer results and protects local edits", async () => {
    const source = model();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ run, revision: 8, canManage: true })),
    );
    const view = render(<BackgroundRunPanel model={source} blocked />);
    const load = await screen.findByRole("button", { name: "Load check results" });
    expect((load as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Resume checks" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(source.reload).not.toHaveBeenCalled();
    view.rerender(<BackgroundRunPanel model={source} />);
    fireEvent.click(screen.getByRole("button", { name: "Load check results" }));
    expect(source.reload).toHaveBeenCalledOnce();
  });
  it("lets cancellation use the latest checkpoint revision", async () => {
    const active = { ...run, status: "running" };
    const fetch = vi.fn(async () => Response.json({ run: active, revision: 8, canManage: true }));
    vi.stubGlobal("fetch", fetch);
    render(<BackgroundRunPanel model={model()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel checks" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        endpoint,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "cancel", revision: 8, runId: "run-1" }),
        }),
      ),
    );
  });
  it("retains action conflicts after refreshing persisted progress", async () => {
    const fetch = vi.fn(async (_url: string, options?: RequestInit) =>
      options?.method === "POST"
        ? Response.json({ error: "The draft changed. Reload and try again." }, { status: 409 })
        : Response.json({ run, revision: 7, canManage: true }),
    );
    vi.stubGlobal("fetch", fetch);
    render(<BackgroundRunPanel model={model()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Resume checks" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(screen.getByRole("alert").textContent).toContain("The draft changed.");
    expect(fetch).toHaveBeenCalledWith(
      endpoint,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ action: "resume", revision: 7, runId: "run-1" }),
      }),
    );
  });
  it("hides mutation controls from viewers and retries a failed status poll on its own", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: "Progress unavailable" }, { status: 503 }))
      .mockResolvedValue(Response.json({ run, revision: 7, canManage: false }));
    vi.stubGlobal("fetch", fetch);
    render(<BackgroundRunPanel model={model()} />);
    // One failed poll neither freezes the panel nor shows an error: it is retried.
    expect(
      await screen.findByText(
        "A project editor can start or resume these checks.",
        {},
        { timeout: 3000 },
      ),
    ).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Resume checks" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("keeps following a running run after a failed poll", async () => {
    const active = { ...run, status: "running" };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ run: active, revision: 7, canManage: true }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(
        Response.json({ run: { ...run, status: "completed" }, revision: 7, canManage: true }),
      );
    vi.stubGlobal("fetch", fetch);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<BackgroundRunPanel model={model()} />);
      await screen.findByText(/running · 2 of 3 checks finished/);
      await vi.advanceTimersByTimeAsync(3_000); // next poll fails
      await vi.advanceTimersByTimeAsync(1_000); // retried
      expect(await screen.findByText(/completed · 2 of 3 checks finished/)).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
