import { exclusionFor, isUnder } from "./paths.mjs";

/**
 * What is wrong with cloud/ against the manifest. `tree` maps each file under
 * cloud/ (path relative to cloud/) to its { mode, blob }.
 *
 * Every file is either a copy, recorded in `files` with the mode and blob it
 * had at the pinned commit, or listed in `adapted` with the reason it differs.
 * Paths in `local` hold files that come and go here, such as changesets, and
 * may not cover a copy or an adapted file.
 */
export function portProblems(manifest, tree) {
  const problems = [];
  const { files, adapted, excluded, local = [] } = manifest;

  for (const [path, actual] of tree) {
    const expected = files[path];
    if (expected) {
      if (actual.blob !== expected.blob) {
        problems.push(`${path} differs from the pinned commit. Undo the edit, or list it in adapted with a reason.`);
      } else if (actual.mode !== expected.mode) {
        problems.push(`${path} has mode ${actual.mode}; the pinned commit has ${expected.mode}.`);
      }
    } else if (!(path in adapted) && !exclusionFor(local, path)) {
      problems.push(`${path} is not in the manifest. Copy it with the copy command, or list it in adapted with a reason.`);
    }
  }
  for (const path of Object.keys(files)) {
    if (!tree.has(path)) problems.push(`${path} is in the manifest but missing from cloud/.`);
    if (path in adapted) problems.push(`${path} is listed as both a copy and adapted.`);
    const exclusion = exclusionFor(excluded, path);
    if (exclusion) problems.push(`${path} is a copy of an excluded path (${exclusion.path}).`);
  }
  for (const path of Object.keys(adapted)) {
    if (!tree.has(path)) problems.push(`${path} is listed in adapted but missing from cloud/.`);
  }
  for (const path of [...Object.keys(files), ...Object.keys(adapted)]) {
    const entry = exclusionFor(local, path);
    if (entry) problems.push(`${path} is in the manifest and covered by local ${entry.path}.`);
  }
  for (const entry of excluded) {
    const outer = excluded.find((other) => other !== entry && isUnder(entry.path, other.path));
    if (outer) problems.push(`Excluded ${entry.path} is already covered by ${outer.path}.`);
  }
  return problems;
}

/**
 * What in the manifest does not match the pinned commit itself. `source` maps
 * each path in the source repository at that commit to its { mode, blob }.
 */
export function sourceProblems(manifest, source) {
  const problems = [];
  for (const [path, expected] of Object.entries(manifest.files)) {
    const actual = source.get(path);
    if (!actual) {
      problems.push(`${path} is not in ${manifest.source.repository} at the pinned commit.`);
    } else if (actual.blob !== expected.blob || actual.mode !== expected.mode) {
      problems.push(`${path} does not match ${manifest.source.repository} at the pinned commit.`);
    }
  }
  const paths = [...source.keys()];
  for (const entry of manifest.excluded) {
    if (!paths.some((path) => isUnder(path, entry.path))) {
      problems.push(`Excluded ${entry.path} matches nothing at the pinned commit.`);
    }
  }
  return problems;
}

/** Source paths not yet copied, adapted or excluded, in path order. */
export function remainingPaths(manifest, source) {
  return [...source.keys()]
    .filter(
      (path) =>
        !(path in manifest.files) &&
        !(path in manifest.adapted) &&
        !exclusionFor(manifest.excluded, path),
    )
    .sort();
}
