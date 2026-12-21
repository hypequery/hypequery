/**
 * The source keeps the app's extensionless relative imports (`./introspection`),
 * which bundlers resolve but Node's ESM loader doesn't. This adds `.js` to each
 * relative specifier in the emitted JavaScript and declarations, so the
 * published package loads in plain Node (the hypequery CLI).
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(process.argv[2] ?? "dist");
const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"']+)\2/g;

function rewrite(file) {
  const source = readFileSync(file, "utf8");
  const output = source.replace(SPECIFIER, (match, prefix, quote, specifier) => {
    if (/\.(m?js|json)$/.test(specifier)) return match;
    const target = resolve(dirname(file), specifier);
    const isDirectory = statSync(target, { throwIfNoEntry: false })?.isDirectory();
    return `${prefix}${quote}${specifier}${isDirectory ? "/index.js" : ".js"}${quote}`;
  });
  if (output !== source) writeFileSync(file, output);
}

function walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (/\.(js|d\.ts)$/.test(entry.name)) rewrite(path);
  }
}

walk(root);
