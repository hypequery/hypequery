import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { gitBlobId, gitFileMode } from "./blob.mjs";
import { readSourceBlob, sourceTree, workingTree } from "./git.mjs";
import { manifestShapeProblems } from "./manifest.mjs";
import { exclusionFor, isUnder } from "./paths.mjs";
import { countByDirectory } from "./status.mjs";

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

function repository() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-port-"));
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "test");
  git(dir, "config", "core.autocrlf", "false");
  return dir;
}

describe("paths", () => {
  it("matches a path itself and files inside it, not siblings that share a prefix", () => {
    assert.equal(isUnder("infra/gcp", "infra/gcp"), true);
    assert.equal(isUnder("infra/gcp/main.tf", "infra/gcp"), true);
    assert.equal(isUnder("infra/gcpx/main.tf", "infra/gcp"), false);
    assert.equal(exclusionFor([{ path: "docs/runbooks", reason: "r" }], "docs/runbooks/a.md")?.path, "docs/runbooks");
    assert.equal(exclusionFor([{ path: "docs/runbooks", reason: "r" }], "docs/a.md"), undefined);
  });
});

describe("countByDirectory", () => {
  it("groups by leading segments, largest first", () => {
    assert.deepEqual(countByDirectory(["apps/web/a.ts", "apps/web/b/c.ts", "apps/executor/x.ts", "LICENSE"], 2), [
      ["apps/web/", 2],
      ["LICENSE", 1],
      ["apps/executor/", 1],
    ]);
  });
});

describe("manifestShapeProblems", () => {
  it("accepts a complete manifest and names each malformed part", () => {
    const good = {
      source: { repository: "o/r", commit: "c".repeat(40) },
      excluded: [{ path: "infra", reason: "Hosted" }],
      adapted: { "README.md": "Core's own" },
      files: { LICENSE: { mode: "100644", blob: "a".repeat(40) } },
    };
    assert.deepEqual(manifestShapeProblems(good), []);
    const bad = {
      source: { repository: "o/r", commit: "abc" },
      excluded: [{ path: "infra" }],
      adapted: { "README.md": "" },
      files: { LICENSE: { mode: "120000", blob: "a".repeat(40) } },
    };
    assert.equal(manifestShapeProblems(bad).length, 4);
  });
});

describe("git helpers", () => {
  it("compute the same blob ids and modes as git, for the source and the working tree", () => {
    const dir = repository();
    fs.mkdirSync(path.join(dir, "cloud/bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "cloud/LICENSE"), "Apache\n");
    fs.writeFileSync(path.join(dir, "cloud/bin/run.sh"), "#!/bin/sh\n");
    fs.chmodSync(path.join(dir, "cloud/bin/run.sh"), 0o755);
    fs.writeFileSync(path.join(dir, "outside.txt"), "not ported\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    const commit = git(dir, "rev-parse", "HEAD");

    const source = sourceTree(dir, commit);
    const license = source.get("cloud/LICENSE");
    assert.equal(license.blob, git(dir, "hash-object", "cloud/LICENSE"));
    assert.equal(license.blob, gitBlobId(Buffer.from("Apache\n")));
    assert.equal(source.get("cloud/bin/run.sh").mode, "100755");
    assert.equal(readSourceBlob(dir, license.blob).toString(), "Apache\n");

    fs.writeFileSync(path.join(dir, "cloud/new.txt"), "untracked\n");
    fs.writeFileSync(path.join(dir, "cloud/.gitignore"), "ignored.txt\n");
    fs.writeFileSync(path.join(dir, "cloud/ignored.txt"), "ignored\n");
    const working = workingTree(dir, "cloud");
    assert.deepEqual([...working.keys()].sort(), [".gitignore", "LICENSE", "bin/run.sh", "new.txt"]);
    assert.deepEqual(working.get("bin/run.sh"), source.get("cloud/bin/run.sh"));
  });

  it("refuses a symbolic link in the source", () => {
    const dir = repository();
    fs.writeFileSync(path.join(dir, "target"), "x");
    fs.symlinkSync("target", path.join(dir, "link"));
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    assert.throws(() => sourceTree(dir, "HEAD"), /link at HEAD is a blob with mode 120000/);
  });

  it("maps permission bits to git modes", () => {
    assert.equal(gitFileMode(0o100644), "100644");
    assert.equal(gitFileMode(0o100755), "100755");
  });
});
