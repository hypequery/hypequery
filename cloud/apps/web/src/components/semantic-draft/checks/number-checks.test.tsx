// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NumberChecks } from "./number-checks";
import type { DraftWorkingCopy } from "../use-draft-working-copy";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const offered = (dataset: string, measure: string, label: string, value: number) => ({
  dataset,
  measure,
  label,
  value,
  timeField: "created_at",
  timeFilter: "created_at",
  from: "2026-09-01T00:00:00.000Z",
  to: "2026-10-01T00:00:00.000Z",
  period: "September 2026",
});
const model = () =>
  ({
    state: { deploymentDraftId: "draft", revision: 4 },
    busy: false,
    reload: vi.fn(async () => {}),
  }) as unknown as DraftWorkingCopy;

describe("checking a few numbers before publishing", () => {
  it("confirms one, then explains a wrong one and hands the fix to the assistant", async () => {
    const user = userEvent.setup();
    const posts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (!init?.method)
          return Response.json({
            checks: [
              offered("subscriptions", "mrr", "MRR", 58200),
              offered("invoices", "revenue", "Revenue", 120000),
            ],
          });
        const body = JSON.parse(String(init.body));
        posts.push(body);
        return Response.json({
          check: {
            ...offered(body.dataset, body.measure, "Revenue", 120000),
            verdict: body.verdict,
            expected: body.expected,
            explanations:
              body.verdict === "wrong" ? [{ changes: ['status = "paid"'], value: 98000 }] : [],
          },
        });
      }),
    );
    const onFix = vi.fn().mockResolvedValue(true);
    const working = model();
    render(<NumberChecks model={working} onFix={onFix} />);
    expect(await screen.findByText("MRR")).toBeTruthy();
    expect(screen.getByText("58,200")).toBeTruthy();
    expect(screen.getByText("1 of 2")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Looks right" }));
    expect(await screen.findByText("Revenue")).toBeTruthy();
    expect(posts[0]).toMatchObject({
      dataset: "subscriptions",
      measure: "mrr",
      verdict: "confirmed",
    });

    await user.click(screen.getByRole("button", { name: "That's wrong" }));
    await user.type(screen.getByRole("textbox", { name: "What should it be?" }), "98,000");
    await user.click(screen.getByRole("button", { name: "Check" }));
    expect(await screen.findByText('status = "paid"')).toBeTruthy();
    expect(posts[1]).toMatchObject({ verdict: "wrong", expected: 98000, revision: 4 });

    await user.click(screen.getByRole("button", { name: "Ask the assistant to fix it" }));
    await waitFor(() => expect(onFix).toHaveBeenCalledTimes(1));
    expect(onFix.mock.calls[0]![0]).toContain('It matches with status = "paid"');
    await waitFor(() => expect(screen.queryByText("Revenue")).toBeNull());
    expect(working.reload).toHaveBeenCalledTimes(2);
  });

  it("shows nothing when there is nothing to check", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ checks: [] })),
    );
    const { container } = render(<NumberChecks model={model()} onFix={vi.fn()} />);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(container.textContent).toBe("");
  });

  it("skips the rest in order, and stops on a skip that fails instead of hiding it", async () => {
    const user = userEvent.setup();
    const posts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (!init?.method)
          return Response.json({
            checks: [
              offered("subscriptions", "mrr", "MRR", 58200),
              offered("invoices", "revenue", "Revenue", 120000),
              offered("users", "count", "Users", 40),
            ],
          });
        const body = JSON.parse(String(init.body));
        posts.push(body);
        if (posts.length === 2)
          return Response.json({ error: "This draft changed. Reload." }, { status: 409 });
        return Response.json({ check: {}, revision: body.revision + 1 });
      }),
    );
    render(<NumberChecks model={model()} onFix={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "Skip all" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "This draft changed. Reload.",
    );
    // The revision each skip returned goes with the next one.
    expect(posts.map((post) => post.revision)).toEqual([4, 5]);
    // The one that failed is still offered.
    expect(screen.getByText(/Revenue/)).toBeTruthy();
  });
});
