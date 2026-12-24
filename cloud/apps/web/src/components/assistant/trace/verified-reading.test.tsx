// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReadingPart } from "@hypequery/embed/internal/ui";

const fetches = vi.hoisted(() => ({
  calls: [] as { path: string; init: { method?: string; json?: unknown } }[],
  status: 200,
}));
vi.mock("@/lib/semantic-draft/client/fetch", () => ({
  draftFetch: async (_draft: unknown, path: string, init: { method?: string; json?: unknown }) => {
    fetches.calls.push({ path, init });
    return new Response("{}", { status: fetches.status });
  },
  errorOf: async () => "Could not remove it.",
}));

import { VerifiedReading } from "./verified-reading";

const part = {
  id: "revenue",
  kind: "measure",
  label: "Revenue",
  verified: "correction",
  correction: 12,
  verifiedId: "8b0f5c1e-6f4c-4c3a-9d2a-1f0e7b6a5c4d",
} as unknown as ReadingPart;

afterEach(() => {
  cleanup();
  fetches.calls = [];
  fetches.status = 200;
});

describe("a verified reading in the Explain panel", () => {
  it("says where the verified answer came from, without Remove for members", () => {
    render(
      <ul>
        <VerifiedReading part={part} editor={false} />
      </ul>,
    );
    expect(screen.getByText(/Verified answer: From correction #12/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  });

  it("lets an Editor remove it, so chat stops following it", async () => {
    render(
      <ul>
        <VerifiedReading part={part} editor />
      </ul>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText(/Verified answer removed/)).toBeTruthy();
    expect(fetches.calls).toEqual([
      {
        path: "/api/assistant/verified-answers",
        init: { method: "DELETE", json: { id: part.verifiedId } },
      },
    ]);
  });

  it("treats one that is already gone as removed, and shows other failures", async () => {
    fetches.status = 404;
    render(
      <ul>
        <VerifiedReading part={part} editor />
      </ul>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText(/Verified answer removed/)).toBeTruthy();
    cleanup();
    fetches.status = 500;
    render(
      <ul>
        <VerifiedReading part={part} editor />
      </ul>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Could not remove it.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("shows nothing for a reading no one verified", () => {
    const { container } = render(
      <ul>
        <VerifiedReading part={{ ...part, verified: undefined } as ReadingPart} editor />
      </ul>,
    );
    expect(container.querySelector("li")).toBeNull();
  });
});
