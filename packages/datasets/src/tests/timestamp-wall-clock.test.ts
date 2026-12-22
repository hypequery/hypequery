import { describe, expect, it } from 'vitest';
import { dstWallClockInstant, localReadingWithOffset } from '../utils/timestamp-instants.js';

describe('dstWallClockInstant', () => {
  it('leaves ordinary readings alone', () => {
    expect(dstWallClockInstant('2025-11-02 00:30:00', 'America/New_York')).toBeUndefined();
    expect(dstWallClockInstant('2025-11-02 02:00:00', 'America/New_York')).toBeUndefined();
    expect(dstWallClockInstant('2025-11-02', 'America/New_York')).toBeUndefined();
    expect(dstWallClockInstant('2025-11-02 01:30:00', 'UTC')).toBeUndefined();
  });

  // Expected instants are what ClickHouse 26.6 returns for
  // toTimeZone(parseDateTime64BestEffort(reading, 0, zone), 'UTC').
  it.each([
    ['America/New_York', '2025-11-02 01:30:00', '2025-11-02T05:30:00.000Z'],
    ['America/New_York', '2026-03-08 02:30:00', '2026-03-08T06:30:00.000Z'],
    ['Europe/Berlin', '2025-10-26 02:30:00', '2025-10-26T00:30:00.000Z'],
    ['Europe/Berlin', '2025-03-30 02:30:00', '2025-03-30T00:30:00.000Z'],
    ['Australia/Sydney', '2025-04-06 02:30:00', '2025-04-05T15:30:00.000Z'],
    ['Australia/Sydney', '2025-10-05 02:30:00', '2025-10-04T15:30:00.000Z'],
    ['Australia/Lord_Howe', '2025-04-06 01:45:00', '2025-04-05T14:45:00.000Z'],
    ['Australia/Lord_Howe', '2025-10-05 02:15:00', '2025-10-04T15:15:00.000Z'],
    ['America/Santiago', '2025-04-05 23:30:00', '2025-04-06T02:30:00.000Z'],
  ])('%s %s reads as ClickHouse does', (zone, reading, instant) => {
    expect(dstWallClockInstant(reading, zone)).toBe(instant);
  });

  it('keeps sub-millisecond digits', () => {
    expect(dstWallClockInstant('2025-11-02 01:30:00.123456', 'America/New_York')).toBe('2025-11-02T05:30:00.123456Z');
  });

  it('ignores instants and non-timestamps', () => {
    expect(dstWallClockInstant('2025-11-02T01:30:00Z', 'America/New_York')).toBeUndefined();
    expect(dstWallClockInstant('soon', 'America/New_York')).toBeUndefined();
    expect(dstWallClockInstant(42, 'America/New_York')).toBeUndefined();
  });
});

describe('localReadingWithOffset', () => {
  it('retains the calendar reading and the chosen offset through gaps and repeated hours', () => {
    expect(localReadingWithOffset('2025-09-07', 'America/Santiago')).toBe('2025-09-07T00:00:00-03:00');
    expect(localReadingWithOffset('2025-11-02 01:30:00.123456', 'America/New_York')).toBe('2025-11-02 01:30:00.123456-04:00');
    expect(localReadingWithOffset('2025-11-02 03:30:00', 'America/New_York')).toBe('2025-11-02 03:30:00-05:00');
    expect(localReadingWithOffset('2025-01-01', 'Asia/Kathmandu')).toBe('2025-01-01T00:00:00+05:45');
  });
});
