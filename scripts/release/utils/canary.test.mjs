import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heartbeatStale, planSnapshots, snapshotManifest, trustedRun } from './canary.mjs';
import { canonicalManifest } from './pack-hash.mjs';
import { checkCanaryTag } from './npm-registry.mjs';
import { pollUntilVerified } from './registry-verification.mjs';
import { failureMarker } from './release-issue.mjs';

const packages = [
  { name: 'cli', hash: 'a', optionalDependencies: { server: '*' } },
  { name: 'server', hash: 'b', dependencies: { protocol: 'workspace:^', external: '^1' } },
  { name: 'protocol', hash: 'c' },
  { name: 'react', hash: 'd', peerDependencies: { protocol: '*' } },
];
const first = planSnapshots(packages, {}, 'v1', 'first');

test('bootstrap publishes all, a repeat publishes nothing and retains the original SHA', () => {
  assert.equal(first.expected.length, 4);
  assert.deepEqual(planSnapshots(packages, first.state, 'v2', 'second'), { state: first.state, expected: [] });
});

test('protocol changes propagate transitively to runtime consumers, preserving peers', () => {
  const next = structuredClone(packages);
  next[2].hash = 'changed';
  const { state, expected } = planSnapshots(next, first.state, 'v2', 'second');
  assert.deepEqual(expected.map(p => p.name), ['cli', 'server', 'protocol']);
  assert.deepEqual(snapshotManifest(next[1], state).dependencies, { protocol: 'v2', external: '^1' });
  assert.equal(snapshotManifest(next[3], state).peerDependencies.protocol, '*');
  assert.equal(state.react.sha, 'first');
});

test('leaf changes reuse the existing dependency snapshot', () => {
  const next = structuredClone(packages);
  next[0].hash = 'new';
  const { expected, state } = planSnapshots(next, first.state, 'v2', 'second');
  assert.deepEqual(expected, [{ name: 'cli', version: 'v2' }]);
  assert.equal(snapshotManifest(next[0], state).optionalDependencies.server, 'v1');
});

test('the CLI follows what init scaffolds and records every version it was built with', () => {
  const cli = { name: '@hypequery/cli', hash: 'a' };
  const clickhouse = { name: '@hypequery/clickhouse', hash: 'b' };
  const react = { name: '@hypequery/react', hash: 'c' };
  const { state } = planSnapshots([cli, clickhouse, react], {}, 'v1', 'first');

  const cliOnly = planSnapshots([{ ...cli, hash: 'new' }, clickhouse, react], state, 'v2', 'second');
  assert.deepEqual(cliOnly.expected, [{ name: '@hypequery/cli', version: 'v2' }]);
  assert.deepEqual(snapshotManifest(cli, cliOnly.state).canaryVersions, {
    '@hypequery/cli': 'v2', '@hypequery/clickhouse': 'v1', '@hypequery/react': 'v1',
  });
  assert.equal(snapshotManifest(clickhouse, cliOnly.state).canaryVersions, undefined);

  const names = (changed) => planSnapshots(changed, state, 'v2', 'second').expected.map(p => p.name);
  assert.deepEqual(names([cli, { ...clickhouse, hash: 'new' }, react]), ['@hypequery/cli', '@hypequery/clickhouse']);
  assert.deepEqual(names([cli, clickhouse, { ...react, hash: 'new' }]), ['@hypequery/react']);
});

test('a canary tag that lags its publish is retried, one that never moves fails', async () => {
  const tags = ['v1', 'v1', 'v2'];
  const check = (item, options) => checkCanaryTag(item, options, async () => tags.length > 1 ? tags.shift() : tags[0]);
  const sleep = async () => {};
  assert.deepEqual(await pollUntilVerified([{ name: 'cli', version: 'v2' }], check, { sleep }), []);
  let now = 0;
  const [failed] = await pollUntilVerified([{ name: 'cli', version: 'v3' }], check, {
    timeoutMs: 60_000, now: () => now, sleep: async (ms) => { now += ms; },
  });
  assert.equal(failed.reason, 'canary points to v2');
});

test('ignore dependency insertion order but preserve conditional exports ordering', () => {
  for (const field of ['dependencies', 'exports']) {
    const a = canonicalManifest(JSON.stringify({ [field]: { a: 'x', b: 'y' } }));
    const b = canonicalManifest(JSON.stringify({ [field]: { b: 'y', a: 'x' } }));
    assert.equal(a.equals(b), field === 'dependencies');
  }
});

test('trust only the main publisher, with a 72 hour heartbeat', () => {
  const run = { path: '.github/workflows/ci.yml', head_branch: 'main', head_repository: { full_name: 'org/core' }, event: 'schedule' };
  assert.ok(trustedRun(run, 'org/core'));
  for (const change of [{ event: 'pull_request' }, { head_branch: 'dev' }, { path: 'other' }]) {
    assert.ok(!trustedRun({ ...run, ...change }, 'org/core'));
  }
  assert.ok(!trustedRun(run, 'fork/core'));
  assert.ok(heartbeatStale(null));
  assert.ok(heartbeatStale('2026-01-01', Date.parse('2026-01-05')));
  assert.ok(!heartbeatStale('2026-01-01', Date.parse('2026-01-04')));
});

test('group repeated canary misses by package, stable misses by exact version', () => {
  const marker = (job, version) => failureMarker(job, [{ name: 'cli', version }], true);
  assert.equal(marker('canary-release', '1'), marker('canary-release', '2'));
  assert.notEqual(marker('release', '1'), marker('release', '2'));
  assert.notEqual(failureMarker('release', [], true), failureMarker('release', [], false));
});
