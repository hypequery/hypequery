/**
 * Works with `specs/cloud-api/operations-v1.json`, which the app in `cloud/`
 * generates from its operation registry (`cloud/apps/web/src/lib/operations`).
 *
 *   node codegen/spec.ts update                 regenerate the client from the committed spec
 *   node codegen/spec.ts check  <path-or-url>   exit 1 and list the drift from another copy
 *   node codegen/spec.ts update <path-or-url>   take another copy and regenerate the client
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { GENERATED_PATH, SPEC_PATH, SPEC_SOURCE_PATH } from './paths.ts';
import { assertSpec, renderClientModule } from './render.ts';
import { diffSpecs, formatDiff, isEmptyDiff } from './spec-diff.ts';

async function readSource(location: string): Promise<string> {
  if (/^https?:\/\//.test(location)) {
    const response = await fetch(location);
    if (!response.ok) throw new Error(`GET ${location} returned ${response.status}.`);
    return response.text();
  }
  return readFileSync(location, 'utf8');
}

async function main(): Promise<number> {
  const [command, given] = process.argv.slice(2);
  const location = given ?? (command === 'update' ? SPEC_PATH : undefined);
  if ((command !== 'check' && command !== 'update') || !location) {
    console.error('Usage: node codegen/spec.ts <check <path-or-url> | update [path-or-url]>');
    return 2;
  }
  const text = await readSource(location);
  const next: unknown = JSON.parse(text);
  assertSpec(next);
  const current: unknown = JSON.parse(readFileSync(SPEC_PATH, 'utf8'));
  assertSpec(current);
  const diff = diffSpecs(current, next);

  if (command === 'check') {
    if (isEmptyDiff(diff)) {
      console.log('specs/cloud-api/operations-v1.json matches.');
      return 0;
    }
    console.error(`specs/cloud-api/operations-v1.json differs from ${location}:\n${formatDiff(diff)}`);
    console.error(`\nRun \`pnpm --filter @hypequery/cloud-client spec:update ${location}\` to take that copy.`);
    return 1;
  }

  const specText = text.endsWith('\n') ? text : `${text}\n`;
  writeFileSync(SPEC_PATH, specText);
  writeFileSync(SPEC_SOURCE_PATH, `${JSON.stringify({
    note: 'Written by `pnpm --filter @hypequery/cloud-client spec:update`. Do not edit operations-v1.json by hand: change the operations in cloud/apps/web/src/lib/operations, then see README.md.',
    sha256: createHash('sha256').update(specText).digest('hex'),
  }, null, 2)}\n`);
  writeFileSync(GENERATED_PATH, renderClientModule(next));
  console.log(isEmptyDiff(diff) ? 'No operation changes; files rewritten.' : formatDiff(diff));
  console.log('Updated the spec and src/generated/operations.ts. Add a changeset for @hypequery/cloud-client.');
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
