import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// pnpm resolves workspace ranges concurrently. Sort only unordered maps.
// Conditional export order is significant.
export function canonicalManifest(bytes) {
  const pkg = JSON.parse(bytes);
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    if (pkg[field]) pkg[field] = Object.fromEntries(Object.entries(pkg[field]).sort(([a], [b]) => a.localeCompare(b)));
  }
  return Buffer.from(JSON.stringify(pkg));
}

// Ignore archive order, ownership, compression and timestamps.
export function packHash(file) {
  const dir = mkdtempSync(join(tmpdir(), 'canary-'));
  try {
    execFileSync('tar', ['-xzf', file, '-C', dir]);
    const hash = createHash('sha256');
    for (const path of readdirSync(dir, { recursive: true }).sort()) {
      const entry = join(dir, path);
      const stat = lstatSync(entry);
      if (stat.isDirectory()) continue;
      if (!stat.isFile()) throw new Error('Unsupported entry ' + path);
      const bytes = readFileSync(entry);
      const content = path === 'package/package.json' ? canonicalManifest(bytes) : bytes;
      hash.update(JSON.stringify([path, content.length, stat.mode & 0o111]));
      hash.update(content);
    }
    return hash.digest('hex');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
