/** How long an instance trusts what it read; a saved change reaches every instance within this. */
export const ALLOWED_ORIGINS_TTL_MS = 30_000;
/** Endpoints remembered per instance, for known and for unknown slugs separately. */
const MAX_ENTRIES = 1_000;

type Entry = { at: number; value: Promise<readonly string[] | null> };

/**
 * Caches allowed origins per endpoint slug for a short time: CORS checks and
 * frame policies run on every embed request. Least recently used entries go
 * first, and unknown slugs (`null`) are kept apart, so requests for random
 * slugs can't push out the endpoints in use.
 */
export function createAllowedOriginsCache(
  read: (endpointSlug: string) => Promise<readonly string[] | null>,
  now: () => number = Date.now,
) {
  const known = new Map<string, Entry>();
  const unknown = new Map<string, Entry>();
  const remember = (entries: Map<string, Entry>, slug: string, entry: Entry) => {
    entries.delete(slug);
    if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value!);
    entries.set(slug, entry);
  };
  const forget = (slug: string, value: Entry["value"]) => {
    for (const entries of [known, unknown]) {
      if (entries.get(slug)?.value === value) entries.delete(slug);
    }
  };

  return {
    get(endpointSlug: string) {
      const cached = known.get(endpointSlug) ?? unknown.get(endpointSlug);
      if (cached && now() - cached.at < ALLOWED_ORIGINS_TTL_MS) {
        // Most recently used goes last.
        if (known.get(endpointSlug) === cached) remember(known, endpointSlug, cached);
        return cached.value;
      }
      forget(endpointSlug, cached?.value as Entry["value"]);
      const value = read(endpointSlug);
      const entry = { at: now(), value };
      // Pending reads wait with the unknown, and join the known once found.
      remember(unknown, endpointSlug, entry);
      value.then(
        (origins) => {
          if (origins !== null && unknown.get(endpointSlug) === entry) {
            unknown.delete(endpointSlug);
            remember(known, endpointSlug, entry);
          }
        },
        // A failed read isn't cached, unless something newer replaced it.
        () => forget(endpointSlug, value),
      );
      return value;
    },
    clear() {
      known.clear();
      unknown.clear();
    },
  };
}
