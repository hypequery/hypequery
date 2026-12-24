// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const track = vi.hoisted(() => vi.fn());
vi.mock("@/components/onboarding/funnel-tracker", () => ({ trackOnboarding: track }));

import { useUploads } from "./use-uploads";

afterEach(() => {
  cleanup();
  track.mockReset();
  vi.unstubAllGlobals();
});

/** The list always reads; `change` answers everything else. */
async function uploads(change: () => Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init?: RequestInit) =>
      init?.method ? change() : Promise.resolve(Response.json({ uploads: [] })),
    ),
  );
  const { result } = renderHook(() => useUploads());
  await waitFor(() => expect(result.current.list).not.toBeNull());
  return result;
}

it.each(["retryAsText", "remove"] as const)(
  "%s says why it failed without a connection",
  async (action) => {
    const result = await uploads(() => Promise.reject(new TypeError("Failed to fetch")));
    let answer: string | null = null;
    await act(async () => {
      answer = await result.current[action]("u-1");
    });
    expect(answer).toContain("Couldn't reach hypequery");
    expect(track).not.toHaveBeenCalled();
  },
);

it("answers null once a file is deleted", async () => {
  const result = await uploads(async () => Response.json({ deleted: true }));
  let answer: string | null = "unset";
  await act(async () => {
    answer = await result.current.remove("u-1");
  });
  expect(answer).toBeNull();
  expect(track).toHaveBeenCalledWith({ step: "clickhouse", event: "upload_deleted" });
});
