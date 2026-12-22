import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock("@/db", () => ({ db: { select: mocks.select } }));
import { getCurrentPublishedVersion, listPublishedVersions } from "./versions";
function query(rows: unknown[]) {
  const result = Promise.resolve(rows);
  const builder: Record<string, unknown> = { then: result.then.bind(result) };
  for (const method of ["from", "innerJoin", "leftJoin", "where", "orderBy", "limit"])
    builder[method] = vi.fn().mockReturnValue(builder);
  return builder;
}
describe("published version reads", () => {
  beforeEach(() => vi.clearAllMocks());
  it("loads only the current activation for the shell", async () => {
    mocks.select.mockReturnValue(query([{ revision: "epoch", number: 4 }]));
    expect(await getCurrentPublishedVersion("project")).toEqual({
      currentRevision: "epoch",
      currentVersion: "v4",
    });
    expect(mocks.select).toHaveBeenCalledTimes(1);
  });
  it("does not invent a published version for an unpublished project", async () => {
    mocks.select.mockReturnValue(query([{ revision: null, number: null }]));
    expect(await getCurrentPublishedVersion("project")).toEqual({
      currentRevision: null,
      currentVersion: null,
    });
  });
  it("starts history and current activation reads together and preserves pagination", async () => {
    const rows = [3, 2, 1].map((number) => ({
      version: { number, publishedAt: new Date("2026-10-14T00:00:00Z") },
      createdByUserId: "user",
      createdByCredentialId: null,
    }));
    mocks.select
      .mockReturnValueOnce(query(rows))
      .mockReturnValueOnce(query([{ revision: "epoch", number: 3 }]));
    const pending = listPublishedVersions("project", 2);
    expect(mocks.select).toHaveBeenCalledTimes(2);
    const result = await pending;
    expect(result.versions.map((v) => v.label)).toEqual(["v3", "v2"]);
    expect(result.nextBefore).toBe(2);
    expect(result.currentVersion).toBe("v3");
    expect(result.currentRevision).toBe("epoch");
  });
});
