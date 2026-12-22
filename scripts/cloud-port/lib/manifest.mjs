import fs from "node:fs";

const COMMIT = /^[0-9a-f]{40}$/;
const BLOB = /^[0-9a-f]{40}$/;
const MODES = new Set(["100644", "100755"]);

/** Problems with the manifest's own shape. An empty list means it is usable. */
export function manifestShapeProblems(manifest) {
  const problems = [];
  if (!manifest || typeof manifest !== "object") return ["The manifest is not an object."];
  if (typeof manifest.source?.repository !== "string") {
    problems.push("source.repository must be a string.");
  }
  if (!COMMIT.test(manifest.source?.commit ?? "")) {
    problems.push("source.commit must be a full 40-character commit id.");
  }
  for (const [name, entries] of [
    ["excluded", manifest.excluded],
    ["local", manifest.local ?? []],
  ]) {
    if (!Array.isArray(entries)) {
      problems.push(`${name} must be a list.`);
      continue;
    }
    for (const entry of entries) {
      if (typeof entry?.path !== "string" || typeof entry?.reason !== "string" || !entry.reason) {
        problems.push(`Every ${name} entry needs a path and a reason: ${JSON.stringify(entry)}.`);
      }
    }
  }
  for (const [path, reason] of Object.entries(manifest.adapted ?? {})) {
    if (typeof reason !== "string" || !reason) problems.push(`adapted ${path} needs a reason.`);
  }
  for (const [path, file] of Object.entries(manifest.files ?? {})) {
    if (!MODES.has(file?.mode) || !BLOB.test(file?.blob ?? "")) {
      problems.push(`files ${path} needs a mode (100644 or 100755) and a 40-character blob id.`);
    }
  }
  return problems;
}

export function readManifest(file) {
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  return { adapted: {}, files: {}, local: [], ...manifest };
}

function sortedObject(object) {
  return Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Writes the manifest with its maps in path order, so diffs stay small. */
export function writeManifest(file, manifest) {
  const ordered = {
    source: manifest.source,
    excluded: manifest.excluded,
    local: manifest.local,
    adapted: sortedObject(manifest.adapted),
    files: sortedObject(manifest.files),
  };
  fs.writeFileSync(file, `${JSON.stringify(ordered, null, 2)}\n`);
}
