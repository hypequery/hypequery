import { describe, expect, it, vi } from "vitest";

const set = vi.fn();
vi.mock("@/db", () => ({
  db: {
    update: () => ({
      set: (values: unknown) => {
        set(values);
        return { where: () => ({ returning: async () => [{ id: "t-1" }] }) };
      },
    }),
  },
}));

import { deleteEmbedTenant } from "./store";

describe("removing a tenant", () => {
  it("tombstones the row and clears its context note", async () => {
    expect(await deleteEmbedTenant("proj-1", "t-1")).toBe(true);
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false, contextNote: null, removedAt: expect.any(Date) }),
    );
  });
});
