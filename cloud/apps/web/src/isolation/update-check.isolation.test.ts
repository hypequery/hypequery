import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/db";
import { updateStore } from "@/lib/self-hosted/update-store";

/** The newest release is one row that every check replaces. */
describe("the update check's store", () => {
  const clear = () => db.execute(sql`DELETE FROM instance_state WHERE key = 'newest_release'`);
  beforeEach(async () => {
    await clear();
  });
  afterEach(async () => {
    await clear();
  });

  it("is empty before the first check, then keeps the latest answer", async () => {
    await expect(updateStore.read()).resolves.toBeNull();
    await updateStore.write("1.0.0-rc.1");
    await updateStore.write("1.0.0");
    await expect(updateStore.read()).resolves.toBe("1.0.0");
  });
});
