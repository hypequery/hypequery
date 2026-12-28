/**
 * The history an organisation can keep for its own number of days (Settings ›
 * Data retention). The numbers are in `scripts/retention-periods.mjs`, which
 * the clean-up jobs share. No server imports: the browser may read it.
 */
import { RETENTION_PERIODS } from "../../../scripts/retention-periods.mjs";

export { RETENTION_PERIODS };

export type RetentionKey = keyof typeof RETENTION_PERIODS;
export const RETENTION_KEYS = [
  "requestLogs",
  "chats",
  "auditLog",
] as const satisfies RetentionKey[];

/** Days by period; null is the default. */
export type RetentionSettings = Readonly<Record<RetentionKey, number | null>>;
export type RetentionChanges = Partial<RetentionSettings>;

export const DEFAULT_RETENTION: RetentionSettings = Object.freeze({
  requestLogs: null,
  chats: null,
  auditLog: null,
});

export function isRetentionDays(key: RetentionKey, days: number): boolean {
  const { minDays, maxDays } = RETENTION_PERIODS[key];
  return Number.isInteger(days) && days >= minDays && days <= maxDays;
}

/**
 * The days in force, as `retentionDaysSql` has it for the jobs: the default
 * when nothing is set, or when what is set isn't a period we accept.
 */
export function retentionDays(settings: RetentionSettings, key: RetentionKey): number {
  const days = settings[key];
  return days !== null && isRetentionDays(key, days) ? days : RETENTION_PERIODS[key].defaultDays;
}

/** Whether any period is the organisation's own rather than the default. */
export function hasCustomRetention(settings: RetentionSettings): boolean {
  return RETENTION_KEYS.some((key) => settings[key] !== null);
}

/** The periods a change makes shorter: the next clean-up deletes what falls outside them. */
export function shortenedPeriods(
  settings: RetentionSettings,
  changes: RetentionChanges,
): RetentionKey[] {
  const next = { ...settings, ...changes };
  return RETENTION_KEYS.filter((key) => retentionDays(next, key) < retentionDays(settings, key));
}
