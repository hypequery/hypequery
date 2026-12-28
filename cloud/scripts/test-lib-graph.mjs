// Self-test for check-lib-graph.mjs against a throwaway src tree.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const script = path.join(path.dirname(new URL(import.meta.url).pathname), "check-lib-graph.mjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lib-graph-"));
const src = path.join(root, "src");
const baseline = path.join(root, "baseline.json");

function write(file, text) {
  fs.mkdirSync(path.dirname(path.join(src, file)), { recursive: true });
  fs.writeFileSync(path.join(src, file), text);
}
function run(json) {
  fs.writeFileSync(baseline, JSON.stringify(json));
  const result = spawnSync(process.execPath, [script, "--src", src, "--baseline", baseline], {
    encoding: "utf8",
  });
  return { ok: result.status === 0, output: result.stdout + result.stderr };
}
const empty = { pairs: [], forbidden: [], cycles: [] };

try {
  write("lib/a/one.ts", 'import { two } from "@/lib/b/two";\nexport const one = two;\n');
  write("lib/b/two.ts", "export const two = 2;\n");
  write("lib/b/two.test.ts", 'import { one } from "@/lib/a/one";\n');
  write("components/x/view.tsx", 'import type { Db } from "@/db";\n');
  write("db/index.ts", "export type Db = object;\n");
  assert.equal(run(empty).ok, false, "components -> db is forbidden");
  const dbEdge = { pairs: [], forbidden: ["components/x -> db"], cycles: [] };
  assert.equal(run(dbEdge).ok, true, "test files are ignored; baselined edges pass");

  // A relative dynamic import back from lib/b to lib/a makes a two-way pair.
  write("lib/b/three.ts", 'export const load = () => import("../a/one");\n');
  const cycle = run(dbEdge);
  assert.equal(cycle.ok, false);
  assert.match(cycle.output, /new two-way import lib\/a <-> lib\/b/);
  assert.equal(run({ ...dbEdge, pairs: ["lib/a <-> lib/b"] }).ok, true);

  write("lib/c/page-link.ts", 'export type { Props } from "../../app/page";\n');
  write("app/page.tsx", "export type Props = object;\n");
  assert.match(run({ ...dbEdge, pairs: ["lib/a <-> lib/b"] }).output, /lib\/c -> app/);

  // Entries that no longer occur fail, so the baseline only shrinks.
  fs.rmSync(path.join(src, "lib/b/three.ts"));
  fs.rmSync(path.join(src, "lib/c"), { recursive: true });
  const stale = run({ ...dbEdge, pairs: ["lib/a <-> lib/b"] });
  assert.equal(stale.ok, false);
  assert.match(stale.output, /stale baseline pair lib\/a <-> lib\/b/);

  // Subfolders of lib/semantic-draft are folders too; its root files are (root).
  // Type-only imports count for folder pairs but are not runtime cycles.
  write(
    "lib/semantic-draft/x/one.ts",
    'import type { Two } from "../y/two";\nexport type One = Two;\n',
  );
  write(
    "lib/semantic-draft/y/two.ts",
    'import type { One } from "@/lib/semantic-draft/x/one";\nexport type Two = One;\n',
  );
  const sub = run(dbEdge);
  assert.equal(sub.ok, false);
  assert.match(sub.output, /new two-way import lib\/semantic-draft\/x <-> lib\/semantic-draft\/y/);
  assert.doesNotMatch(sub.output, /new file cycle/);
  fs.rmSync(path.join(src, "lib/semantic-draft/y"), { recursive: true });
  write(
    "lib/semantic-draft/entry.ts",
    'import type { One } from "./x/one";\nexport type Entry = One;\n',
  );
  write(
    "lib/semantic-draft/x/one.ts",
    'import type { Entry } from "../entry";\nexport type One = Entry;\n',
  );
  assert.match(
    run(dbEdge).output,
    /new two-way import lib\/semantic-draft\/\(root\) <-> lib\/semantic-draft\/x/,
  );
  fs.rmSync(path.join(src, "lib/semantic-draft"), { recursive: true });
  assert.equal(run(dbEdge).ok, true);

  // A runtime import loop between files is a cycle, even inside one folder.
  write("lib/d/one.ts", 'import { two } from "./two";\nexport const one = () => two;\n');
  write("lib/d/two.ts", 'import {\n  one,\n} from "./one";\nexport const two = () => one;\n');
  const loop = run(dbEdge);
  assert.equal(loop.ok, false);
  assert.match(
    loop.output,
    /new file cycle \(2 files\)\n\s+lib\/d\/one\.ts -> lib\/d\/two\.ts -> lib\/d\/one\.ts/,
  );
  const known = { ...dbEdge, cycles: [["lib/d/two.ts", "lib/d/one.ts"]] };
  assert.equal(run(known).ok, true, "a baselined cycle passes");
  // Type-only and dynamic imports back don't make a runtime cycle.
  for (const back of [
    'import type { one } from "./one";\n',
    'import { type one } from "./one";\n',
    'export const load = () => import("./one");\n',
  ]) {
    write("lib/d/two.ts", `${back}export const two = 2;\n`);
    assert.equal(run(dbEdge).ok, true, back);
  }
  const staleCycle = run(known);
  assert.equal(staleCycle.ok, false);
  assert.match(staleCycle.output, /stale baseline cycle lib\/d\/one\.ts, lib\/d\/two\.ts/);
  console.log("check-lib-graph self-test: ok");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
