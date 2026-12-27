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

  async function project(range?: string, installed?: string, folder = '.') {
    const root = path.join(directory, folder);
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, 'package.json'), JSON.stringify({
      dependencies: range ? { '@hypequery/clickhouse': range } : {},
    }));
    if (!installed) return;
    const packageDir = path.join(root, 'node_modules/@hypequery/clickhouse');
    await mkdir(packageDir, { recursive: true });
    await writeFile(path.join(packageDir, 'package.json'), JSON.stringify({ version: installed }));
  }

  it('is true when init will install the package', async () => {
    expect(await supportsColumnDefaults(path.join(directory, 'analytics'), directory)).toBe(true);
    await project();
    expect(await supportsColumnDefaults(path.join(directory, 'analytics'), directory)).toBe(true);
  });

  it.each([
    ['^2.0.0', '2.16.0', false],
    ['^2.0.0', '2.17.0', true],
    ['^2.16.0', undefined, false],
    ['^2.17.0', undefined, true],
    ['workspace:*', undefined, false],
  ])('reads range %s with %s installed as %s', async (range, installed, expected) => {
    await project(range, installed);
    expect(await supportsColumnDefaults(path.join(directory, 'analytics'), directory)).toBe(expected);
  });

  describe('with the output in a workspace package', () => {
    const supported = () => supportsColumnDefaults(path.join(directory, 'packages/app/analytics'), directory);

    it.each([
      ['2.17.0', '2.16.0', false],
      ['2.16.0', '2.17.0', true],
    ])('prefers the package over the root (%s at the root, %s in the package)', async (root, app, expected) => {
      await project('^2.0.0', root);
      await project('^2.0.0', app, 'packages/app');
      expect(await supported()).toBe(expected);
    });

    it('uses the hoisted copy when the package has none of its own', async () => {
      await project('^2.0.0', '2.17.0');
      await project('^2.0.0', undefined, 'packages/app');
      expect(await supported()).toBe(true);
    });

    it('uses the nearest declared range when nothing is installed', async () => {
      await project('^2.17.0');
      await project('^2.16.0', undefined, 'packages/app');
      expect(await supported()).toBe(false);
    });

    it("doesn't assume a root install replaces an older copy in the package", async () => {
      await project();
      await project('^2.0.0', '2.16.0', 'packages/app');
      expect(await supported()).toBe(false);
    });
  });
});
