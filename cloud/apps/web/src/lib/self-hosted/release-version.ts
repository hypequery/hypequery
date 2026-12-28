/**
 * App release versions, compared by semver's rules: `1.0.0-rc.2` is newer than
 * `1.0.0-rc.1` and older than `1.0.0`.
 */

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

interface ReleaseVersion {
  readonly core: readonly number[];
  readonly prerelease: readonly string[];
}

function parseVersion(version: string): ReleaseVersion | null {
  const match = VERSION.exec(version);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4]?.split(".") ?? [],
  };
}

function compareIdentifiers(left: string, right: string): number {
  const numeric = [left, right].map((part) => /^\d+$/.test(part));
  if (numeric[0] && numeric[1]) return Number(left) - Number(right);
  // A number sorts before a word.
  if (numeric[0] !== numeric[1]) return numeric[0] ? -1 : 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareVersions(left: ReleaseVersion, right: ReleaseVersion): number {
  for (const [index, part] of left.core.entries()) {
    const difference = part - right.core[index]!;
    if (difference) return difference;
  }
  // A finished release is newer than any of its candidates.
  if (!left.prerelease.length || !right.prerelease.length) {
    return right.prerelease.length - left.prerelease.length;
  }
  for (const [index, part] of left.prerelease.entries()) {
    const other = right.prerelease[index];
    if (other === undefined) return 1;
    const difference = compareIdentifiers(part, other);
    if (difference) return difference;
  }
  return left.prerelease.length - right.prerelease.length;
}

/**
 * The newest of `candidates` that someone running `current` should move to, or
 * null. Release candidates are only offered to someone already running one.
 * Null too when `current` is not a release (`dev`, or a build of their own).
 */
export function newestUpdate(current: string, candidates: readonly string[]): string | null {
  const running = parseVersion(current);
  if (!running) return null;
  let newest: { name: string; version: ReleaseVersion } | null = null;
  for (const name of candidates) {
    const version = parseVersion(name);
    if (!version || (version.prerelease.length && !running.prerelease.length)) continue;
    if (compareVersions(version, newest?.version ?? running) > 0) newest = { name, version };
  }
  return newest?.name ?? null;
}
