import { afterEach, describe, expect, it, vi } from "vitest";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { saveMeasureChanges } from "./measure-editor";

const contract = { kind: "hypequery-deployment" as const, version: 2 as const, datasets: [] };
const state: DraftState = {
  name: "Revenue update",
  businessProfile: {},
  resetPhrase: "reset",
  managedBy: "chat",
  archived: false,
  canReset: false,
  gates: [],
  deploymentDraftId: "draft-a",
  revision: 3,
  draft: contract,
  draftIdentity: "old",
  savedContract: contract,
  everSaved: false,
  schema: { database: "analytics", tables: [], truncated: false },
};

afterEach(() => vi.unstubAllGlobals());

describe("measure editor revision saves", () => {
  it("uses the reviewed revision and returns authoritative contract/gates while retaining schema", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        draft: {
          contract,
          revision: 4,
          draftIdentity: "new",
          gates: [{ gate: "protocol", ok: true, issues: [] }],
        },
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const saved = await saveMeasureChanges(state, contract, 3);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/drafts/draft-a",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ contract, expectedRevision: 3 }),
      }),
    );
    expect(saved.revision).toBe(4);
    expect(saved.draftIdentity).toBe("new");
    expect(saved.schema).toBe(state.schema);
    expect(state.revision).toBe(3);
  });

  it("surfaces conflicts without retrying with a newer revision or overwriting local text", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ error: "This draft changed. Reload it." }, { status: 409 }),
      );
    vi.stubGlobal("fetch", fetcher);
    await expect(saveMeasureChanges(state, contract, 3)).rejects.toMatchObject({
      status: 409,
      message: "This draft changed. Reload it.",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(state.revision).toBe(3);
  });
});
