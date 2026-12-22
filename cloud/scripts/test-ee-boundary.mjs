// Self-test for check-ee-boundary.mjs against a throwaway src tree.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const script = path.join(path.dirname(new URL(import.meta.url).pathname), "check-ee-boundary.mjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ee-boundary-"));
const src = path.join(root, "src");
const baseline = path.join(root, "baseline.json");

function write(file, text) {
  fs.mkdirSync(path.dirname(path.join(src, file)), { recursive: true });
  fs.writeFileSync(path.join(src, file), text);
}
function run(callers) {
  fs.writeFileSync(baseline, JSON.stringify({ callers }));
  const result = spawnSync(process.execPath, [script, "--src", src, "--baseline", baseline], {
    encoding: "utf8",
  });
  return { ok: result.status === 0, output: result.stdout + result.stderr };
}

try {
  write(
    "ee/billing/stripe.ts",
    'import { plan } from "@/lib/plans/plan";\nexport const stripe = plan;\n',
  );
  write(
    "ee/billing/webhook.ts",
    'import { stripe } from "./stripe";\nexport const hook = stripe;\n',
  );
  write("lib/plans/plan.ts", "export const plan = 1;\n");
  write("lib/plans/plan.test.ts", 'import { stripe } from "@/ee/billing/stripe";\n');
  write("auth.ts", 'import { stripe } from "@/ee/billing/stripe";\nexport const auth = stripe;\n');

  // ee/ may import anything, tests may import ee/, and a listed caller passes.
  assert.equal(run(["auth.ts"]).ok, true);

  // A caller that isn't listed fails, whether it imports by alias, by a
  // relative path or dynamically.
  const unlisted = run([]);
  assert.equal(unlisted.ok, false);
  assert.match(unlisted.output, /auth\.ts imports from ee\//);

  write("lib/plans/reader.ts", 'export const read = () => import("../../ee/billing/stripe");\n');
  const relative = run(["auth.ts"]);
  assert.equal(relative.ok, false);
  assert.match(relative.output, /lib\/plans\/reader\.ts imports from ee\//);
  assert.equal(run(["auth.ts", "lib/plans/reader.ts"]).ok, true);

  // A listed file that stopped importing ee/ must leave the list.
  write("auth.ts", "export const auth = 1;\n");
  const stale = run(["auth.ts", "lib/plans/reader.ts"]);
  assert.equal(stale.ok, false);
  assert.match(stale.output, /auth\.ts no longer imports from ee\//);

  // A name that merely starts with "ee" is not ee/.
  write("lib/eel/slippery.ts", 'import { x } from "@/eel/other";\nexport const y = x;\n');
  assert.equal(run(["lib/plans/reader.ts"]).ok, true);

  console.log("test-ee-boundary: ok");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
