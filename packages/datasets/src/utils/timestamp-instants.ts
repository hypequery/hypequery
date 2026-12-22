import { parseTimeBound, type ParsedTimeBound } from './time-axis-bounds.js';

/**
 * Parse an RFC 3339 instant: ISO 8601 text carrying `Z` or a numeric offset,
 * the form `Date.prototype.toISOString` produces. Offset-free text is a local
 * reading rather than an instant and yields undefined, as does anything that
 * is not a timestamp.
 */
export function parseTimestampInstant(value: unknown): ParsedTimeBound | undefined {
  const instant = parseTimeBound(value);
  return instant?.hasOffset ? instant : undefined;
}

const NANOSECONDS_PER_SECOND = 1_000_000_000n;

const CLOCK_PARTS: Intl.DateTimeFormatOptions = {
  hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
};

/**
 * The wall clock an instant shows in `timezone`, spelled
 * `YYYY-MM-DD hh:mm:ss[.fraction]`: the form ClickHouse reads as local time in
 * the zone of the DateTime64 it is compared against. Offsets are whole
 * minutes, so the authored sub-second digits survive unchanged; a zero
 * fraction is dropped.
 */
export function instantWallClock(instant: ParsedTimeBound, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { ...CLOCK_PARTS, timeZone: timezone })
    .formatToParts(new Date(instant.milliseconds));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(entry => entry.type === type)?.value ?? '';
  const date = `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
  const clock = `${part('hour')}:${part('minute')}:${part('second')}`;
  const remainder = ((instant.nanoseconds % NANOSECONDS_PER_SECOND) + NANOSECONDS_PER_SECOND) % NANOSECONDS_PER_SECOND;
  const fraction = remainder === 0n ? '' : `.${remainder.toString().padStart(9, '0').replace(/0+$/, '')}`;
  return `${date} ${clock}${fraction}`;
}

const DAY_MS = 86_400_000;

/** How far `timezone`'s wall clock runs ahead of UTC at an instant, in whole seconds' milliseconds. */
function zoneOffsetMs(milliseconds: number, timezone: string): number {
  const instant = Math.floor(milliseconds / 1000) * 1000;
  const parts = new Intl.DateTimeFormat('en-US', { ...CLOCK_PARTS, timeZone: timezone }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(entry => entry.type === type)?.value ?? 0);
  return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second')) - instant;
}

/**
 * The instant ClickHouse reads an offset-free reading as, when the reading
 * falls inside a DST repeat (two instants) or gap (none) in `timezone`; else
 * undefined unless an entire list needs instants. ClickHouse takes the zone's daylight offset, the larger of the
 * two, in both cases. Spelling the reading as that instant makes every
 * engine compare the same rows. The authored sub-second digits are kept.
 */
export function dstWallClockInstant(value: unknown, timezone: string, includeUnique = false): string | undefined {
  const reading = parseTimeBound(value);
  if (!reading || reading.hasOffset) return undefined;
  const clock = reading.milliseconds;
  const offsets = [...new Set([clock - DAY_MS, clock, clock + DAY_MS].map(at => zoneOffsetMs(at, timezone)))];
  const valid = offsets.filter(offset => zoneOffsetMs(clock - offset, timezone) === offset);
  if (valid.length === 1 && !includeUnique) return undefined;
  const instant = new Date(clock - (valid.length === 1 ? valid[0]! : Math.max(...offsets))).toISOString();
  const fraction = /\.(\d+)$/.exec(String(value))?.[1];
  return fraction && fraction.length > 3 ? instant.replace(/\.\d{3}Z$/, `.${fraction}Z`) : instant;
}

/** Keep the calendar reading alongside the instant chosen for an ambiguous local time. */
export function localReadingWithOffset(value: unknown, timezone: string): string | undefined {
  const local = parseTimeBound(value);
  const instant = dstWallClockInstant(value, timezone, true);
  if (!local || !instant) return undefined;
  const offset = (local.milliseconds - Date.parse(instant)) / 1000;
  const seconds = Math.abs(offset);
  const digits = (part: number) => String(Math.floor(part)).padStart(2, '0');
  const clock = local.text.length === 10 ? local.text + 'T00:00:00' : local.text;
  return clock + (offset < 0 ? '-' : '+') + digits(seconds / 3600) + ':' + digits(seconds / 60 % 60)
    + (seconds % 60 ? ':' + digits(seconds % 60) : '');
}
