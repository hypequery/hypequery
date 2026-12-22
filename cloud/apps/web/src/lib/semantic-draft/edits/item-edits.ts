import { DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS } from "@hypequery/protocol";
import { z } from "zod";
import type { GateIssue } from "../checks/gate-types";

/** One text field of an editor row, as the browser sends it. */
export const editText = z.string().max(DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS.maxTextBytes);

/**
 * Matches editor rows, one at a time, to the item each was opened from. A
 * missing original, or one two rows claim, is an issue at that row's `path`.
 */
export function matchOriginals<T>(
  originals: ReadonlyMap<string, T>,
  kind: "dimension" | "filter" | "measure",
  issues: GateIssue[],
) {
  const used = new Set<string>();
  return (originalName: string | undefined, path: string): T | undefined => {
    const original = originalName === undefined ? undefined : originals.get(originalName);
    if (originalName !== undefined && (!original || used.has(originalName)))
      issues.push({
        path,
        message: `The original ${kind} is missing or used more than once. Reload this draft.`,
      });
    if (originalName !== undefined) used.add(originalName);
    return original;
  };
}

/** Removing or renaming `name` while other definitions use it. */
export function dependentsIssue(
  name: string,
  dependents: readonly string[],
  path: string,
): GateIssue | undefined {
  return dependents.length
    ? {
        path,
        message: `Cannot delete or rename ${name}: used by ${[...new Set(dependents)].join(", ")}. Update those definitions first.`,
      }
    : undefined;
}

/** Copies the edit's text `keys` onto `target`; a blank one clears the key. */
export function withCopy<T extends object, K extends string>(
  target: T,
  edit: { readonly [key in K]?: string },
  keys: readonly K[],
): T {
  const record = target as Record<string, unknown>;
  for (const key of keys) {
    if (edit[key]) record[key] = edit[key];
    else delete record[key];
  }
  return target;
}
