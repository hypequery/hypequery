import { readFileSync } from 'node:fs';
import { downloadState } from './utils/canary-state.mjs';
import { upsertReleaseFailureIssue } from './utils/github-issue.mjs';
import { npmView } from './utils/npm-registry.mjs';
import { eventMarker } from './utils/release-issue.mjs';
import { heartbeatStale } from './utils/canary.mjs';

const date = await downloadState('baseline');
const problems = [];
if (heartbeatStale(date)) {
  problems.push('No verified nightly comparison in 72 hours. Last check ' + (date ?? 'missing'));
}
if (date) {
  const state = JSON.parse(readFileSync('baseline/state.json'));
  for (const [name, { version }] of Object.entries(state)) {
    if (await npmView(name, ['dist-tags.canary']) !== version) {
      problems.push(`${name}@canary does not point to ${version}`);
    }
  }
}
if (problems.length) {
  const marker = eventMarker('canary-health:' + problems.join('|'));
  const url = `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  const markdown = [marker, '### Canary verification overdue or dist-tag mismatch', ...problems, url].join('\n\n');
  await upsertReleaseFailureIssue({ marker, markdown });
  throw new Error(problems.join('\n'));
}
