#!/usr/bin/env node
// The ee/ boundary (decision 0034).
//
//   node scripts/check-ee-boundary.mjs [--src <dir>] [--baseline <file>] [--print]
//
// apps/web/src/ee/ is under the commercial licence (ee/LICENSE); everything
// else is Apache-2.0. Open code may reach into ee/ only from the files listed
// in the baseline, and each of those calls sits behind an entitlement check
// (lib/entitlements), so an instance without the entitlement never runs it.
//
// It fails on:
//   - a non-test file outside ee/ that imports from ee/ and is not in the
//     baseline: add the entitlement check, then add the file with --print;
//   - a baseline entry that no longer imports from ee/, so the list only
//     holds live call sites.
// Tests are not checked: a test may import what it tests.
import fs from "node:fs";
import path from "node:path";

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : path.resolve(process.argv[index + 1]);
};
const src = arg("--src", path.join(repo, "apps/web/src"));
const baselineFile = arg("--baseline", path.join(repo, "scripts/ee-boundary-baseline.json"));

const SOURCE = /\.(ts|tsx|mjs|js)$/;
const TEST = /\.(test|spec|fixtures?)\.[a-z]+$|(^|\/)(__fixtures__|__mocks__|isolation)\//;
const IMPORT = /\b(?:from|import)\s*\(?\s*["']([^"'\n]+)["']/g;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function reachesEe(specifier, fromFile) {
  if (specifier === "@/ee" || specifier.startsWith("@/ee/")) return true;
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return false;
  const target = path.relative(src, path.resolve(path.dirname(fromFile), specifier));
  return target === "ee" || target.startsWith(`ee${path.sep}`);
}

const callers = [];
for (const file of walk(src)) {
  const relative = path.relative(src, file).split(path.sep).join("/");
  if (!SOURCE.test(relative) || TEST.test(relative) || relative.startsWith("ee/")) continue;
  const text = fs.readFileSync(file, "utf8");
  for (const match of text.matchAll(IMPORT)) {
    if (reachesEe(match[1], file)) {
      callers.push(relative);
      break;
    }
  }
}
callers.sort();

if (process.argv.includes("--print")) {
  process.stdout.write(`${JSON.stringify({ callers }, null, 2)}\n`);
  process.exit(0);
}

const baseline = JSON.parse(fs.readFileSync(baselineFile, "utf8")).callers;
const added = callers.filter((file) => !baseline.includes(file));
const gone = baseline.filter((file) => !callers.includes(file));

if (added.length || gone.length) {
  for (const file of added) {
    console.error(
      `check-ee-boundary: ${file} imports from ee/. Put the call behind an entitlement check (lib/entitlements) and add the file to scripts/ee-boundary-baseline.json.`,
    );
  }
  for (const file of gone) {
    console.error(
      `check-ee-boundary: ${file} no longer imports from ee/. Remove it from scripts/ee-boundary-baseline.json.`,
    );
  }
  process.exit(1);
}
console.log(`check-ee-boundary: ok (${callers.length} call sites into ee/)`);
