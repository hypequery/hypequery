import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Resolves the `@/` alias the app uses, so a test can import a real module
 * instead of mocking every one its subject imports. Existing tests are
 * unaffected: a `vi.mock` factory still takes precedence over resolution.
 */
export default defineConfig({
  // The runtime Next compiles components with, so a .tsx test can render them.
  esbuild: { jsx: "automatic" },
  test: {
    setupFiles: ["./vitest.setup.ts"],
    // Isolation suites need a migrated Postgres; `pnpm test:isolation` runs them.
    exclude: ["**/node_modules/**", "**/.next/**", "**/*.isolation.test.ts"],
    // The suites describe our hosted deployment unless a test says otherwise
    // (decision 0034): with no region the app is a self-hosted instance.
    env: { HYPEQUERY_CLOUD_REGION: "test" },
  },
  resolve: {
    alias: {
      "@": path.join(path.dirname(fileURLToPath(import.meta.url)), "src"),
      // The shared chat components and protocol, from source like the app (tsconfig paths).
      "@hypequery/embed/internal/protocol": path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../packages/embed/src/protocol.ts",
      ),
      "@hypequery/embed/internal/ui": path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../packages/embed/src/ui/index.ts",
      ),
      "@hypequery/embed/internal/dashboard-lib": path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../packages/embed/src/ui/dashboard/lib",
      ),
      "@hypequery/embed/internal/dashboard": path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../packages/embed/src/ui/dashboard/internal.ts",
      ),
      "@hypequery/embed/internal/frame": path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../packages/embed/src/frame.tsx",
      ),
      "@hypequery/embed/internal/charts": path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../packages/embed/src/charts/index.ts",
      ),
      // The onboarding engine, from source like the app (tsconfig paths).
      "@hypequery/onboard-engine": path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../packages/onboard-engine/src",
      ),
    },
  },
});
