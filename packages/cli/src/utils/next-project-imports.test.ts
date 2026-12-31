import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateApiTemplate } from '../templates/api.js';
import { generateClientTemplate } from '../templates/client.js';
import { generateCloudTemplate } from '../templates/cloud.js';
import { generateQueriesTemplate } from '../templates/queries.js';
import { isNextProject, withoutRelativeImportExtensions } from './next-project-imports.js';

describe('isNextProject', () => {
  let root: string;
  const manifest = async (directory: string, contents: object) => {
    await mkdir(path.join(root, directory), { recursive: true });
    await writeFile(path.join(root, directory, 'package.json'), JSON.stringify(contents));
  };

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'hypequery-next-'));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it.each(['dependencies', 'devDependencies'])('finds next in %s, before the output folder exists', async (field) => {
    await manifest('.', { [field]: { next: '^16.0.0' } });
    expect(await isNextProject(path.join(root, 'src/analytics/client.ts'))).toBe(true);
  });

  it('reads the package that owns the file, not the workspace root', async () => {
    await manifest('.', { dependencies: { next: '^16.0.0' } });
    await manifest('packages/analytics', { dependencies: {} });
    expect(await isNextProject(path.join(root, 'packages/analytics/client.ts'))).toBe(false);
  });

  it('is false for other projects and unreadable manifests', async () => {
    await manifest('.', { dependencies: { hono: '^4.0.0' } });
    expect(await isNextProject(path.join(root, 'client.ts'))).toBe(false);
    await writeFile(path.join(root, 'package.json'), 'not json');
    expect(await isNextProject(path.join(root, 'client.ts'))).toBe(false);
  });
});

describe('withoutRelativeImportExtensions', () => {
  it('leaves package imports alone', () => {
    const source = "import a from 'pkg/sub.js';\nimport type { B } from '../b.js';\n";
    expect(withoutRelativeImportExtensions(source)).toBe("import a from 'pkg/sub.js';\nimport type { B } from '../b';\n");
  });

  it.each([
    ['client.ts', generateClientTemplate()],
    ['queries.ts', generateQueriesTemplate({ hasExample: false })],
    ['api.ts', generateApiTemplate()],
    ['cloud.ts', generateCloudTemplate()],
  ])('covers every relative import in %s', (_file, source) => {
    expect(source).toMatch(/'\.\/\w+\.js'/);
    expect(withoutRelativeImportExtensions(source)).not.toMatch(/['"]\.{1,2}\/[^'"]*\.js['"]/);
  });
});
