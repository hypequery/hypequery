// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DraftConsumerImpact } from "./draft-consumer-impact";
import type { DraftReview } from "@/lib/deployments/draft-review";
const review = {
  draftId: "draft",
  releaseIdentity: "release",
  expectedRevision: "revision",
} as DraftReview;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("keeps history failure optional and retries only on request", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ error: "History unavailable" }, { status: 503 }),
  );
  vi.stubGlobal("fetch", fetcher);
  render(<DraftConsumerImpact review={review} />);
  expect((await screen.findByText(/You can still review and publish/)).textContent).toContain(
    "You can still review and publish",
  );
  expect(fetcher).toHaveBeenCalledOnce();
  expect(String(fetcher.mock.calls[0]?.[0])).toContain(
    "publishedRevision=revision&releaseIdentity=release",
  );
  await userEvent.setup().click(screen.getByRole("button", { name: "Retry usage history" }));
  await screen.findByText(/History unavailable/);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("cancels a pending history read when leaving the reviewed model", () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Promise(() => {}));
  vi.stubGlobal("fetch", fetcher);
  const view = render(<DraftConsumerImpact review={review} />);
  const signal = fetcher.mock.calls[0]![1]!.signal!;
  view.unmount();
  expect(signal.aborted).toBe(true);
});
it("does not read history before the first publication", () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const { container } = render(
    <DraftConsumerImpact review={{ ...review, expectedRevision: null }} />,
  );
  // Nobody uses a first publication yet: nothing to say.
  expect(container.innerHTML).toBe("");
  expect(fetcher).not.toHaveBeenCalled();
});
it("shows nothing when no recorded request used a changed item", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ impact: { requests: 0, callers: [], unknownRequests: 0, fields: [] } }),
  );
  vi.stubGlobal("fetch", fetcher);
  const { container } = render(<DraftConsumerImpact review={review} />);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(container.innerHTML).toBe("");
});
