// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ClickHouseStatusBanner } from "./clickhouse-status-banner";
import { RETRY_DELAYS_MS, WAKE_PATH, WAKING_AFTER_MS } from "./use-clickhouse-wake";

type Body = { status: string; message?: string };

/** A fetch whose answers the test releases one at a time. */
function controlledFetch() {
  const pending: Array<(body: Body) => void> = [];
  const fetch = vi.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
        pending.push((body) => resolve(new Response(JSON.stringify(body), { status: 200 })));
      }),
  );
  return {
    fetch,
    async answer(body: Body) {
      const next = pending.shift();
      if (!next) throw new Error("No ping is waiting for an answer.");
      await act(async () => {
        next(body);
        await vi.runOnlyPendingTimersAsync();
      });
    },
  };
}

describe("the app-wide ClickHouse banner", () => {
  let server: ReturnType<typeof controlledFetch>;

  beforeEach(() => {
    vi.useFakeTimers();
    server = controlledFetch();
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("doesn't ping a project without a connection", () => {
    render(<ClickHouseStatusBanner enabled={false} canConfigure />);
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it("pings on open and shows nothing when ClickHouse answers quickly", async () => {
    render(<ClickHouseStatusBanner enabled canConfigure />);
    expect(server.fetch).toHaveBeenCalledWith(
      WAKE_PATH,
      expect.objectContaining({ cache: "no-store" }),
    );
    await server.answer({ status: "ok" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the service is waking while a slow ping runs, then clears", async () => {
    render(<ClickHouseStatusBanner enabled canConfigure />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WAKING_AFTER_MS);
    });
    expect(screen.getByRole("status").textContent).toContain("Waking ClickHouse");
    await server.answer({ status: "ok" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("warns app-wide when ClickHouse can't be reached, retries, and clears once it answers", async () => {
    render(<ClickHouseStatusBanner enabled canConfigure />);
    await server.answer({ status: "unreachable", message: "Connection timed out." });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Can't reach ClickHouse");
    expect(alert.textContent).toContain("Connection timed out.");
    expect(screen.getByRole("link", { name: "Connection settings" }).getAttribute("href")).toBe(
      "/settings/clickhouse",
    );

    // Retries on its own after a backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]);
    });
    expect(server.fetch).toHaveBeenCalledTimes(2);
    await server.answer({ status: "unreachable", message: "Connection timed out." });

    // And on Retry.
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(server.fetch).toHaveBeenCalledTimes(3);
    await server.answer({ status: "ok" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("doesn't offer settings to a member who can't change the connection", async () => {
    render(<ClickHouseStatusBanner enabled canConfigure={false} />);
    await server.answer({ status: "rejected", message: "Authentication failed." });
    expect(screen.getByRole("alert").textContent).toContain("refused the saved connection");
    expect(screen.queryByRole("link", { name: "Connection settings" })).toBeNull();
  });

  it("never claims ClickHouse is down when the check itself failed", async () => {
    server.fetch.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    render(<ClickHouseStatusBanner enabled canConfigure />);
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("can be dismissed", async () => {
    render(<ClickHouseStatusBanner enabled canConfigure />);
    await server.answer({ status: "unreachable" });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
