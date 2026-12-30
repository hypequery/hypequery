import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { checkCanaryTag } from './utils/npm-registry.mjs';
import { packageSpec, parsePackageList } from './utils/publishable-packages.mjs';
import { pollUntilVerified } from './utils/registry-verification.mjs';

const expected = parsePackageList(readFileSync('snapshots/expected.json', 'utf8'));
const state = JSON.parse(readFileSync('snapshots/state.json'));
for (const { name, version } of expected) {
  if (!/^@hypequery\/[a-z0-9-]+$/.test(name) ||
      version !== `0.0.0-canary-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}` ||
      state[name]?.version !== version || state[name].sha !== process.env.GITHUB_SHA) {
    throw new Error('Unexpected snapshot ' + name);
  }
  // The leading ./ matters: npm reads a bare `dir/name.tgz` as a GitHub repository.
  const file = './snapshots/' + name.split('/')[1] + '.tgz';
  execFileSync('npm', ['publish', file, '--tag', 'canary', '--access', 'public', '--provenance'], { stdio: 'inherit' });
}
execFileSync('node', ['scripts/release/verify-npm-publish.mjs', '--packages-file', 'snapshots/expected.json'], { stdio: 'inherit' });
// npm can serve the old dist-tag for minutes after the version itself resolves.
const wrongTags = await pollUntilVerified(
  Object.entries(state).map(([name, { version }]) => ({ name, version })),
  checkCanaryTag,
);
if (wrongTags.length) {
  throw new Error('Unexpected canary tags: ' + wrongTags.map(({ item, reason }) => `${packageSpec(item)} (${reason})`).join(', '));
}
