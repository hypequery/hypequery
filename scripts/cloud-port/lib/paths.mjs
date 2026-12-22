/** True when `path` is `prefix` or a file inside the directory `prefix`. */
export function isUnder(path, prefix) {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** The entry (of excluded or local) that covers `path`, or undefined. */
export function exclusionFor(entries, path) {
  return entries.find((entry) => isUnder(path, entry.path));
}
