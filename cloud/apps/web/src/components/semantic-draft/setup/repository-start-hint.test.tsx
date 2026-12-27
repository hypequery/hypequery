// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RepositoryStartHint } from "./repository-start-hint";

const connection = (origin: string) =>
  vi.fn(async () => new Response(JSON.stringify({ connection: { origin } }), { status: 200 }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RepositoryStartHint", () => {
  it("offers the CLI to a project on its own ClickHouse", async () => {
    vi.stubGlobal("fetch", connection("customer"));
    render(<RepositoryStartHint />);
    expect(await screen.findByText("Already have a model in your repository?")).toBeTruthy();
  });

  it("shows nothing to a project built from uploaded files", async () => {
    const fetchMock = connection("upload");
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<RepositoryStartHint />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.innerHTML).toBe("");
  });
});
