import { defineConfig } from "vitest/config";

/** Tenant and organisation isolation against a real, migrated Postgres. */
export default defineConfig({
  test: {
    include: ["src/**/*.isolation.test.ts"],
    // One database is shared by every file, so files run one at a time.
    fileParallelism: false,
  },
});
