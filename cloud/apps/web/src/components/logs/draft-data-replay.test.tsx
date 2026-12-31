// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DraftDataReplay } from "./draft-data-replay";
const props = { draftId: "draft", publishedRevision: "published", releaseIdentity: "release" };
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("starts only on explicit click and sends model identities without caller claims", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      replay: {
        selected: 1,
        stopped: false,
        results: [
          {
            dataset: "orders",
            outcome: "different",
            published: { status: 200, rows: 3 },
            draft: { status: 200, rows: 2 },
          },
        ],
      },
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  render(<DraftDataReplay {...props} />);
  expect(fetcher).not.toHaveBeenCalled();
  await userEvent.setup().click(screen.getByRole("button", { name: /^Compar/ }));
  await screen.findByText(/Different sampled rows/);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]![0]).toBe("/api/drafts/draft/impact/replay");
  expect(JSON.parse((fetcher.mock.calls[0]![1] as RequestInit).body as string)).toEqual({
    publishedRevision: "published",
    releaseIdentity: "release",
  });
});
it("keeps failures local, permits explicit retry and does not auto-retry", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ error: "Models changed. Reload the report." }, { status: 409 }),
  );
  vi.stubGlobal("fetch", fetcher);
  render(<DraftDataReplay {...props} />);
  await userEvent.setup().click(screen.getByRole("button", { name: /^Compar/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("Reload");
  expect(fetcher).toHaveBeenCalledOnce();
  expect(
    (screen.getByRole("button", { name: /^Compar/ }) as HTMLButtonElement).disabled,
  ).toBe(false);
});
it("cancels in-flight work when the frozen report identity changes", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", fetcher);
  const view = render(<DraftDataReplay key="one" {...props} />);
  await userEvent.setup().click(screen.getByRole("button", { name: /^Compar/ }));
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: /^Compar/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true),
  );
  const signal = (fetcher.mock.calls[0]![1] as RequestInit).signal!;
  view.rerender(<DraftDataReplay key="two" {...props} releaseIdentity="new-release" />);
  expect(signal.aborted).toBe(true);
  expect(screen.getByRole("button", { name: /^Compar/ })).toBeTruthy();
});
it("requires saved staging and explains incomplete comparisons", () => {
  render(<DraftDataReplay {...props} releaseIdentity={null} />);
  expect(screen.queryByRole("button", { name: /^Compar/ })).toBeNull();
  expect(screen.getByText(/Prepare a saved staging/)).toBeTruthy();
});
it("says it could not connect, then compares on a second try", async () => {
  const sample = { rows: 1, status: 200 };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        Response.json({
          replay: {
            selected: 1,
            stopped: false,
            results: [
              {
                dataset: "orders",
                outcome: "same",
                published: sample,
                draft: { rows: null, status: 403 },
              },
            ],
          },
        }),
      ),
  );
  render(<DraftDataReplay {...props} />);
  const compare = () =>
    userEvent.click(screen.getByRole("button", { name: /^Compar/ }));
  await compare();
  expect(await screen.findByText(/Could not connect/)).toBeTruthy();
  await compare();
  expect(await screen.findByText(/Published 1 row \/ Draft HTTP 403/)).toBeTruthy();
  expect(screen.queryByText(/Could not connect/)).toBeNull();
});
