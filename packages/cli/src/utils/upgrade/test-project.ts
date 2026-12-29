import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_MODULES = fileURLToPath(new URL('../../../node_modules', import.meta.url));
/**
 * Releases before the majors, because the command runs on a project that has not
 * upgraded yet. Pinned below the workspace versions: pnpm links an equal version
 * to the workspace, which no longer has the removed APIs. clickhouse is a 2.16 canary
 * because `havingRaw()` first shipped in 2.16.0; use the release once 2.17 is out.
 */
const PACKAGES = ['clickhouse', 'datasets', 'mcp', 'react', 'serve'];

/** A project on disk with the pre-major `@hypequery/*` packages installed. */
export function createTestProject(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'hypequery-upgrade-')));
  mkdirSync(path.join(root, 'node_modules/@hypequery'), { recursive: true });
  for (const name of PACKAGES) {
    symlinkSync(path.join(NODE_MODULES, `before-majors-${name}`), path.join(root, 'node_modules/@hypequery', name), 'dir');
  }
  for (const [name, text] of Object.entries({ 'package.json': '{ "name": "fixture", "type": "module" }\n', ...files })) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}
