import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnalysisTile } from "@hypequery/embed/internal/dashboard";
import { fetchTile } from "./cloud-source";

afterEach(() => {
  vi.unstubAllGlobals();
});

const tile = { id: "t1" } as AnalysisTile;
const run = { kind: "saved", dashboardId: "d1", view: { filters: [] } } as const;
const refused = (body: unknown, headers: Record<string, string> = {}) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(body, { status: 429, headers })),
  );

describe("a tile's request in the app", () => {
  it("marks a busy refusal, with its Retry-After, so the tile asks again", async () => {
    refused(
      { error: "Too many gateway requests. Try again shortly.", requestId: "r1", busy: true },
      { "Retry-After": "2" },
    );
    await expect(fetchTile(run, tile, {}, new AbortController().signal)).rejects.toMatchObject({
      message: "Too many gateway requests. Try again shortly.",
      requestId: "r1",
      busy: true,
      retryAfterSeconds: 2,
    });
  });

  it("leaves a rate refusal unmarked, so it shows at once", async () => {
    refused({ error: "Too many queries for this user. Try again shortly." });
    const error = await fetchTile(run, tile, {}, new AbortController().signal).catch(
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as { busy?: unknown }).busy).toBeUndefined();
  });
});
