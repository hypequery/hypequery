import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { upgradeContract2To3, type DraftContract } from "@/lib/contracts";

export type DraftMergeChoice = "draft" | "published";
export type DraftMergeValue = { present: false } | { present: true; value: unknown };
export type DraftMergeConflict = {
  id: string;
  path: readonly string[];
  base: DraftMergeValue;
  draft: DraftMergeValue;
  published: DraftMergeValue;
  resolution?: DraftMergeChoice;
};

const MISSING = Symbol("missing");
const namedFields = new Set([
  "dimensions",
  "measures",
  "allowedFilters",
  "segments",
  "relationships",
]);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== MISSING && value !== null && typeof value === "object" && !Array.isArray(value);
const copy = (value: unknown): unknown => (value === MISSING ? MISSING : structuredClone(value));

/** Object key order is not a model edit; array order remains significant. */
function equal(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right))
    return left.length === right.length && left.every((item, i) => equal(item, right[i]));
  if (object(left) && object(right)) {
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every((key) => Object.hasOwn(right, key) && equal(left[key], right[key]))
    );
  }
  return false;
}
function namedCollection(path: readonly string[]) {
  return (
    (path.length === 1 && path[0] === "datasets") ||
    (path.length === 3 && path[0] === "datasets" && namedFields.has(path[2]!))
  );
}
function entities(items: readonly unknown[]) {
  const result = new Map<string, unknown>();
  for (const item of items) {
    if (!object(item) || typeof item.name !== "string" || result.has(item.name))
      throw new Error("Merge inputs must contain uniquely named model entities.");
    result.set(item.name, item);
  }
  return result;
}
const snapshot = (value: unknown): DraftMergeValue =>
  value === MISSING ? { present: false } : { present: true, value: copy(value) };

/**
 * Inputs are validated deployment contracts. No SQL, persistence or authorization
 * occurs here. Unresolved output is a preview only and must never be applied.
 * Named model collections match by name; policy lists, expression argument lists
 * and every other array are atomic, so merge never unions access authority.
 * All three are merged in the contract 3 shape drafts use, so a contract 2
 * release and a draft never differ only by how their filter list is named.
 */
export function mergeDraftContracts(
  base: ProtocolDeploymentContractAnyVersion,
  draft: ProtocolDeploymentContractAnyVersion,
  published: ProtocolDeploymentContractAnyVersion,
  resolutions: Readonly<Record<string, DraftMergeChoice>> = {},
) {
  const conflicts: DraftMergeConflict[] = [];
  const used = new Set<string>();
  function merge(
    before: unknown,
    ours: unknown,
    theirs: unknown,
    path: readonly string[],
  ): unknown {
    if (equal(ours, theirs)) return copy(ours);
    if (equal(ours, before)) return copy(theirs);
    if (equal(theirs, before)) return copy(ours);
    if (
      Array.isArray(before) &&
      Array.isArray(ours) &&
      Array.isArray(theirs) &&
      namedCollection(path)
    ) {
      const b = entities(before),
        o = entities(ours),
        t = entities(theirs);
      // Retain draft ordering and append Production-only additions deterministically.
      const names = new Set([...o.keys(), ...t.keys(), ...b.keys()]);
      const result: unknown[] = [];
      for (const name of names) {
        const merged = merge(
          b.has(name) ? b.get(name) : MISSING,
          o.has(name) ? o.get(name) : MISSING,
          t.has(name) ? t.get(name) : MISSING,
          [...path, name],
        );
        if (merged !== MISSING) result.push(merged);
      }
      return result;
    }
    if (object(before) && object(ours) && object(theirs)) {
      const keys = new Set([...Object.keys(before), ...Object.keys(ours), ...Object.keys(theirs)]);
      const result: [string, unknown][] = [];
      for (const key of keys) {
        const merged = merge(
          Object.hasOwn(before, key) ? before[key] : MISSING,
          Object.hasOwn(ours, key) ? ours[key] : MISSING,
          Object.hasOwn(theirs, key) ? theirs[key] : MISSING,
          [...path, key],
        );
        if (merged !== MISSING) result.push([key, merged]);
      }
      return Object.fromEntries(result);
    }
    const id = JSON.stringify(path);
    const resolution = Object.hasOwn(resolutions, id) ? resolutions[id] : undefined;
    if (resolution !== undefined && resolution !== "draft" && resolution !== "published")
      throw new Error("Choose either the draft or Production value for a conflict.");
    if (resolution) used.add(id);
    conflicts.push({
      id,
      path,
      base: snapshot(before),
      draft: snapshot(ours),
      published: snapshot(theirs),
      ...(resolution ? { resolution } : {}),
    });
    return copy(resolution === "published" ? theirs : ours);
  }
  const contract = merge(
    upgradeContract2To3(base),
    upgradeContract2To3(draft),
    upgradeContract2To3(published),
    [],
  ) as DraftContract;
  // Stale choices must not silently acknowledge a different merge generation.
  if (Object.keys(resolutions).some((id) => !used.has(id)))
    throw new Error(
      "A conflict resolution no longer matches this draft update. Reload the update.",
    );
  const unresolved = conflicts.filter((conflict) => !conflict.resolution);
  return { contract, conflicts, unresolved, resolved: unresolved.length === 0 };
}
