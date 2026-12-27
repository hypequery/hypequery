import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { supportsColumnDefaults } from './column-defaults-support.js';

describe('supportsColumnDefaults', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'hq-column-defaults-'));
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  async function project(range?: string, installed?: string) {
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({
      dependencies: range ? { '@hypequery/clickhouse': range } : {},
    }));
    if (!installed) return;
    const packageDir = path.join(directory, 'node_modules/@hypequery/clickhouse');
    await mkdir(packageDir, { recursive: true });
    await writeFile(path.join(packageDir, 'package.json'), JSON.stringify({ version: installed }));
  }

  it('is true when init will install the package', async () => {
    expect(await supportsColumnDefaults(directory)).toBe(true);
    await project();
    expect(await supportsColumnDefaults(directory)).toBe(true);
  });

  it.each([
    ['^2.0.0', '2.16.0', false],
    ['^2.0.0', '2.17.0', true],
    ['^2.16.0', undefined, false],
    ['^2.17.0', undefined, true],
    ['workspace:*', undefined, false],
  ])('reads range %s with %s installed as %s', async (range, installed, expected) => {
    await project(range, installed);
    expect(await supportsColumnDefaults(directory)).toBe(expected);
  });
});
