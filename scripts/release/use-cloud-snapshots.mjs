// Only in a disposable Cloud checkout. Keep its independent pnpm workspace,
// existing overrides and private workspace links.
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const dir = resolve(process.argv[2]);
const state = JSON.parse(readFileSync(resolve(dir, 'state.json')));
const file = 'cloud/package.json';
const root = JSON.parse(readFileSync(file));
for (const name of Object.keys(state)) {
  root.pnpm.overrides[name] = 'file:' + relative('cloud', dir) + '/' + name.split('/')[1] + '.tgz';
}
writeFileSync(file, JSON.stringify(root, null, 2));
