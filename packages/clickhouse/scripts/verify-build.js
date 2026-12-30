#!/usr/bin/env node

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');
const requiredFiles = [
  'index.js',
  'index.d.ts',
  'core/query-builder.js',
];
const requiredDirs = ['core', 'types'];
const requiredIndexMarkers = ['createQueryBuilder', 'compiled', 'selectExpr'];
const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
}

check(fs.existsSync(distDir), 'Missing dist directory');

for (const file of requiredFiles) {
  check(fs.existsSync(path.join(distDir, file)), `Missing ${file}`);
}

for (const dir of requiredDirs) {
  const target = path.join(distDir, dir);
  check(fs.existsSync(target) && fs.statSync(target).isDirectory(), `Missing ${dir}/`);
}

const indexPath = path.join(distDir, 'index.js');
if (fs.existsSync(indexPath)) {
  const indexContent = fs.readFileSync(indexPath, 'utf8');
  for (const marker of requiredIndexMarkers) {
    check(indexContent.includes(marker), `dist/index.js is missing ${marker}`);
  }
}

const allFiles = [];
function walk(dir, prefix = '') {
  for (const entry of fs.readdirSync(dir)) {
    const target = path.join(dir, entry);
    const relative = path.join(prefix, entry);
    if (fs.statSync(target).isDirectory()) {
      walk(target, relative);
    } else {
      allFiles.push(relative);
    }
  }
}
if (fs.existsSync(distDir)) {
  walk(distDir);
  fs.writeFileSync(path.join(rootDir, 'dist-file-index.txt'), allFiles.join('\n'));
}

if (failures.length > 0) {
  console.error('Build verification failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log('Build verification passed.');
