/**
 * Counts paths by their first `depth` directory segments, largest first. A
 * file with fewer segments counts under its own path.
 */
export function countByDirectory(paths, depth) {
  const counts = new Map();
  for (const file of paths) {
    const segments = file.split("/");
    const key = segments.length > depth ? `${segments.slice(0, depth).join("/")}/` : file;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
}
