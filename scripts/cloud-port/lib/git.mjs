import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { gitBlobId, gitFileMode } from "./blob.mjs";

function git(cwd, args, options = {}) {
  return execFileSync("git", ["-C", cwd, ...args], { maxBuffer: 1 << 30, ...options });
}

/**
 * Every file in `repository` at `commit`, as path → { mode, blob }. Symbolic
 * links and submodules are refused: the port copies regular files only.
 */
export function sourceTree(repository, commit) {
  const output = git(repository, ["ls-tree", "-r", "-z", "--full-tree", commit]).toString("utf8");
  const tree = new Map();
  for (const record of output.split("\0")) {
    if (!record) continue;
    const [meta, file] = record.split("\t");
    const [mode, type, blob] = meta.split(" ");
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
      throw new Error(`${file} at ${commit} is a ${type} with mode ${mode}; only regular files can be copied.`);
    }
    tree.set(file, { mode, blob });
  }
  return tree;
}

export function readSourceBlob(repository, blob) {
  return git(repository, ["cat-file", "blob", blob]);
}

/**
 * The files under `directory` in the working tree, as path (relative to
 * `directory`) → { mode, blob }. Tracked and untracked files both count, and
 * ignored files do not, so the check sees what a commit would contain.
 */
export function workingTree(root, directory) {
  const listed = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", directory])
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
  const tree = new Map();
  for (const file of new Set(listed)) {
    const absolute = path.join(root, file);
    if (!fs.existsSync(absolute)) continue; // deleted but not yet staged
    const stat = fs.lstatSync(absolute);
    const relative = path.posix.relative(directory, file);
    if (!stat.isFile()) throw new Error(`${file} is not a regular file.`);
    tree.set(relative, { mode: gitFileMode(stat.mode), blob: gitBlobId(fs.readFileSync(absolute)) });
  }
  return tree;
}
