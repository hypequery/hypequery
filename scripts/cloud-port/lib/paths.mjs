/** True when `path` is `prefix` or a file inside the directory `prefix`. */
export function isUnder(path, prefix) {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** The excluded entry that covers `path`, or undefined. */
export function exclusionFor(excluded, path) {
  return excluded.find((entry) => isUnder(path, entry.path));
}
