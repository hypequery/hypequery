import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_MODULES = fileURLToPath(new URL('../../../node_modules', import.meta.url));

/** A project on disk that resolves `@hypequery/*` to this workspace's packages. */
export function createTestProject(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'hypequery-upgrade-')));
  symlinkSync(NODE_MODULES, path.join(root, 'node_modules'), 'dir');
  for (const [name, text] of Object.entries({ 'package.json': '{ "name": "fixture", "type": "module" }\n', ...files })) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}
