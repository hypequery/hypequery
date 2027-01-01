import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Names the package that owns a file, from its nearest named `package.json`.
 * Works for `node_modules`, pnpm's store and symlinked workspace packages alike.
 */
export function createPackageLookup(): (file: string) => string | undefined {
  const byDirectory = new Map<string, string | undefined>();

  const lookup = (directory: string): string | undefined => {
    if (byDirectory.has(directory)) return byDirectory.get(directory);
    let name: string | undefined;
    try {
      const parsed = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8')) as { name?: unknown };
      if (typeof parsed.name === 'string') name = parsed.name;
    } catch {
      // No readable package.json here; the parent decides.
    }
    const parent = path.dirname(directory);
    const result = name ?? (parent === directory ? undefined : lookup(parent));
    byDirectory.set(directory, result);
    return result;
  };

  return (file) => lookup(path.dirname(file));
}
