// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const params = vi.hoisted(() => ({ value: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => params.value }));
import { DraftReviewPage } from "./draft-review-page";

afterEach(cleanup);

describe("review breadcrumb", () => {
  it("leads back to the chat when review was opened from it", () => {
    params.value = new URLSearchParams("draft=d1&from=chat");
    render(<DraftReviewPage>content</DraftReviewPage>);
    expect(screen.getByRole("link", { name: "Chat" }).getAttribute("href")).toBe("/chat?draft=d1");
  });
  it("leads back to the Data Model otherwise", () => {
    params.value = new URLSearchParams("draft=d1");
    render(<DraftReviewPage>content</DraftReviewPage>);
    expect(screen.getByRole("link", { name: "Datasets" }).getAttribute("href")).toBe(
      "/datasets?draft=d1",
    );
  });
});
