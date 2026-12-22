import { describe, expect, it } from 'vitest';
import { canonicalTimezone } from './query-timezone.js';

describe('canonicalTimezone', () => {
  it('keeps a current IANA name that ICU links to a legacy one', () => {
    expect(canonicalTimezone('Asia/Kathmandu')).toBe('Asia/Kathmandu');
    expect(canonicalTimezone('Asia/Kolkata')).toBe('Asia/Kolkata');
    expect(canonicalTimezone('Europe/Kyiv')).toBe('Europe/Kyiv');
  });

  it('normalizes case and defaults to UTC', () => {
    expect(canonicalTimezone('america/new_york')).toBe('America/New_York');
    expect(canonicalTimezone(undefined)).toBe('UTC');
  });

  it('rejects an unknown zone', () => {
    expect(() => canonicalTimezone('Mars/Olympus')).toThrow();
  });
});
