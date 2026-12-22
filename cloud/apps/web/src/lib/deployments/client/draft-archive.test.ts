import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadArchivedDraft, reopenDraft, type ArchivedDraftSnapshot } from "./draft-archive";
const snapshot = {
  id: "draft-id",
  baseRevision: "a".repeat(64),
  releaseIdentity: "b".repeat(64),
} as ArchivedDraftSnapshot;
const fetcher = vi.fn();
const dispatchEvent = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("window", { dispatchEvent });
});
afterEach(() => vi.unstubAllGlobals());
describe("archive actions", () => {
  it("reopens exactly the inspected snapshot and refreshes draft navigation", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ draft: { id: "draft-id" } }));
    expect(await reopenDraft("draft-id", snapshot)).toBe("/datasets?draft=draft-id");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, options] = fetcher.mock.calls[0]!;
    expect(url).toBe("/api/drafts/draft-id/reopen");
    expect(JSON.parse(options.body)).toEqual({
      expectedBaseRevision: snapshot.baseRevision,
      expectedReleaseIdentity: snapshot.releaseIdentity,
    });
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
  });
  it("loads current archive pins for a permanent row or toast action", async () => {
    fetcher
      .mockResolvedValueOnce(Response.json({ archive: snapshot }))
      .mockResolvedValueOnce(Response.json({ draft: { id: "draft-id" } }));
    await reopenDraft("draft-id");
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/drafts/draft-id/archive");
    expect(fetcher.mock.calls[1]?.[0]).toBe("/api/drafts/draft-id/reopen");
  });
  it("keeps a stale reopen failure visible and does not refresh navigation", async () => {
    fetcher.mockResolvedValueOnce(
      Response.json({ error: "Draft changed. Reload it." }, { status: 409 }),
    );
    await expect(reopenDraft("draft-id", snapshot)).rejects.toThrow("Draft changed. Reload it.");
    expect(dispatchEvent).not.toHaveBeenCalled();
  });
  it("never attempts reopen after an unavailable or unauthorized archive read", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ error: "Draft not found." }, { status: 404 }));
    await expect(reopenDraft("draft-id")).rejects.toThrow("Draft not found.");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("returns the immutable archive model for inspection", async () => {
    fetcher.mockResolvedValueOnce(Response.json({ archive: snapshot }));
    expect(await loadArchivedDraft("draft-id")).toEqual(snapshot);
  });
});
