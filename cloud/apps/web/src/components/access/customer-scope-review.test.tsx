// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CustomerScopeReview } from "./customer-scope-review";
import { takeChatHandoff } from "@/components/semantic-draft/chat/chat-handoff";
import { HYPEQUERY_CLI_COMMAND } from "@/lib/code/cli";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

afterEach(() => {
  cleanup();
  push.mockReset();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

const flagged = {
  live: true,
  codeManaged: true,
  unsettled: 1,
  datasets: [
    { dataset: "invoices", scoped: true, scopedBy: "tenant_id", candidate: null, shared: false },
    { dataset: "orders", scoped: false, scopedBy: null, candidate: "tenant_id", shared: false },
  ],
};

describe("customer scope review", () => {
  it("holds Finish until a flagged dataset is confirmed shared", async () => {
    const user = userEvent.setup();
    const settled = vi.fn();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(flagged))
      .mockResolvedValueOnce(
        Response.json({
          ...flagged,
          unsettled: 0,
          datasets: [flagged.datasets[0], { ...flagged.datasets[1], shared: true }],
        }),
      );
    vi.stubGlobal("fetch", fetch);
    render(<CustomerScopeReview release="rel_1" onSettledChange={settled} />);

    expect(await screen.findByText(/Every customer's rows are readable/)).toBeTruthy();
    expect(screen.getByText(/Each customer sees only their rows \(by tenant_id\)/)).toBeTruthy();
    expect(settled).toHaveBeenLastCalledWith(false, 1);

    await user.click(screen.getByRole("button", { name: "It's shared on purpose" }));
    await waitFor(() => expect(settled).toHaveBeenLastCalledWith(true, 0));
    expect(JSON.parse(String((fetch.mock.calls[1] as [string, RequestInit])[1].body))).toEqual({
      dataset: "orders",
    });
    expect(screen.getByText("Shared with every customer, confirmed")).toBeTruthy();
  });

  it("folds a list that's already settled to a count, with the datasets a click away", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          ...flagged,
          unsettled: 0,
          datasets: [
            flagged.datasets[0],
            { ...flagged.datasets[1], candidate: null },
            { dataset: "topics", scoped: false, scopedBy: null, candidate: null, shared: false },
          ],
        }),
      ),
    );
    render(<CustomerScopeReview release="rel_1" onSettledChange={() => {}} />);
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

  it("shows the tenantKey line to add when scoping in code", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(flagged)));
    render(<CustomerScopeReview release="rel_1" onSettledChange={() => {}} />);
    const scope = await screen.findByRole("button", { name: "Scope it in code" });
    expect(scope.getAttribute("aria-expanded")).toBe("false");
    await user.click(scope);
    expect(scope.getAttribute("aria-expanded")).toBe("true");
    // Snippets are split into coloured spans, so match each block's whole text.
    const code = screen.getAllByRole("code").map((block) => block.textContent);
    expect(code).toContain("tenantKey: 'tenant_id',");
    expect(code).toContain(`${HYPEQUERY_CLI_COMMAND} deploy analytics/cloud.ts`);
    const prompt = screen.getByText(/Scope the hypequery dataset "orders"/);
    expect(prompt.textContent).toContain("Add tenantKey: 'tenant_id' to it.");
    expect(prompt.textContent).toContain("x-hypequery-tenant-id");
    // The same button folds it away again.
    await user.click(scope);
    expect(scope.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/Scope the hypequery dataset "orders"/)).toBeNull();
  });

  it("opens a draft that asks the assistant to scope it, for a model built in the app", async () => {
    const user = userEvent.setup();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...flagged, codeManaged: false }))
      .mockResolvedValueOnce(Response.json({ deploymentDraftId: "draft_1" }));
    vi.stubGlobal("fetch", fetch);
    render(<CustomerScopeReview release="rel_1" onSettledChange={() => {}} />);
    const fix = await screen.findByRole("button", { name: "Fix this in chat" });
    expect(screen.queryByRole("button", { name: "Scope it in code" })).toBeNull();
    await user.click(fix);
    await waitFor(() => expect(push).toHaveBeenCalledWith("/chat?draft=draft_1"));
    const [path, init] = fetch.mock.calls[1] as [string, RequestInit];
    expect(path).toBe("/api/semantic-draft");
    expect(JSON.parse(String(init.body))).toEqual({ action: "start-from-live" });
    const handoff = takeChatHandoff("draft_1");
    expect(handoff?.message).toContain('Scope the "orders" dataset');
    expect(handoff?.message).toContain("Use tenant_id as its tenant key");
    expect(handoff?.message).not.toContain("deploy");
  });

  it("says why a draft couldn't be started, and stays on the page", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ ...flagged, codeManaged: false }))
        .mockResolvedValueOnce(Response.json({ error: "Publish first." }, { status: 409 })),
    );
    render(<CustomerScopeReview release="rel_1" onSettledChange={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "Fix this in chat" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Publish first.");
    expect(push).not.toHaveBeenCalled();
  });

  it("claims nothing about the datasets when they can't be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ error: "Boom." }, { status: 500 })),
    );
    render(<CustomerScopeReview release="rel_1" onSettledChange={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Boom.");
    expect(screen.queryByText(/Every dataset is scoped/)).toBeNull();
  });

  it("reviews a new release afresh", async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json(flagged));
    vi.stubGlobal("fetch", fetch);
    const { rerender } = render(<CustomerScopeReview release="rel_1" onSettledChange={() => {}} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    rerender(<CustomerScopeReview release="rel_2" onSettledChange={() => {}} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it("asks for nothing before a release is live", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { container } = render(<CustomerScopeReview release={null} onSettledChange={() => {}} />);
    expect(container.innerHTML).toBe("");
    expect(fetch).not.toHaveBeenCalled();
  });
});
