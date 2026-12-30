import { defineConfig } from 'vitest/config';
import baseConfig from './vitest.config';

export default defineConfig({
  ...baseConfig,
  test: {
    ...(baseConfig.test ?? {}),
    include: ['src/tests/integration/**/*.test.ts'],
    // HYPEQUERY_TEST_PARAMETER_BINDING=client reruns the suite with values rendered into the SQL.
    setupFiles: ['./src/tests/support/client-binding.setup.ts'],
    exclude: [],
    threads: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
