// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks }));
vi.mock("@/components/semantic-draft/review/draft-review-page", () => ({
  DraftReviewPage: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DraftConflictContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/semantic-draft/review/draft-review-comparison", () => ({
  DraftReviewComparison: () => <div>Saved model comparison</div>,
}));
vi.mock("@/components/ui/copyable-code-block", () => ({
  CopyableCodeBlock: ({ code }: { code: string }) => <pre>{code}</pre>,
}));
import { CodeDraftUpdate } from "./code-draft-update";
const review = {
  source: "code",
  name: "revenue",
  stale: true,
  archived: false,
  releaseIdentity: "c".repeat(64),
  baseRevision: "a".repeat(64),
  expectedRevision: "b".repeat(64),
};
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.clearAllMocks();
  fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST" ? Response.json({ draft: {} }) : Response.json({ review }),
  );
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("requires acknowledgment and submits the exact three reviewed identities before returning to review", async () => {
  render(<CodeDraftUpdate draftId="draft-one" />);
  const submit = await screen.findByRole("button", { name: "Use current Production as base" });
  expect(submit.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(submit);
  await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/datasets/review?draft=draft-one"));
  const posted = fetchMock.mock.calls.find((call) => call[1]?.method === "POST");
  expect(posted?.[0]).toBe("/api/drafts/draft-one/refresh-base");
  expect(JSON.parse(String(posted?.[1]?.body))).toEqual({
    expectedBaseRevision: review.baseRevision,
    expectedPublishedRevision: review.expectedRevision,
    expectedReleaseIdentity: review.releaseIdentity,
  });
});
it("requires a fresh review and acknowledgment after a concurrent-change rejection", async () => {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
    init?.method === "POST"
      ? Response.json({ error: "Production changed. Reload." }, { status: 409 })
      : Response.json({ review }),
  );
  render(<CodeDraftUpdate draftId="draft-one" />);
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Use current Production as base" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Production changed");
  expect(mocks.push).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Use current Production as base" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Reload latest upload and Production" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect((await screen.findByRole("checkbox")) as HTMLInputElement).toHaveProperty(
    "checked",
    false,
  );
});
