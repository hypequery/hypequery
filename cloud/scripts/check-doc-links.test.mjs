import assert from "node:assert/strict";
import { test } from "node:test";

import { anchors, problems } from "./check-doc-links.mjs";

const pages = {
  "docs/a.md": "# A\n\n## What's `new`?\n",
  "docs/b.md": "",
  "../docs/release.md": "",
};
const read = (file) => pages[file] ?? null;

test("makes GitHub's anchors, and ignores headings inside code", () => {
  assert.deepEqual([...anchors("## What's `new`?\n```bash\n# not one\n```\n")], ["whats-new"]);
});

test("accepts links and citations that resolve", () => {
  const text = "[a](./a.md#whats-new) [b](b.md) [web](https://x.test/y.md) docs/release.md";
  assert.deepEqual(problems("docs/c.md", text, read), []);
});

test("reports a missing page, heading and citation", () => {
  assert.deepEqual(problems("docs/c.md", "[x](./gone.md) [y](./a.md#old)", read), [
    "links to ./gone.md, which doesn't exist",
    "links to ./a.md#old, which has no such heading",
  ]);
  assert.deepEqual(problems("src/c.ts", "// see docs/gone.md.", read), [
    "cites docs/gone.md, which doesn't exist",
  ]);
});
