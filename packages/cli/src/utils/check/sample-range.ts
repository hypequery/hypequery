/** Where each grain's sample starts: a Sunday for weeks, a year start for coarser grains. */
const SAMPLE_STARTS: Readonly<Record<string, string>> = {
  minute: '2026-01-04',
  hour: '2026-01-04',
  day: '2026-01-04',
  week: '2026-01-04',
  month: '2026-01-01',
  quarter: '2026-01-01',
  year: '2025-01-01',
};

/** How many buckets a sample spans when the dataset sets no tighter result limit. */
const SAMPLE_BUCKETS: Readonly<Record<string, number>> = {
  minute: 1440,
  hour: 24,
  day: 28,
  week: 4,
  month: 3,
  quarter: 2,
  year: 2,
};

/**
 * A short ISO range for *grain* whose bucket count fits *maxBuckets* (the
 * dataset's `limits.maxResultSize`), so a time-measure sample is never refused
 * for size when a narrower query would plan. One bucket is kept in reserve for
 * an inclusive upper bound. `undefined` for an unknown grain.
 */
export function sampleRange(grain: string, maxBuckets?: number): readonly [string, string] | undefined {
  const start = SAMPLE_STARTS[grain];
  const preferred = SAMPLE_BUCKETS[grain];
  if (start === undefined || preferred === undefined) return undefined;
  const ceiling = maxBuckets === undefined ? preferred : Math.max(1, Math.floor(maxBuckets) - 1);
  const buckets = Math.min(preferred, ceiling);
  const end = new Date(`${start}T00:00:00Z`);
  switch (grain) {
    case 'minute': end.setUTCMinutes(end.getUTCMinutes() + buckets); break;
    case 'hour': end.setUTCHours(end.getUTCHours() + buckets); break;
    case 'day': end.setUTCDate(end.getUTCDate() + buckets); break;
    case 'week': end.setUTCDate(end.getUTCDate() + 7 * buckets); break;
    case 'month': end.setUTCMonth(end.getUTCMonth() + buckets); break;
    case 'quarter': end.setUTCMonth(end.getUTCMonth() + 3 * buckets); break;
    case 'year': end.setUTCFullYear(end.getUTCFullYear() + buckets); break;
  }
  const iso = end.toISOString();
  return [start, iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 19)];
}
