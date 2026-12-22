// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { Answer, Row } from "../protocol";
import { AnswerCard, AnswerSourceProvider, type AnswerSource } from "./answer-card";
import { createQueryQueue, createRecentCache, useQueuedQuery } from "./use-queued-query";

/** A query the test answers when it likes, ignoring aborts as a slow server would. */
function deferred() {
  const calls: { resolve: (rows: readonly Row[]) => void; reject: (error: Error) => void }[] = [];
  const runQuery = vi.fn<AnswerSource["runQuery"]>(
    () =>
      new Promise((resolve, reject) => {
        calls.push({ resolve, reject });
      }),
  );
  return { runQuery, calls };
}

const revenue: Answer = {
  answerId: "toolu_loading",
  title: "Total revenue",
  dataset: "orders",
  query: { measures: ["revenue"] },
  chart: { type: "kpi", y: ["revenue"] },
};
const edited: Answer = { ...revenue, query: { measures: ["revenue"], limit: 5 } };

/** A card whose host action replaces the answer, as the app's "Change chart" Apply does. */
function renderCard(source: AnswerSource) {
  return render(
    <AnswerSourceProvider source={source}>
      <AnswerCard
        answer={revenue}
        actions={(_shown, replace) => (
          <button type="button" onClick={() => replace(edited)}>
            Apply edit
          </button>
        )}
      />
    </AnswerSourceProvider>,
  );
}

const frame = () => document.querySelector<HTMLElement>("[data-slot=result-frame]");
const skeleton = () => screen.queryByRole("status", { name: "Running the query" });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a chart whose query reruns", () => {
  it("shows a skeleton the chart's size on the first load, and no frame yet", async () => {
    const { runQuery, calls } = deferred();
    renderCard({ runQuery });
    expect(skeleton()).not.toBeNull();
    expect(frame()).toBeNull();
    await act(async () => calls[0]!.resolve([{ revenue: 1200 }]));
    expect(skeleton()).toBeNull();
    expect(frame()?.dataset.state).toBe("ready");
  });

  it("keeps the old chart, dimmed under a spinner, through Apply, then swaps once", async () => {
    const { runQuery, calls } = deferred();
    renderCard({ runQuery });
    await act(async () => calls[0]!.resolve([{ revenue: 1200 }]));
    const content = document.querySelector("[data-slot=result-content]")!;
    const chart = content.firstElementChild!;
    expect(content.textContent).toContain("1,200");

    fireEvent.click(screen.getByRole("button", { name: "Apply edit" }));
    // The old number stays where it was, dimmed, with the spinner over it: never blank.
    expect(frame()?.dataset.state).toBe("loading");
    expect(frame()?.getAttribute("aria-busy")).toBe("true");
    expect(content.className).toContain("opacity-45");
    expect(screen.getByRole("status", { name: "Updating" })).toBeTruthy();
    expect(content.textContent).toContain("1,200");
    expect(skeleton()).toBeNull();

    await act(async () => calls[1]!.resolve([{ revenue: 3400 }]));
    expect(frame()?.dataset.state).toBe("ready");
    expect(screen.queryByRole("status", { name: "Updating" })).toBeNull();
    expect(content.textContent).toContain("3,400");
    expect(content.textContent).not.toContain("1,200");
    // The same chart element throughout: it was never unmounted, so it never drew in again.
    expect(document.querySelector("[data-slot=result-content]")).toBe(content);
    expect(content.firstElementChild).toBe(chart);
  });

  it("never renders a blank or a skeleton between the old result and the new", async () => {
    const { runQuery, calls } = deferred();
    renderCard({ runQuery });
    await act(async () => calls[0]!.resolve([{ revenue: 1200 }]));
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      seen.push(
        skeleton()
          ? "skeleton"
          : document.querySelector("[data-slot=result-content]")?.textContent || "blank",
      );
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    fireEvent.click(screen.getByRole("button", { name: "Apply edit" }));
    await act(async () => {});
    await act(async () => calls[1]!.resolve([{ revenue: 3400 }]));
    await act(async () => {});
    observer.disconnect();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((text) => /1,200|3,400/.test(text))).toBe(true);
  });

  it("keeps the old chart and says why when the rerun fails", async () => {
    const { runQuery, calls } = deferred();
    renderCard({ runQuery });
    await act(async () => calls[0]!.resolve([{ revenue: 1200 }]));
    fireEvent.click(screen.getByRole("button", { name: "Apply edit" }));
    await act(async () => calls[1]!.reject(new Error("The warehouse is busy.")));
    expect(frame()?.dataset.state).toBe("ready");
    expect(document.querySelector("[data-slot=result-content]")?.textContent).toContain("1,200");
    expect(screen.getByRole("alert").textContent).toContain("The warehouse is busy.");
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
  });

  it("disables downloads while the rows are being replaced", async () => {
    const { runQuery, calls } = deferred();
    renderCard({ runQuery });
    await act(async () => calls[0]!.resolve([{ revenue: 1200 }]));
    // Download is an item in the card's "More actions" menu.
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    const download = () => screen.getByRole("menuitem", { name: /^Download/ }) as HTMLButtonElement;
    expect(download().disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Apply edit" }));
    expect(download().disabled).toBe(true);
    expect(download().textContent).toContain("Available once the chart updates");
    await act(async () => calls[1]!.resolve([{ revenue: 3400 }]));
    expect(download().disabled).toBe(false);
  });
});

describe("queued queries", () => {
  it("draws only the latest result when an earlier one answers last", async () => {
    const resolvers = new Map<string, (value: string) => void>();
    const queue = createQueryQueue(4);
    // Nothing cached, so only the request each result answers keeps them apart.
    const cache = createRecentCache<string>({ ttlMs: 0, max: 10 });
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) =>
        useQueuedQuery({
          key,
          queue,
          cache,
          // A runner that ignores the abort, as a server already answering would.
          run: () => new Promise<string>((resolve) => resolvers.set(key, resolve)),
        }),
      { initialProps: { key: "a" } },
    );
    await act(async () => {});
    rerender({ key: "b" });
    await act(async () => {});
    await act(async () => resolvers.get("b")!("result b"));
    expect(result.current.value).toBe("result b");
    // The superseded query answers late: it never replaces the latest result.
    await act(async () => resolvers.get("a")!("result a"));
    expect(result.current.value).toBe("result b");
    expect(result.current.loading).toBe(false);
  });
});
