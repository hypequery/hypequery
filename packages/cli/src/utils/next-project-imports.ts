import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { findProjectRoot } from './project-root.js';

/** Whether the package that owns `filePath` depends on Next.js. */
export async function isNextProject(filePath: string): Promise<boolean> {
  try {
    const manifest = path.join(await findProjectRoot(filePath), 'package.json');
    const { dependencies, devDependencies } = JSON.parse(await readFile(manifest, 'utf8'));
    return Boolean(dependencies?.next ?? devDependencies?.next);
  } catch {
    return false;
  }
}

/**
 * Drops `.js` from relative imports. Next.js can't resolve `./client.js` to
 * `client.ts`; NodeNext projects need the extension, so only use this for Next.js.
 */
export function withoutRelativeImportExtensions(source: string): string {
  return source.replace(/(\bfrom '\.{1,2}\/[^']*)\.js'/g, "$1'");
}
