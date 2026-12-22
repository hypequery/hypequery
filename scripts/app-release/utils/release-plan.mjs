/** The one package the app's changesets may name (cloud/package.json). */
export const APP_PACKAGE = "hypequery-app";

/** The version cloud/package.json holds until the first release. */
const UNRELEASED = "0.0.0";

export function tagFor(version) {
  return `app-v${version}`;
}

export function isPrerelease(version) {
  return version.includes("-");
}

/** Changesets not yet in a version. Consumed prerelease ones move to .changeset/pre/. */
export function pendingChangesets(fileNames) {
  return fileNames.filter((name) => name.endsWith(".md") && name !== "README.md").sort();
}

/**
 * What a push to main should do for the app.
 *
 * - `version`: there is something for the release PR to hold: a changeset, or
 *   `changeset pre exit`, which turns the last release candidate into a release.
 * - `publish`: the version on main has no tag. The tag is made after the images
 *   are published, so a failed publish is tried again by the next push.
 */
export function releasePlan({ version, changesets, preMode, tagExists }) {
  return {
    version: changesets.length > 0 || preMode === "exit",
    publish: version !== UNRELEASED && !tagExists,
  };
}

/** The packages a changeset's front matter names. */
export function changesetPackages(text) {
  const frontMatter = /^---\r?\n([\s\S]*?)\r?\n?---/.exec(text)?.[1] ?? "";
  return frontMatter
    .split(/\r?\n/)
    .map((line) => /^\s*(["']?)([^"']+)\1\s*:/.exec(line)?.[2])
    .filter(Boolean);
}

/** Problems with the app's changesets: `files` maps each file name to its text. */
export function changesetProblems(files) {
  return Object.entries(files).flatMap(([name, text]) =>
    changesetPackages(text)
      .filter((packageName) => packageName !== APP_PACKAGE)
      .map((packageName) => `${name} names ${packageName}. The app is versioned as ${APP_PACKAGE}.`),
  );
}

/** The part of the changelog under one version's heading. */
export function changelogSection(changelog, version) {
  const lines = changelog.split("\n");
  const start = lines.indexOf(`## ${version}`);
  if (start === -1) throw new Error(`The changelog has no section for ${version}.`);
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith("## "));
  return lines
    .slice(start + 1, length === -1 ? undefined : start + 1 + length)
    .join("\n")
    .trim();
}
