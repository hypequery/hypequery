import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnalysisTile } from "@hypequery/embed/internal/dashboard";
import { cloudDashboardSource, fetchTile } from "./cloud-source";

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

describe("version history in the app", () => {
  const { versions } = cloudDashboardSource(true);

  it("lists the saved versions and reads one's document", async () => {
    const fetched = vi.fn(async (url: string) =>
      Response.json(
        url.endsWith("/versions")
          ? { versions: [{ revision: 2, author: "assistant", createdAt: "2026-10-27T09:00:00Z" }] }
          : { version: { revision: 2, document: { title: "Before" } } },
      ),
    );
    vi.stubGlobal("fetch", fetched);
    expect((await versions!.list("d1")).map((version) => version.revision)).toEqual([2]);
    expect(await versions!.read("d1", 2)).toEqual({ title: "Before" });
    expect(fetched.mock.calls.map(([url]) => url)).toEqual([
      "/api/dashboards/d1/versions",
      "/api/dashboards/d1/versions/2",
    ]);
  });

  it("says why when they can't be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "Only its owner can." }, { status: 403 })),
    );
    await expect(versions!.list("d1")).rejects.toThrow("Only its owner can.");
  });
});
