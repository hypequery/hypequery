import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Deleting a draft: Inbox feedback that waited in it goes back to open. The
 * statement itself runs against Postgres in src/isolation/inbox.isolation.test.ts.
 */

const mocks = vi.hoisted(() => ({
  managed: [] as unknown[],
  deleted: [] as unknown[],
  reopen: vi.fn(async () => 1),
}));

vi.mock("@/db", () => {
  const chain = (result: () => unknown) => {
    const node: Record<string, unknown> = {};
    for (const step of ["from", "innerJoin", "leftJoin", "where", "limit", "returning"])
      node[step] = vi.fn(() => node);
    node.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject);
    return node;
  };
  return {
    db: {
      select: vi.fn(() => chain(() => mocks.managed)),
      delete: vi.fn(() => chain(() => mocks.deleted)),
    },
    databaseDriver: "node-postgres",
  };
});
vi.mock("@/lib/chat-record/feedback", () => ({ reopenDraftFeedback: mocks.reopen }));

import { deleteDraft } from "./draft-admin-service";

const draft = {
  source: "chat",
  archivedAt: null,
  workingArchivedAt: null,
  createdByUserId: "user-1",
  latestReleaseIdentity: null,
  currentRevision: "rev-1",
  currentReleaseIdentity: "release-live",
};
const input = { organizationId: "org-1", draftId: "draft-1", userId: "user-1", anyCreator: false };

beforeEach(() => {
  mocks.reopen.mockClear();
  mocks.managed = [draft];
  mocks.deleted = [{ id: "draft-1", projectId: "project-1" }];
});

describe("deleting a draft", () => {
  it("reopens the feedback that waited in it", async () => {
    expect(await deleteDraft(input)).toEqual({ status: "deleted" });
    expect(mocks.reopen).toHaveBeenCalledWith({ projectId: "project-1", draftId: "draft-1" });
  });

  it("still deletes when reopening fails, and says so in the log", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.reopen.mockRejectedValueOnce(new Error("down"));
    expect(await deleteDraft(input)).toEqual({ status: "deleted" });
    expect(logged).toHaveBeenCalledWith("Could not reopen the draft's feedback.", {
      name: "Error",
    });
  });

  it("reopens nothing when no draft was deleted", async () => {
    mocks.deleted = [];
    expect(await deleteDraft(input)).toEqual({ status: "not-found" });
    mocks.managed = [];
    expect(await deleteDraft(input)).toEqual({ status: "not-found" });
    expect(mocks.reopen).not.toHaveBeenCalled();
  });

  it("reopens nothing when the delete is refused", async () => {
    mocks.managed = [{ ...draft, latestReleaseIdentity: "release-live" }];
    expect((await deleteDraft(input)).status).toBe("refused");
    expect(mocks.reopen).not.toHaveBeenCalled();
  });
});
