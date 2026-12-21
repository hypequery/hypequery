import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { planCopy } from "./copy-plan.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);

const manifest = {
  source: { repository: "hypequery/hypequery-cloud", commit: "c".repeat(40) },
  excluded: [{ path: "apps/web/scripts/launch-gate", reason: "Hosted" }],
  adapted: { "apps/web/README.md": "Core's own" },
  files: {},
};

const source = new Map([
  ["apps/web/a.ts", { mode: "100644", blob: A }],
  ["apps/web/run.sh", { mode: "100755", blob: B }],
  ["apps/web/README.md", { mode: "100644", blob: A }],
  ["apps/web/scripts/launch-gate/x.ts", { mode: "100644", blob: A }],
]);

const nothing = () => undefined;

describe("planCopy", () => {
  it("plans every file under a path, skipping excluded ones and refusing adapted ones", () => {
    const plan = planCopy({ manifest, source, requested: ["apps/web/"], existingBlob: nothing });
    assert.deepEqual(plan.problems, ["apps/web/README.md is adapted; copying would overwrite the adaptation."]);
    assert.deepEqual(
      plan.writes.map((write) => write.file),
      ["apps/web/a.ts", "apps/web/run.sh"],
    );
    assert.equal(plan.skipped, 1);
  });

  it("refuses an excluded request and a request that matches nothing", () => {
    const plan = planCopy({
      manifest,
      source,
      requested: ["apps/web/scripts/launch-gate", "apps/missing"],
      existingBlob: nothing,
    });
    assert.deepEqual(plan.problems, [
      "apps/web/scripts/launch-gate is excluded (apps/web/scripts/launch-gate: Hosted).",
      "apps/missing matches nothing at the pinned commit.",
    ]);
  });

  it("refuses to replace a file in cloud/ that differs from the source, unless told to", () => {
    const edited = (file) => (file === "apps/web/a.ts" ? B : undefined);
    const refused = planCopy({ manifest, source, requested: ["apps/web/a.ts"], existingBlob: edited });
    assert.deepEqual(refused.problems, ["cloud/apps/web/a.ts differs from the source. Pass --overwrite to replace it."]);
    assert.deepEqual(refused.writes, []);

    const forced = planCopy({ manifest, source, requested: ["apps/web/a.ts"], existingBlob: edited, overwrite: true });
    assert.deepEqual(forced.problems, []);
    assert.deepEqual(forced.writes, [{ file: "apps/web/a.ts", mode: "100644", blob: A }]);
  });

  it("re-copies an unchanged file and plans each file once", () => {
    const same = (file) => (file === "apps/web/a.ts" ? A : undefined);
    const plan = planCopy({
      manifest,
      source,
      requested: ["apps/web/a.ts", "apps/web/a.ts"],
      existingBlob: same,
    });
    assert.deepEqual(plan.problems, []);
    assert.equal(plan.writes.length, 1);
  });
});
