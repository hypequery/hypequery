import { z } from "zod";

/** An IANA zone's spelling: segments that start with a capital, e.g. `America/Port-au-Prince`. */
const ZONE_SPELLING = /^[A-Z][A-Za-z0-9_+-]*(?:\/[A-Z][A-Za-z0-9_+-]*)*$/;

/**
 * Whether the gateway takes `name` as a timezone, checked when a query is
 * saved or sent rather than on every run. `@hypequery/protocol` keeps
 * its registry (`CLIENT_TIMEZONE_NAMES`, RFC 0018) out of its public exports,
 * so this asks the runtime's own zone data instead: a name `Intl` resolves,
 * spelled as IANA spells it. Not `Intl.supportedValuesOf("timeZone")`: ICU
 * lists only its own canonical IDs (`Asia/Calcutta`, `Europe/Kiev`), so it
 * would refuse `Asia/Kolkata`, `Europe/Kyiv` and aliases the protocol takes.
 * Every protocol name passes. The two can still disagree at the edges: a
 * capitalised variant (`EUROPE/MADRID`) or a zone newer than the protocol's
 * list passes here and fails at run time, and a zone newer than the
 * runtime's ICU data is refused here. Use the protocol's export once it has one.
 */
export function isTimezoneName(name: string): boolean {
  if (!ZONE_SPELLING.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export const timezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isTimezoneName, 'Use an IANA timezone name, e.g. "Europe/Madrid"; omit it for UTC.');
