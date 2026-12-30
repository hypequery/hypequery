import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { disableJsonOutput, enableJsonOutput, flushJsonOutput } from '../utils/machine-output.js';
import { createTestProject } from '../utils/upgrade/test-project.js';
import { upgradeCommand } from './upgrade.js';

const SOURCE = `import { createQueryBuilder } from '@hypequery/clickhouse';
const db = createQueryBuilder<any>({ host: 'http://localhost:8123' });
await db.rawQuery('SELECT 1');
`;

let root: string;
let stdout: string;
beforeEach(() => {
  root = createTestProject({ 'src/a.ts': SOURCE });
  stdout = '';
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  enableJsonOutput((text) => { stdout += text; });
});
afterEach(() => {
  disableJsonOutput();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});
const result = async () => { await flushJsonOutput(); return JSON.parse(stdout) as Record<string, any>; };
const source = () => readFileSync(path.join(root, 'src/a.ts'), 'utf8');

describe('upgradeCommand', () => {
  it('reports without writing and succeeds', async () => {
    await upgradeCommand(root);
    expect(source()).toBe(SOURCE);
    expect(await result()).toMatchObject({
      ok: true,
      rewritten: [],
      findings: [
        { line: 2, api: 'host', rule: 'clickhouse-host', removedIn: '@hypequery/clickhouse 3.0', fixable: true },
        { line: 3, api: 'rawQuery', rule: 'clickhouse-raw-query', fixable: false },
      ],
    });
  });

  it('exits 1 with --check, still printing the findings', async () => {
    vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); });
    await expect(upgradeCommand(root, { check: true })).rejects.toThrow('exit 1');
    expect(source()).toBe(SOURCE);
    expect(await result()).toMatchObject({ ok: false, findings: [{ api: 'host' }, { api: 'rawQuery' }] });
  });

  it('fails --check when a package it needs is not installed', async () => {
    vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); });
    rmSync(path.join(root, 'node_modules'), { recursive: true });
    writeFileSync(path.join(root, 'src/a.ts'), SOURCE.replace("host: 'http://localhost:8123'", ''));
    await expect(upgradeCommand(root, { check: true })).rejects.toThrow('exit 1');
    expect(await result()).toMatchObject({ ok: false, findings: [], unresolved: ['@hypequery/clickhouse'] });
  });

  it('rewrites only the safe uses with --write', async () => {
    await upgradeCommand(root, { write: true });
    expect(source()).toBe(SOURCE.replace('host:', 'url:'));
    expect(await result()).toMatchObject({ ok: true, rewritten: [{ api: 'host' }], findings: [{ api: 'rawQuery' }] });
  });

  it('refuses contradictory flags and a missing directory', async () => {
    await expect(upgradeCommand(root, { write: true, check: true })).rejects.toMatchObject({ code: 'USAGE' });
    await expect(upgradeCommand(path.join(root, 'missing'))).rejects.toMatchObject({ code: 'DIRECTORY_NOT_FOUND' });
  });
});
