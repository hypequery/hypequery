import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { portProblems, remainingPaths, sourceProblems } from "./check.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);

function manifest(overrides = {}) {
  return {
    source: { repository: "hypequery/hypequery-cloud", commit: "c".repeat(40) },
    excluded: [{ path: "infra/gcp", reason: "Hosted deployment" }],
    adapted: {},
    files: { LICENSE: { mode: "100644", blob: A } },
    ...overrides,
  };
}

const tree = (entries) => new Map(Object.entries(entries));

describe("portProblems", () => {
  it("accepts exact copies and adapted files", () => {
    const m = manifest({ adapted: { "README.md": "Core's own introduction" } });
    const t = tree({ LICENSE: { mode: "100644", blob: A }, "README.md": { mode: "100644", blob: B } });
    assert.deepEqual(portProblems(m, t), []);
  });

  it("accepts any file under a local path, but not a copy or an adapted file there", () => {
    const local = [{ path: ".changeset", reason: "Unreleased changes" }];
    const t = tree({ LICENSE: { mode: "100644", blob: A }, ".changeset/a.md": { mode: "100644", blob: B } });
    assert.deepEqual(portProblems(manifest({ local }), t), []);
    assert.equal(portProblems(manifest(), t).length, 1);
    assert.deepEqual(portProblems(manifest({ local, adapted: { ".changeset/a.md": "Edited" } }), t), [
      ".changeset/a.md is in the manifest and covered by local .changeset.",
    ]);
  });

  it("reports an edited copy, a wrong mode and an unlisted file", () => {
    const problems = portProblems(
      manifest({ files: { LICENSE: { mode: "100644", blob: A }, "run.sh": { mode: "100755", blob: A } } }),
      tree({
        LICENSE: { mode: "100644", blob: B },
        "run.sh": { mode: "100644", blob: A },
        "extra.ts": { mode: "100644", blob: A },
      }),
    );
    assert.equal(problems.length, 3);
    assert.match(problems[0], /^LICENSE differs/);
    assert.match(problems[1], /^run\.sh has mode 100644/);
    assert.match(problems[2], /^extra\.ts is not in the manifest/);
  });

  it("reports files recorded but missing, and adapted files missing", () => {
    const problems = portProblems(manifest({ adapted: { "README.md": "why" } }), tree({}));
    assert.deepEqual(problems, [
      "LICENSE is in the manifest but missing from cloud/.",
      "README.md is listed in adapted but missing from cloud/.",
    ]);
  });

  it("refuses a copy of an excluded path, a path that is both, and nested exclusions", () => {
    const m = manifest({
      excluded: [
        { path: "infra", reason: "Hosted" },
        { path: "infra/gcp", reason: "Hosted" },
      ],
      adapted: { LICENSE: "why" },
      files: { LICENSE: { mode: "100644", blob: A }, "infra/x.yaml": { mode: "100644", blob: A } },
    });
    const t = tree({ LICENSE: { mode: "100644", blob: A }, "infra/x.yaml": { mode: "100644", blob: A } });
    assert.deepEqual(portProblems(m, t), [
      "LICENSE is listed as both a copy and adapted.",
      "infra/x.yaml is a copy of an excluded path (infra).",
      "Excluded infra/gcp is already covered by infra.",
    ]);
  });
});

describe("sourceProblems", () => {
  it("passes when every copy matches the source and every exclusion matches something", () => {
    const source = tree({ LICENSE: { mode: "100644", blob: A }, "infra/gcp/main.tf": { mode: "100644", blob: B } });
    assert.deepEqual(sourceProblems(manifest(), source), []);
  });

  it("reports a copy the source does not have or has differently, and a dead exclusion", () => {
    const m = manifest({
      files: { LICENSE: { mode: "100644", blob: A }, "gone.ts": { mode: "100644", blob: A } },
    });
    assert.deepEqual(sourceProblems(m, tree({ LICENSE: { mode: "100755", blob: A } })), [
      "LICENSE does not match hypequery/hypequery-cloud at the pinned commit.",
      "gone.ts is not in hypequery/hypequery-cloud at the pinned commit.",
      "Excluded infra/gcp matches nothing at the pinned commit.",
    ]);
  });
});

describe("remainingPaths", () => {
  it("leaves out copies, adapted files and excluded paths", () => {
    const m = manifest({ adapted: { "README.md": "why" } });
    const source = tree({
      LICENSE: {},
      "README.md": {},
      "infra/gcp/main.tf": {},
      "apps/web/b.ts": {},
      "apps/web/a.ts": {},
    });
    assert.deepEqual(remainingPaths(m, source), ["apps/web/a.ts", "apps/web/b.ts"]);
  });
});
