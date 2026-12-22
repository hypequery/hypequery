#!/usr/bin/env node
// Ports the hypequery app into cloud/ as exact copies from one pinned commit
// of the hypequery-cloud repository, so a review only has to read what was
// changed on purpose.
//
//   node scripts/cloud-port/cli.mjs check
//       cloud/ against the manifest. Needs no access to the source; CI runs it.
//   node scripts/cloud-port/cli.mjs copy --from <hypequery-cloud checkout> [--overwrite] <path>...
//       Copies files at the pinned commit into cloud/ and records them. It
//       refuses, writing nothing, when a file already in cloud/ differs from
//       the source, unless --overwrite is passed.
//   node scripts/cloud-port/cli.mjs verify --from <hypequery-cloud checkout>
//       check, plus: the manifest matches the pinned commit itself.
//   node scripts/cloud-port/cli.mjs status --from <hypequery-cloud checkout> [--depth N]
//       What is left to port, counted by directory.
//
// The manifest (scripts/cloud-port/manifest.json) records the pinned commit,
// every copied file's mode and blob id, the files in cloud/ that differ on
// purpose (adapted, each with a reason), the paths here that the port does not
// track (local, each with a reason) and the source paths that are not ported
// (excluded, each with a reason).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { gitBlobId } from "./lib/blob.mjs";
import { portProblems, remainingPaths, sourceProblems } from "./lib/check.mjs";
import { planCopy } from "./lib/copy-plan.mjs";
import { readSourceBlob, sourceTree, workingTree } from "./lib/git.mjs";
import { manifestShapeProblems, readManifest, writeManifest } from "./lib/manifest.mjs";
import { countByDirectory } from "./lib/status.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PORT_DIRECTORY = "cloud";
const MANIFEST = path.join(ROOT, "scripts/cloud-port/manifest.json");

function fail(problems) {
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}

function loadManifest() {
  const manifest = readManifest(MANIFEST);
  const problems = manifestShapeProblems(manifest);
  if (problems.length) fail(problems);
  return manifest;
}

function requireSource(from, manifest) {
  if (!from) fail(["--from <hypequery-cloud checkout> is required."]);
  try {
    execFileSync("git", ["-C", from, "cat-file", "-e", `${manifest.source.commit}^{commit}`], {
      stdio: "ignore",
    });
  } catch {
    fail([`${from} does not have commit ${manifest.source.commit}. Fetch it first.`]);
  }
  return sourceTree(from, manifest.source.commit);
}

function check(manifest) {
  const problems = portProblems(manifest, workingTree(ROOT, PORT_DIRECTORY));
  if (problems.length) fail(problems);
  const copies = Object.keys(manifest.files).length;
  const adapted = Object.keys(manifest.adapted).length;
  console.log(`cloud/ matches the manifest: ${copies} copied, ${adapted} adapted.`);
}

function existingBlob(file) {
  const target = path.join(ROOT, PORT_DIRECTORY, file);
  return fs.existsSync(target) ? gitBlobId(fs.readFileSync(target)) : undefined;
}

function copy(manifest, from, requested, overwrite) {
  if (!requested.length) fail(["Name at least one source path to copy."]);
  const source = requireSource(from, manifest);
  const { problems, writes, skipped } = planCopy({ manifest, source, requested, existingBlob, overwrite });
  if (problems.length) fail([...problems, "Nothing was copied."]);
  for (const { file, mode, blob } of writes) {
    const target = path.join(ROOT, PORT_DIRECTORY, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, readSourceBlob(from, blob));
    fs.chmodSync(target, mode === "100755" ? 0o755 : 0o644);
    manifest.files[file] = { mode, blob };
  }
  writeManifest(MANIFEST, manifest);
  const files = (count) => `${count} file${count === 1 ? "" : "s"}`;
  console.log(`Copied ${files(writes.length)} into cloud/${skipped ? `, skipped ${files(skipped)} excluded` : ""}.`);
}

function verify(manifest, from) {
  const problems = sourceProblems(manifest, requireSource(from, manifest));
  if (problems.length) fail(problems);
  console.log(`The manifest matches ${manifest.source.repository} at ${manifest.source.commit}.`);
  check(manifest);
}

function status(manifest, from, depth) {
  const remaining = remainingPaths(manifest, requireSource(from, manifest));
  console.log(`${remaining.length} files left to port.`);
  for (const [directory, count] of countByDirectory(remaining, depth)) {
    console.log(`${String(count).padStart(6)}  ${directory}`);
  }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: "string" },
    depth: { type: "string", default: "2" },
    overwrite: { type: "boolean", default: false },
  },
});
const [command, ...rest] = positionals;
const manifest = loadManifest();

switch (command) {
  case "check":
    check(manifest);
    break;
  case "copy":
    copy(manifest, values.from, rest, values.overwrite);
    break;
  case "verify":
    verify(manifest, values.from);
    break;
  case "status":
    status(manifest, values.from, Number(values.depth));
    break;
  default:
    fail(["Usage: cli.mjs check | copy --from <dir> [--overwrite] <path>... | verify --from <dir> | status --from <dir>"]);
}
