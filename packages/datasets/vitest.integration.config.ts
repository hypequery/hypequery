import { defineConfig } from 'vitest/config';
import baseConfig from './vitest.config';

export default defineConfig({
  ...baseConfig,
  test: {
    ...(baseConfig.test ?? {}),
    include: ['src/tests/integration/**/*.test.ts'],
    // HYPEQUERY_TEST_PARAMETER_BINDING=server reruns the suite with server-side binding.
    setupFiles: ['./src/tests/support/server-binding.setup.ts'],
    exclude: [],
    threads: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
