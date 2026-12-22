import { createLocalJWKSet, type JSONWebKeySet, type JWTVerifyGetKey } from "jose";
import { publicHttpsGet } from "@/lib/http/public-https-get";

const MAX_JWKS_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 3_000;
/** Keys are cached this long, then refetched on the next use. */
const CACHE_TTL_MS = 10 * 60 * 1_000;
/** An unknown `kid` refetches at most this often, so it can't be used to hammer the provider. */
const REFETCH_COOLDOWN_MS = 30 * 1_000;
const MAX_CACHED_SETS = 500;
/** A provider outage keeps its last good keys working this long, rather than failing every user. */
const STALE_GRACE_MS = 24 * 60 * 60 * 1_000;
/** After a failed fetch, wait this long before trying again. */
const FAILURE_BACKOFF_MS = 30 * 1_000;

type Entry = { readonly keys: JWTVerifyGetKey; readonly fetchedAt: number };

export interface JwksCacheOptions {
  readonly fetchJwks?: (uri: string) => Promise<string>;
  readonly now?: () => number;
}

function parseJwks(body: string): JWTVerifyGetKey {
  const json = JSON.parse(body) as JSONWebKeySet;
  if (!json || !Array.isArray(json.keys)) throw new Error("Not a JWK set.");
  // Private key material has no place in a published key set; refuse it.
  if (json.keys.some((key) => "d" in key || key.kty === "oct")) {
    throw new Error("The key set contains private or symmetric keys.");
  }
  return createLocalJWKSet(json);
}

/**
 * Customer key sets by URL. Each is fetched through the public-address guard,
 * cached for ten minutes, and refetched early (at most every 30 s) when a
 * token names a key it doesn't have, so provider rotation works. Concurrent
 * requests share one fetch.
 */
export function createJwksCache(options: JwksCacheOptions = {}) {
  const fetchJwks =
    options.fetchJwks ??
    ((uri: string) =>
      publicHttpsGet(uri, { maxBytes: MAX_JWKS_BYTES, timeoutMs: FETCH_TIMEOUT_MS }));
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();
  const inflight = new Map<string, Promise<Entry>>();
  const failedAt = new Map<string, number>();

  /** Least recently used goes first when the cache is full. */
  function remember(uri: string, entry: Entry) {
    entries.delete(uri);
    if (entries.size >= MAX_CACHED_SETS) entries.delete(entries.keys().next().value!);
    entries.set(uri, entry);
  }

  /**
   * The current keys: cached ones while fresh; otherwise a refetch, falling
   * back to the last good keys within the grace period when it fails or the
   * provider was just seen failing.
   */
  async function current(uri: string): Promise<Entry> {
    const entry = entries.get(uri);
    if (entry && now() - entry.fetchedAt <= CACHE_TTL_MS) {
      remember(uri, entry);
      return entry;
    }
    const usableStale = entry && now() - entry.fetchedAt <= STALE_GRACE_MS ? entry : undefined;
    const lastFailure = failedAt.get(uri);
    if (lastFailure !== undefined && now() - lastFailure < FAILURE_BACKOFF_MS) {
      if (usableStale) return usableStale;
      throw new Error("The key set is unavailable.");
    }
    try {
      return await load(uri);
    } catch (error) {
      if (usableStale) return usableStale;
      throw error;
    }
  }

  function load(uri: string): Promise<Entry> {
    const pending = inflight.get(uri);
    if (pending) return pending;
    const next = fetchJwks(uri)
      .then(parseJwks)
      .then((keys) => {
        const entry = { keys, fetchedAt: now() };
        failedAt.delete(uri);
        remember(uri, entry);
        return entry;
      })
      .catch((error: unknown) => {
        failedAt.set(uri, now());
        if (failedAt.size > MAX_CACHED_SETS) failedAt.delete(failedAt.keys().next().value!);
        throw error;
      })
      .finally(() => inflight.delete(uri));
    inflight.set(uri, next);
    return next;
  }

  /** A key resolver for one key set, refreshing on expiry or an unknown key. */
  return function keysFor(uri: string): JWTVerifyGetKey {
    return async (header, token) => {
      const entry = await current(uri);
      try {
        return await entry.keys(header, token);
      } catch (error) {
        const lastFailure = failedAt.get(uri);
        if (
          now() - entry.fetchedAt < REFETCH_COOLDOWN_MS ||
          (lastFailure !== undefined && now() - lastFailure < FAILURE_BACKOFF_MS)
        ) {
          throw error;
        }
        return (await load(uri)).keys(header, token);
      }
    };
  };
}

export const embedJwksCache = createJwksCache();

/** Fetches and parses a key set once, for feedback when an issuer is saved. */
export async function checkJwks(uri: string): Promise<{ readonly keyCount: number }> {
  const body = await publicHttpsGet(uri, { maxBytes: MAX_JWKS_BYTES, timeoutMs: FETCH_TIMEOUT_MS });
  parseJwks(body);
  return { keyCount: (JSON.parse(body) as JSONWebKeySet).keys.length };
}
