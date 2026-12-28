import { afterEach, describe, expect, it, vi } from "vitest";
import { publishPassing, readPassing, type PassingPreview } from "./publish-passing";

afterEach(() => vi.unstubAllGlobals());

const preview: PassingPreview = {
  expectedRevision: null,
  draftIdentity: "d".repeat(64),
  workingRevision: 7,
  selectionIdentity: "s".repeat(64),
  selection: {
    contract: null,
    ready: [{ dataset: "orders", measure: "revenue" }],
    held: [],
    blockingReasons: [],
  } as never,
  unscopedDatasets: [],
  canPublish: true,
};

describe("publishing what's ready", () => {
  it("stages exactly the previewed subset, then promotes that release", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push([url, init]);
        if (url === "/api/semantic-draft/passing" && !init?.method) return Response.json(preview);
        if (url === "/api/semantic-draft/passing")
          return Response.json({
            releaseIdentity: "r",
            expectedRevision: null,
            expectedWorkingRevision: 7,
            stagingUrl: "https://staging.example.com",
            selection: preview.selection,
          });
        return Response.json({});
      }),
    );
    expect(await readPassing("draft-1")).toEqual(preview);
    await publishPassing("draft-1", preview);
    expect(JSON.parse(String(calls[1]![1]!.body))).toEqual({
      expectedDraftIdentity: preview.draftIdentity,
      expectedSelectionIdentity: preview.selectionIdentity,
      expectedWorkingRevision: 7,
      expectedRevision: null,
    });
    expect(calls[2]![0]).toBe("/api/drafts/draft-1/promote");
    expect(JSON.parse(String(calls[2]![1]!.body))).toEqual({
      releaseIdentity: "r",
      expectedRevision: null,
      expectedWorkingRevision: 7,
    });
  });

  it("refuses when nothing is ready", async () => {
    await expect(
      publishPassing("draft-1", { ...preview, canPublish: false, selectionIdentity: null }),
    ).rejects.toThrow("Nothing in this draft is ready to publish yet.");
  });
});
