import { exclusionFor, isUnder } from "./paths.mjs";

/**
 * Which source files a copy writes, and what stops it. Nothing is written
 * unless `problems` is empty, so a refused copy leaves cloud/ as it was.
 *
 * `existingBlob(path)` returns the blob id of the file already at that path
 * in cloud/, or undefined. A destination whose contents differ from the
 * source is refused unless `overwrite` is set: it may hold an edit that was
 * never recorded in `adapted`.
 */
export function planCopy({ manifest, source, requested, existingBlob, overwrite = false }) {
  const problems = [];
  const writes = [];
  let skipped = 0;
  for (const request of requested.map((value) => value.replace(/\/+$/, ""))) {
    const exclusion = exclusionFor(manifest.excluded, request);
    if (exclusion) {
      problems.push(`${request} is excluded (${exclusion.path}: ${exclusion.reason}).`);
      continue;
    }
    const matches = [...source.keys()].filter((file) => isUnder(file, request)).sort();
    if (!matches.length) problems.push(`${request} matches nothing at the pinned commit.`);
    for (const file of matches) {
      if (exclusionFor(manifest.excluded, file)) {
        skipped += 1;
        continue;
      }
      if (file in manifest.adapted) {
        problems.push(`${file} is adapted; copying would overwrite the adaptation.`);
        continue;
      }
      const { mode, blob } = source.get(file);
      const current = existingBlob(file);
      if (current !== undefined && current !== blob && !overwrite) {
        problems.push(`cloud/${file} differs from the source. Pass --overwrite to replace it.`);
        continue;
      }
      if (!writes.some((write) => write.file === file)) writes.push({ file, mode, blob });
    }
  }
  return { problems, writes, skipped };
}
