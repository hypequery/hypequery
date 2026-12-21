import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Isolation suites need a migrated Postgres; `pnpm test:isolation` runs them.
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/*.isolation.test.ts",
      // Port-only: decrypts what apps/web's ciphers encrypt, and apps/web is not
      // in cloud/ yet. Drop this line with the PR that ports apps/web/src/lib/secrets.
      "src/secrets.test.ts",
    ],
  },
});
