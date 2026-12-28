// Execute last in an ephemeral build checkout. Restore source manifests
// even on failure. No Changesets files or stable publish commands are used.
import { execFileSync } from 'node:child_process';
import { packHash } from './utils/pack-hash.mjs';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { planSnapshots, snapshotManifest } from './utils/canary.mjs';
import { isPublishable } from './utils/publishable-packages.mjs';
import { readWorkspacePackages } from './utils/workspace-packages.mjs';

const output = resolve(process.argv[2]);
const baseline = process.argv[3];
const previous = baseline && existsSync(baseline) ? JSON.parse(readFileSync(baseline)) : {};
const { GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_SHA } = process.env;
if (!GITHUB_RUN_ID || !GITHUB_RUN_ATTEMPT || !GITHUB_SHA) throw new Error('Missing Actions run identity');
const version = `0.0.0-canary-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}`;
const packages = readWorkspacePackages().filter(isPublishable);
mkdirSync(output, { recursive: true });

function pack(pkg) {
  const file = join(output, pkg.name.split('/')[1] + '.tgz');
  execFileSync('pnpm', ['pack', '--out', file], { cwd: pkg.dir });
  return file;
}

for (const pkg of packages) {
  pkg.hash = packHash(pack(pkg));
}
const { state, expected } = planSnapshots(packages, previous, version, GITHUB_SHA);
console.log('Canary batch', expected);
const originals = new Map();
try {
  for (const pkg of packages) {
    const file = join(pkg.dir, 'package.json');
    const original = readFileSync(file, 'utf8');
    originals.set(file, original);
    writeFileSync(file, JSON.stringify(snapshotManifest(JSON.parse(original), state), null, 2));
  }
  for (const pkg of packages) {
    const file = pack(pkg);
    // Cloud installs every package from this checkout. Only selected files
    // are sent to npm. Unchanged dependencies reuse their verified versions.
    const packed = JSON.parse(execFileSync('tar', ['-xOf', file, 'package/package.json']));
    if (packed.name !== pkg.name || packed.version !== state[pkg.name].version) {
      throw new Error(`Unexpected snapshot in ${file}`);
    }
  }
} finally {
  for (const [file, original] of originals) writeFileSync(file, original);
  // MCP prepack regenerates two tracked files.
  execFileSync('node', ['packages/mcp-server/scripts/generate-version.mjs']);
}
writeFileSync(join(output, 'state.json'), JSON.stringify(state, null, 2));
writeFileSync(join(output, 'expected.json'), JSON.stringify(expected, null, 2));
