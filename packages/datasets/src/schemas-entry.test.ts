import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as root from './index.js';
import * as schemas from './schemas.js';

/** Packages a source module loads, following its relative imports and skipping type-only ones. */
function loadedPackages(entry: string): Set<string> {
  const packages = new Set<string>();
  const seen = new Set<string>();
  const queue = [entry];
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const statements = readFileSync(file, 'utf8')
      .matchAll(/^(?:import|export)\s+(type\s+)?(?:[^'";]*?from\s+)?'([^']+)'/gm);
    for (const [, typeOnly, specifier] of statements) {
      if (typeOnly) continue;
      if (specifier.startsWith('.')) queue.push(resolve(dirname(file), specifier.replace(/\.js$/, '.ts')));
      else packages.add(specifier);
    }
  }
  return packages;
}

describe('@hypequery/datasets/schemas entry', () => {
  it('is the only entry that exports Zod-backed values', () => {
    const names = Object.keys(schemas);
    expect(names).toContain('generateDatasetTools');
    expect(names.filter(name => name in root)).toEqual([]);
  });

  it('keeps Zod out of the root entry', () => {
    const source = (name: string) => fileURLToPath(new URL(name, import.meta.url));
    expect([...loadedPackages(source('./schemas.ts'))]).toContain('zod');
    expect([...loadedPackages(source('./index.ts'))].filter(name => name.startsWith('zod'))).toEqual([]);
  });
});
