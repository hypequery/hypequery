// Bundles the Markdown posts in content/blog into src/generated/seed-posts.json.
//
// A Cloudflare Worker has no project files at runtime, so pages that render
// there (the hourly homepage refresh, an unknown /blog/<slug>) read this copy
// instead of the disk. Runs before `dev`, `build` and `test`; the output is
// not committed.
import fs from 'node:fs';
import path from 'node:path';
import { readSeedPostsFromDisk } from '../src/lib/blog-seed';

const out = path.join(process.cwd(), 'src/generated/seed-posts.json');
const posts = readSeedPostsFromDisk();
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(posts));
console.log(`seed posts: wrote ${posts.length} to ${path.relative(process.cwd(), out)}`);
