// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RunChecksAnyway, UNBOUNDED_WARNING } from "./run-checks-anyway";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function server(state: { allowed: boolean; asked: boolean } | null) {
  const posts: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { answer: string };
        posts.push(body);
        return Response.json({
          state: { allowed: body.answer === "allow", asked: true },
        });
      }
      return Response.json({ state });
    }),
  );
  return posts;
}

describe("Run checks anyway", () => {
  it("asks once in the chat, then runs the checks once allowed", async () => {
    const posts = server({ allowed: false, asked: false });
    const onAllowed = vi.fn();
    render(<RunChecksAnyway onAllowed={onAllowed} />);
    expect(await screen.findByRole("group", { name: "Run checks anyway?" })).toBeTruthy();
    expect(screen.getByText(new RegExp(UNBOUNDED_WARNING.replace(".", "\\.")))).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Run checks anyway" }));
    await waitFor(() => expect(onAllowed).toHaveBeenCalled());
    expect(posts).toEqual([{ answer: "allow" }]);
    expect(screen.queryByRole("button", { name: "Run checks anyway" })).toBeNull();
  });

  it("never asks again once answered: the choice stays as one action with its warning", async () => {
    server({ allowed: false, asked: true });
    render(<RunChecksAnyway onAllowed={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Run checks anyway" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Run checks anyway?" })).toBeNull();
    expect(screen.getByText(UNBOUNDED_WARNING)).toBeTruthy();
  });

  it("shows nothing once allowed, or for an upload project", async () => {
    server({ allowed: true, asked: true });
    const { container, unmount } = render(<RunChecksAnyway onAllowed={vi.fn()} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.innerHTML).toBe("");
    unmount();
    server(null);
    const upload = render(<RunChecksAnyway onAllowed={vi.fn()} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(upload.container.innerHTML).toBe("");
  });

  it("says when it couldn't be read, instead of showing nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "The connection is gone." }, { status: 500 })),
    );
    render(<RunChecksAnyway onAllowed={vi.fn()} />);
    expect(await screen.findByText("The connection is gone.")).toBeTruthy();
  });
});
