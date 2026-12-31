import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PROBE = 'HYPEQUERY_IMPORT_PROBE';

describe('package entry point imports', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'hypequery-import-'));
    writeFileSync(path.join(directory, '.env'), `${PROBE}=synthetic\n`);
    vi.spyOn(process, 'cwd').mockReturnValue(directory);
    vi.resetModules();
    delete process.env[PROBE];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env[PROBE];
    rmSync(directory, { recursive: true, force: true });
  });

  it.each([
    ['@hypequery/clickhouse', () => import('./index.js')],
    ['@hypequery/clickhouse/datasets', () => import('./datasets.js')],
    ['@hypequery/clickhouse/cli', () => import('./cli/index.js')],
  ])('importing %s does not load .env from the working directory', async (_name, load) => {
    await load();
    expect(process.env[PROBE]).toBeUndefined();
  });
});
