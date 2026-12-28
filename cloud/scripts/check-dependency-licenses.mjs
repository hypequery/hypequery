#!/usr/bin/env node
// The dependency licence gate (decision 0034 §1).
//
//   node scripts/check-dependency-licenses.mjs [--print]
//
// hypequery ships under Apache-2.0, so every production dependency must carry
// a licence that lets us: permissive ones, and weak copyleft that binds only
// the dependency's own files. It reads `pnpm licenses list --prod --json` and
// fails on:
//   - a licence that is not in ALLOWED and has no entry in EXCEPTIONS;
//   - an exception nothing uses any more, so the list only holds live ones.
// Adding an exception means reading the licence and writing down why it is
// compatible. Strong copyleft (GPL, AGPL, SSPL) is never an exception.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** SPDX ids a production dependency may carry. */
export const ALLOWED = new Set([
  "0BSD",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  // Data, not code (caniuse-lite): attribution is in its package.
  "CC-BY-4.0",
  "ISC",
  "MIT",
  "MIT-0",
  // File-level copyleft: binds changes to the dependency's own files only.
  "MPL-2.0",
  "Python-2.0",
  "Unlicense",
]);

/** Packages allowed under a licence that is not in ALLOWED, each with the reason. */
export const EXCEPTIONS = [
  {
    package: /^@img\/sharp-libvips-/,
    license: "LGPL-3.0-or-later",
    reason:
      "libvips, a prebuilt shared library that sharp loads at runtime. We ship it unmodified and link to it dynamically, which the LGPL allows.",
  },
  {
    package: /^@remixicon\/react$/,
    license: "Remix Icon License 1.0",
    reason:
      "The icon set. Its licence (read 2026-12) allows using and distributing the icons as part of a larger product, and forbids selling them as an icon pack, building a competing icon library and using one as a logo. We do none of those.",
  },
];

/**
 * Whether a licence expression is allowed: any side of an OR, every side of
 * an AND. Brackets are flattened, which is right for the one-operator
 * expressions npm packages use.
 */
export function licenseAllowed(expression, allowed = ALLOWED) {
  const text = expression.replace(/[()]/g, " ").trim();
  if (!text) return false;
  return text
    .split(/\s+OR\s+/)
    .some((option) => option.split(/\s+AND\s+/).every((id) => allowed.has(id.trim())));
}

/** `report` is pnpm's JSON: licence expression → packages. */
export function checkLicenses(report, { allowed = ALLOWED, exceptions = EXCEPTIONS } = {}) {
  const refused = [];
  const used = new Set();
  for (const [license, packages] of Object.entries(report)) {
    if (licenseAllowed(license, allowed)) continue;
    for (const dependency of packages) {
      const exception = exceptions.find(
        (entry) => entry.license === license && entry.package.test(dependency.name),
      );
      if (exception) used.add(exception);
      else refused.push({ name: dependency.name, license });
    }
  }
  return {
    refused: refused.sort((a, b) => a.name.localeCompare(b.name)),
    unused: exceptions.filter((entry) => !used.has(entry)),
  };
}

function main() {
  const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const report = JSON.parse(
    execFileSync("pnpm", ["licenses", "list", "--prod", "--json"], {
      cwd: repo,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  if (process.argv.includes("--print")) {
    for (const [license, packages] of Object.entries(report).sort()) {
      console.log(`${license}: ${packages.length}`);
    }
  }
  const { refused, unused } = checkLicenses(report);
  // A prebuilt binary is installed only for the machine's platform, so an
  // exception for one may be unused here and used in the image.
  const stale = unused.filter((entry) => !entry.package.source.includes("libvips"));
  for (const { name, license } of refused) {
    console.error(`${name} is licensed ${license}, which is not an allowed licence.`);
  }
  for (const entry of stale) {
    console.error(`The exception for ${entry.package} (${entry.license}) matches nothing.`);
  }
  if (refused.length || stale.length) {
    console.error(
      "\nSee scripts/check-dependency-licenses.mjs: replace the dependency, or read its licence and add an exception with the reason.",
    );
    process.exit(1);
  }
  const count = Object.values(report).reduce((sum, packages) => sum + packages.length, 0);
  console.log(`Dependency licences: ${count} production packages, all allowed.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
