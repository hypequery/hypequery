#!/usr/bin/env node
/**
 * Uploads screenshots for a pull request and prints the Markdown to paste in
 * its description: `node scripts/pr-screenshots.mjs <pr> <image>...`.
 *
 * GitHub's API can't attach images to a PR. They are committed to
 * `refs/screenshots/prs`, which is not a branch: nothing builds it, a clone
 * doesn't fetch it and it is never merged. This repository is public, so the
 * images are too: use made-up people and demo data only.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REF = 'refs/screenshots/prs';
const [pr, ...images] = process.argv.slice(2);

function fail(message) {
  console.error(`pr-screenshots: ${message}`);
  process.exit(1);
}

if (!/^\d+$/.test(pr ?? '') || images.length === 0) {
  fail('Usage: node scripts/pr-screenshots.mjs <pr number> <image>...');
}
const names = images.map(image => path.basename(image));
for (const [index, image] of images.entries()) {
  if (!existsSync(image)) fail(`${image} does not exist.`);
  if (!/^[\w.-]+\.(png|jpe?g|gif|webp)$/i.test(names[index])) {
    fail(`${names[index]}: use a .png, .jpg, .gif or .webp named with letters, digits, "-" and "_".`);
  }
}
if (new Set(names).size !== names.length) fail('Two images have the same file name.');

const scratch = mkdtempSync(path.join(tmpdir(), 'pr-screenshots-'));
// An index of its own, so nothing staged in this checkout is touched.
const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, 'index') };
const git = (...args) => execFileSync('git', args, { env, encoding: 'utf8' }).trim();

try {
  const repository = git('remote', 'get-url', 'origin').match(/github\.com[:/](.+?)(?:\.git)?$/)?.[1];
  if (!repository) fail('origin is not a GitHub repository.');

  const parent = git('ls-remote', 'origin', REF).split(/\s/)[0];
  if (parent) {
    git('fetch', '--quiet', '--no-tags', 'origin', REF);
    git('read-tree', parent);
  }
  for (const [index, image] of images.entries()) {
    const blob = git('hash-object', '-w', '--no-filters', path.resolve(image));
    git('update-index', '--add', '--cacheinfo', `100644,${blob},${pr}/${names[index]}`);
  }
  const commit = git('commit-tree', git('write-tree'), ...(parent ? ['-p', parent] : []), '-m', `Screenshots for #${pr}`);
  // Refused if someone else added screenshots since the read above: run it again.
  git('push', '--quiet', 'origin', `${commit}:${REF}`);

  for (const name of names) {
    const alt = path.parse(name).name.replace(/[-_]+/g, ' ');
    console.log(`![${alt}](https://raw.githubusercontent.com/${repository}/${commit}/${pr}/${name})`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
