// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PublishedLanding, type PublishedConnection } from "./published-landing";

const connection: PublishedConnection = {
  mcp: "https://acme-analytics.hypequery.app/mcp",
  queryScope: "env:r1",
  canManageKeys: false,
  answers: [
    {
      answerId: "first",
      title: "What is Revenue?",
      dataset: "orders",
      query: { measures: ["revenue"], dimensions: [], limit: 1 },
      chart: { type: "kpi", y: ["revenue"] },
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("connection-first published landing", () => {
  it("obtains each answer from the session query route (connecting is the You're live dialog)", async () => {
    const fetch = vi.fn(async () => Response.json({ rows: [{ revenue: 4321 }] }));
    vi.stubGlobal("fetch", fetch);
    render(<PublishedLanding connection={connection} />);
    expect(screen.queryByText(connection.mcp)).toBeNull();
    expect(await screen.findByText("4,321")).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(
      "/api/assistant/answers",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ dataset: "orders", query: connection.answers[0]?.query }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("queries again after changing project or release instead of reusing cached rows", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ rows: [{ revenue: 11 }] }))
      .mockResolvedValueOnce(Response.json({ rows: [{ revenue: 22 }] }));
    vi.stubGlobal("fetch", fetch);
    const view = render(<PublishedLanding connection={connection} />);
    expect(await screen.findByText("11")).toBeTruthy();
    view.rerender(<PublishedLanding connection={{ ...connection, queryScope: "other-env:r2" }} />);
    expect(await screen.findByText("22")).toBeTruthy();
    expect(screen.queryByText("11")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("shows a live access refusal without inventing an answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: "Your role cannot read this dataset." }, { status: 403 }),
      ),
    );
    const answer = { ...connection.answers[0]!, query: { measures: ["restricted"], limit: 1 } };
    render(<PublishedLanding connection={{ ...connection, answers: [answer] }} />);
    expect(await screen.findByText("Your role cannot read this dataset.")).toBeTruthy();
    expect(screen.queryByText("4,321")).toBeNull();
  });

  it("does not query an unqueryable model", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(<PublishedLanding connection={{ ...connection, answers: [] }} />);
    expect(screen.getByText(/No published measures can be queried/)).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Answer: What is Revenue?")).toBeNull();
  });
});
