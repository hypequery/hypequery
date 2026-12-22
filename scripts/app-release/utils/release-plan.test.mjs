import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  changelogSection,
  changesetPackages,
  changesetProblems,
  isPrerelease,
  pendingChangesets,
  releasePlan,
  tagFor,
} from "./release-plan.mjs";

describe("releasePlan", () => {
  const state = { version: "1.2.0", changesets: [], preMode: undefined, tagExists: true };

  it("does nothing when the version is tagged and nothing is queued", () => {
    assert.deepEqual(releasePlan(state), { version: false, publish: false });
  });

  it("opens the release PR for queued changesets", () => {
    assert.deepEqual(releasePlan({ ...state, changesets: ["a.md"] }), {
      version: true,
      publish: false,
    });
  });

  it("opens the release PR to leave the release candidates, with nothing queued", () => {
    assert.equal(releasePlan({ ...state, preMode: "exit" }).version, true);
    assert.equal(releasePlan({ ...state, preMode: "pre" }).version, false);
  });

  it("publishes a version with no tag, even when more changes are queued", () => {
    assert.deepEqual(releasePlan({ ...state, tagExists: false, changesets: ["a.md"] }), {
      version: true,
      publish: true,
    });
  });

  it("never publishes the version the app has before its first release", () => {
    assert.equal(releasePlan({ ...state, version: "0.0.0", tagExists: false }).publish, false);
  });
});

describe("changesets", () => {
  it("counts neither the README, the config nor consumed prerelease changesets", () => {
    const files = ["README.md", "config.json", "pre", "pre.json", "two.md", "one.md"];
    assert.deepEqual(pendingChangesets(files), ["one.md", "two.md"]);
  });

  it("reads the packages one names", () => {
    assert.deepEqual(changesetPackages('---\n"hypequery-app": minor\n---\n\nNote: "x": y\n'), [
      "hypequery-app",
    ]);
    assert.deepEqual(changesetPackages("---\n---\n\nNothing to release.\n"), []);
  });

  it("refuses one that versions part of the app", () => {
    assert.deepEqual(
      changesetProblems({
        "a.md": '---\n"hypequery-app": patch\n---\n\nFix.\n',
        "b.md": "---\n'@hypequery-app/web': patch\n---\n\nFix.\n",
      }),
      ["b.md names @hypequery-app/web. The app is versioned as hypequery-app."],
    );
  });
});

describe("changelogSection", () => {
  const changelog = "# hypequery-app\n\n## 1.0.0\n\n### Major Changes\n\n- First.\n\n## 1.0.0-rc.0\n\n- Try it.\n";

  it("returns one version's notes and not a prerelease's of the same number", () => {
    assert.equal(changelogSection(changelog, "1.0.0"), "### Major Changes\n\n- First.");
    assert.equal(changelogSection(changelog, "1.0.0-rc.0"), "- Try it.");
  });

  it("fails for a version with no section", () => {
    assert.throws(() => changelogSection(changelog, "2.0.0"), /no section for 2\.0\.0/);
  });
});

it("tags the app apart from the npm packages, and knows a prerelease", () => {
  assert.equal(tagFor("1.0.0-rc.0"), "app-v1.0.0-rc.0");
  assert.equal(isPrerelease("1.0.0-rc.0"), true);
  assert.equal(isPrerelease("1.0.0"), false);
});
