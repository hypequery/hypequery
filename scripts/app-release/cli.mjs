#!/usr/bin/env node
// Releases of the self-hosted app in cloud/ (docs/release-commands.md).
//
//   node scripts/app-release/cli.mjs check
//       Every app changeset names the app. CI runs it.
//   node scripts/app-release/cli.mjs plan
//       What a push to main should do, as step outputs. Needs the full history
//       and the tags.
//   node scripts/app-release/cli.mjs notes
//       The changelog section of the version in cloud/package.json.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  changelogSection,
  changesetProblems,
  isPrerelease,
  pendingChangesets,
  releasePlan,
  tagFor,
} from "./utils/release-plan.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CHANGESETS = path.join(ROOT, "cloud/.changeset");

const git = (...args) => execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8" }).trim();
const appVersion = () =>
  JSON.parse(fs.readFileSync(path.join(ROOT, "cloud/package.json"), "utf8")).version;
const queued = () => pendingChangesets(fs.readdirSync(CHANGESETS));

function preMode() {
  const file = path.join(CHANGESETS, "pre.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).mode : undefined;
}

function check() {
  const files = Object.fromEntries(
    queued().map((name) => [name, fs.readFileSync(path.join(CHANGESETS, name), "utf8")]),
  );
  const problems = changesetProblems(files);
  for (const problem of problems) console.error(`- ${problem}`);
  if (problems.length) process.exit(1);
  console.log(`${Object.keys(files).length} app changeset(s) queued.`);
}

function plan() {
  const version = appVersion();
  const tag = tagFor(version);
  const result = releasePlan({
    version,
    changesets: queued(),
    preMode: preMode(),
    tagExists: git("tag", "--list", tag) !== "",
  });
  const outputs = {
    version: result.version,
    publish: result.publish,
    app_version: version,
    prerelease: isPrerelease(version),
    tag,
    // The commit that made this version, not a later one a retry runs on. Only
    // a release writes the changelog.
    ref: result.publish ? git("log", "-1", "--first-parent", "--format=%H", "--", "cloud/CHANGELOG.md") : "",
  };
  const text = Object.entries(outputs)
    .map(([name, value]) => `${name}=${value}\n`)
    .join("");
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, text);
  process.stdout.write(text);
}

function notes() {
  const changelog = fs.readFileSync(path.join(ROOT, "cloud/CHANGELOG.md"), "utf8");
  console.log(changelogSection(changelog, appVersion()));
}

const commands = { check, plan, notes };
const command = commands[process.argv[2]];
if (!command) {
  console.error("Usage: cli.mjs check | plan | notes");
  process.exit(1);
}
command();
