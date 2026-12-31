// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CustomerScopeReview } from "./customer-scope-review";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const flagged = {
  live: true,
  unscoped: 1,
  datasets: [
    { dataset: "invoices", scoped: true, scopedBy: "tenant_id", candidate: null },
    { dataset: "orders", scoped: false, scopedBy: null, candidate: "tenant_id" },
  ],
};

describe("customer scope review", () => {
  it("lists each dataset with its warning, and nothing to press", async () => {
    const loaded = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(flagged)));
    render(<CustomerScopeReview release="rel_1" onLoaded={loaded} />);
    expect(await screen.findByText(/Every customer's rows are readable/)).toBeTruthy();
    expect(screen.getByText(/Each customer sees only their rows \(by tenant_id\)/)).toBeTruthy();
    expect(loaded).toHaveBeenLastCalledWith(1);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("folds a list with nothing to scope to a count, with the datasets a click away", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          ...flagged,
          unscoped: 0,
          datasets: [
            flagged.datasets[0],
            { ...flagged.datasets[1], candidate: null },
            { dataset: "topics", scoped: false, scopedBy: null, candidate: null },
          ],
        }),
      ),
    );
    render(<CustomerScopeReview release="rel_1" onLoaded={() => {}} />);
    expect(
      await screen.findByText(
        "1 dataset shows each customer only their rows; 2 datasets are the same for everyone.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("invoices")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show datasets" }));
    expect(screen.getByText("invoices")).toBeTruthy();
    expect(screen.getByText(/Each customer sees only their rows \(by tenant_id\)/)).toBeTruthy();
  });

  it("claims nothing about the datasets when they can't be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ error: "Boom." }, { status: 500 })),
    );
    render(<CustomerScopeReview release="rel_1" onLoaded={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Boom.");
    expect(screen.queryByText(/No datasets are published/)).toBeNull();
  });

  it("reviews a new release afresh", async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json(flagged));
    vi.stubGlobal("fetch", fetch);
    const { rerender } = render(<CustomerScopeReview release="rel_1" onLoaded={() => {}} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    rerender(<CustomerScopeReview release="rel_2" onLoaded={() => {}} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it("asks for nothing before a release is live", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { container } = render(<CustomerScopeReview release={null} onLoaded={() => {}} />);
    expect(container.innerHTML).toBe("");
    expect(fetch).not.toHaveBeenCalled();
  });
});
