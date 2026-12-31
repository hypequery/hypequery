// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CustomerScopeReview } from "./customer-scope-review";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const scope = { scoped: false, scopedBy: null, candidate: null, via: null };
const loaded = {
  datasets: [
    { ...scope, dataset: "invoices", scoped: true, scopedBy: "tenant_id" },
    { ...scope, dataset: "orders", candidate: "tenant_id" },
    {
      ...scope,
      dataset: "line_items",
      candidate: "invoice_id",
      via: { dataset: "invoices", customerColumn: "tenant_id" },
    },
    { ...scope, dataset: "countries" },
  ],
};

describe("customer scope review", () => {
  it("lists each dataset and whether it's scoped, with nothing to press", async () => {
    const onLoaded = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(loaded)));
    render(<CustomerScopeReview release="rel_1" onLoaded={onLoaded} />);
    const list = await screen.findByRole("list", { name: "Which data is per customer" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "invoicesEach customer sees only their rows (by tenant_id)",
      "ordersEvery customer's rows are readable (tenant_id isn't used)",
      "line_itemsEvery customer's rows are readable (belongs to invoices by invoice_id)",
      "countriesShared with every customer",
    ]);
    expect(onLoaded).toHaveBeenLastCalledWith(2);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("claims nothing about the datasets when they can't be read, and offers a retry", async () => {
    const onLoaded = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ error: "Boom." }, { status: 500 }))
        .mockResolvedValueOnce(Response.json(loaded)),
    );
    render(<CustomerScopeReview release="rel_1" onLoaded={onLoaded} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Boom.");
    expect(onLoaded).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole("list")).toBeNull();
    await userEvent.click(screen.getByRole("button"));
    expect(await screen.findByText("orders")).toBeTruthy();
  });

  it("reads a new release afresh", async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json(loaded));
    vi.stubGlobal("fetch", fetch);
    const onLoaded = vi.fn();
    const { rerender } = render(<CustomerScopeReview release="rel_1" onLoaded={onLoaded} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    rerender(<CustomerScopeReview release="rel_2" onLoaded={onLoaded} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });
});
