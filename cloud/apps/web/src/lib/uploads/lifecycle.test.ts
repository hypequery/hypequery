import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));
vi.mock("./store", () => ({ enqueueProjectDrop: vi.fn() }));

import { dropOrganizationUploads } from "./lifecycle";

function deps(projects: string[], enqueue = vi.fn(async () => 1)) {
  return {
    listUploadingProjects: vi.fn(async () => projects),
    enqueueProjectDrop: enqueue,
    log: vi.fn(),
  };
}

describe("dropOrganizationUploads", () => {
  it("queues a drop for every uploading project and logs once", async () => {
    const d = deps(["p1", "p2"]);
    await expect(dropOrganizationUploads("org", d)).resolves.toBe(2);
    expect(d.enqueueProjectDrop.mock.calls).toEqual([
      ["org", "p1"],
      ["org", "p2"],
    ]);
    expect(d.log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(d.log.mock.calls[0]![0] as string)).toMatchObject({
      event: "upload.organization_dropped",
      organizationId: "org",
      projects: 2,
      jobs: 2,
    });
  });

  it("does nothing for an organisation without uploads", async () => {
    const d = deps([]);
    await expect(dropOrganizationUploads("org", d)).resolves.toBe(0);
    expect(d.enqueueProjectDrop).not.toHaveBeenCalled();
    expect(d.log).not.toHaveBeenCalled();
  });

  it("throws when a drop can't be queued, so the deletion fails", async () => {
    const d = deps(
      ["p1"],
      vi.fn(async () => {
        throw new Error("db down");
      }),
    );
    await expect(dropOrganizationUploads("org", d)).rejects.toThrow("db down");
  });
});
