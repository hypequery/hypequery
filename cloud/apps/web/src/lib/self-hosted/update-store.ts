import { sql } from "drizzle-orm";

import { db } from "@/db";

import type { UpdateStore } from "./update-check";

const NEWEST_RELEASE_KEY = "newest_release";

/** One row in `instance_state`, shared by every replica. */
export const updateStore: UpdateStore = {
  async read() {
    const result = await db.execute(
      sql`SELECT value FROM instance_state WHERE key = ${NEWEST_RELEASE_KEY}`,
    );
    const value = result.rows[0]?.value;
    return typeof value === "string" ? value : null;
  },

  async write(version) {
    await db.execute(sql`
      INSERT INTO instance_state (key, value) VALUES (${NEWEST_RELEASE_KEY}, ${version})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
    `);
  },
};
