import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { npmView } from './utils/npm-registry.mjs';
import { parsePackageList } from './utils/publishable-packages.mjs';

const expected = parsePackageList(readFileSync('snapshots/expected.json', 'utf8'));
const state = JSON.parse(readFileSync('snapshots/state.json'));
for (const { name, version } of expected) {
  if (!/^@hypequery\/[a-z0-9-]+$/.test(name) ||
      version !== `0.0.0-canary-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}` ||
      state[name]?.version !== version || state[name].sha !== process.env.GITHUB_SHA) {
    throw new Error('Unexpected snapshot ' + name);
  }
  const file = 'snapshots/' + name.split('/')[1] + '.tgz';
  execFileSync('npm', ['publish', file, '--tag', 'canary', '--access', 'public', '--provenance'], { stdio: 'inherit' });
}
execFileSync('node', ['scripts/release/verify-npm-publish.mjs', '--packages-file', 'snapshots/expected.json'], { stdio: 'inherit' });
for (const [name, { version }] of Object.entries(state)) {
  if (await npmView(name, ['dist-tags.canary']) !== version) throw new Error('Unexpected canary tag for ' + name);
}
