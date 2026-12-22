import type { CspViolation } from "./csp-report";

/** How often one kind of violation is logged, with a count of the repeats in between. */
const LOG_INTERVAL_MS = 60_000;
/** Kinds tracked per instance; past this, the oldest are forgotten. */
const MAX_TRACKED = 500;

/**
 * Logs each kind of violation (directive, blocked, page) at most once a
 * minute per instance, with how many were seen since, so a page that
 * violates on every load, or a script posting forged reports, can't flood the
 * logs or bury the rest.
 */
export function createViolationLog(
  write: (violation: CspViolation & { readonly count: number }) => void,
  now: () => number = Date.now,
) {
  const seen = new Map<string, { loggedAt: number; count: number }>();
  return (violation: CspViolation) => {
    const key = `${violation.directive}|${violation.blocked}|${violation.documentPath}`;
    const entry = seen.get(key);
    const time = now();
    if (entry && time - entry.loggedAt < LOG_INTERVAL_MS) {
      entry.count += 1;
      return;
    }
    seen.delete(key);
    if (seen.size >= MAX_TRACKED) seen.delete(seen.keys().next().value!);
    seen.set(key, { loggedAt: time, count: 0 });
    write({ ...violation, count: (entry?.count ?? 0) + 1 });
  };
}
