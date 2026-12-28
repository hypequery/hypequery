/**
 * Publishes the app's self-hosting guide at /docs/self-hosting. The guide is written once, in
 * cloud/docs/self-hosting, beside the code it describes and readable on GitHub. The pages are committed so the
 * website can be built from its own folder. `--check` fails when they are out of date.
 */
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { SELF_HOSTING_PAGES, renderSelfHostingPage } from './self-hosting-docs-render.mjs';

const source = new URL('../../cloud/docs/self-hosting/', import.meta.url);
const destination = new URL('../docs/self-hosting/', import.meta.url);
const check = process.argv.includes('--check');
const stale = [];

const sourceFiles = (await readdir(source)).filter((name) => name.endsWith('.md'));
const unlisted = sourceFiles.filter((name) => !(name in SELF_HOSTING_PAGES));
if (unlisted.length > 0) {
  throw new Error(`Add a title and description to SELF_HOSTING_PAGES for: ${unlisted.join(', ')}`);
}

const outputs = new Map([
  ['meta.json', `${JSON.stringify({ title: 'Self-hosting', pages: Object.values(SELF_HOSTING_PAGES).map((page) => page.slug) }, null, 2)}\n`],
]);
for (const [file, page] of Object.entries(SELF_HOSTING_PAGES)) {
  outputs.set(`${page.slug}.md`, renderSelfHostingPage(file, await readFile(new URL(file, source), 'utf8')));
}

for (const [name, content] of outputs) {
  const current = await readFile(new URL(name, destination), 'utf8').catch(() => null);
  if (current === content) continue;
  stale.push(name);
  if (!check) await writeFile(new URL(name, destination), content);
}
for (const name of await readdir(destination)) {
  if (outputs.has(name)) continue;
  stale.push(name);
  if (!check) await rm(new URL(name, destination));
}

if (check && stale.length > 0) {
  throw new Error(`docs/self-hosting is out of date (${stale.join(', ')}). Edit cloud/docs/self-hosting, then run npm run docs:self-hosting.`);
}
