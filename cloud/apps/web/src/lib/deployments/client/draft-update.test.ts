import { afterEach, describe, expect, it, vi } from "vitest";
import type { DraftUpdate } from "@/lib/deployments/draft-update";
import { draftUpdateRequest, submitDraftUpdate } from "./draft-update";
const update = {
  draftId: "draft/id",
  workingRevision: 7,
  baseRevision: "a".repeat(64),
  publishedRevision: "b".repeat(64),
  latestReleaseIdentity: "c".repeat(64),
  contract: { private: "candidate" },
} as unknown as DraftUpdate;
afterEach(() => vi.unstubAllGlobals());

describe("draft update request generation", () => {
  it("sends only exact pins and choices, never a client candidate", () => {
    expect(draftUpdateRequest(update, "apply", { conflict: "draft" })).toEqual({
      action: "apply",
      expectedRevision: 7,
      expectedBaseRevision: update.baseRevision,
      expectedPublishedRevision: update.publishedRevision,
      expectedReleaseIdentity: update.latestReleaseIdentity,
      resolutions: { conflict: "draft" },
    });
  });
  it("encodes the draft ID and preserves generation pins for preview", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ update }));
    vi.stubGlobal("fetch", fetcher);
    await submitDraftUpdate(update, "preview", {});
    const [url, options] = fetcher.mock.calls[0]!;
    expect(url).toBe("/api/drafts/draft%2Fid/update");
    expect(JSON.parse(String(options!.body))).toEqual(draftUpdateRequest(update, "preview", {}));
  });
  it("does not retry a stale update or hide the server conflict", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ error: "Production changed" }, { status: 409 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(submitDraftUpdate(update, "apply", {})).rejects.toMatchObject({
      message: "Production changed",
      status: 409,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
