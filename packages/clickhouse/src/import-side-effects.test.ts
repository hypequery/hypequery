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

  it('importing @hypequery/clickhouse does not load .env from the working directory', async () => {
    await import('./index.js');
    expect(process.env[PROBE]).toBeUndefined();
  });
});
