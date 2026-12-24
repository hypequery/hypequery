// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("./draft-review-comparison", () => ({
  DraftReviewComparison: () => <p>Semantic changes</p>,
}));
import { DraftPublishReview } from "./draft-publish-review";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("leaves publication enabled when optional history cannot load", async () => {
  const fetcher = vi.fn<typeof fetch>(async (url) =>
    String(url).includes("/review")
      ? Response.json({
          review: {
            draftId: "draft",
            name: "Sales fix",
            releaseIdentity: "release",
            expectedRevision: "revision",
            canPublish: true,
            nextVersion: "v2",
            publishedVersion: "v1",
            diff: { breaking: false },
          },
        })
      : Response.json({ error: "History unavailable" }, { status: 503 }),
  );
  vi.stubGlobal("fetch", fetcher);
  render(<DraftPublishReview draftId="draft" />);
  await screen.findByText(/History unavailable/);
  const button = screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  await userEvent.setup().click(button);
  await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
  expect(screen.getByRole("heading", { name: "Publish these changes?" })).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
