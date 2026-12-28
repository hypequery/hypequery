import { runGh } from './github-issue.mjs';
import { trustedRun } from './canary.mjs';

// Only trust manifests from the publisher workflow on this repo's main.
// In particular an artifact with the right name from a PR is insufficient.
export async function downloadState(dir, gh = runGh) {
  const repo = process.env.GITHUB_REPOSITORY;
  const api = async path => JSON.parse(await gh(['api', `repos/${repo}/actions/${path}`]));
  const { artifacts } = await api('artifacts?name=verified-canary&per_page=100');
  for (const artifact of artifacts) {
    if (artifact.expired || artifact.workflow_run?.head_branch !== 'main') continue;
    const run = await api('runs/' + artifact.workflow_run.id);
    if (!trustedRun(run, repo)) continue;
    await gh(['run', 'download', String(run.id), '--name', 'verified-canary', '--dir', dir]);
    return artifact.created_at;
  }
  return null;
}
