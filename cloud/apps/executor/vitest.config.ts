import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Isolation suites need a migrated Postgres; `pnpm test:isolation` runs them.
    exclude: ["**/node_modules/**", "**/dist/**", "**/*.isolation.test.ts"],
  },
});
