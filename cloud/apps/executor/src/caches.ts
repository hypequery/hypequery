/**
 * A bounded map that evicts the least recently used entry.
 *
 * Map preserves insertion order and `delete`+`set` moves a key to the end, so
 * recency is the iteration order and the oldest key is the first one. No
 * dependency, and the whole policy is four lines.
 */
export class BoundedLru<K, V> {
  readonly #entries = new Map<K, V>();
  readonly #max: number;
  readonly #dispose: ((value: V) => void) | undefined;

  constructor(max: number, dispose?: (value: V) => void) {
    if (!Number.isSafeInteger(max) || max < 1) throw new RangeError("LRU size must be >= 1.");
    this.#max = max;
    this.#dispose = dispose;
  }

  get size() {
    return this.#entries.size;
  }

  get(key: K): V | undefined {
    if (!this.#entries.has(key)) return undefined;
    const value = this.#entries.get(key) as V;
    this.#entries.delete(key);
    this.#entries.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    if (this.#entries.has(key)) this.#entries.delete(key);
    this.#entries.set(key, value);
    while (this.#entries.size > this.#max) {
      const oldest = this.#entries.keys().next();
      if (oldest.done) break;
      this.delete(oldest.value);
    }
  }

  keys(): K[] {
    return [...this.#entries.keys()];
  }

  delete(key: K): boolean {
    const value = this.#entries.get(key);
    const removed = this.#entries.delete(key);
    if (removed && value !== undefined) this.#dispose?.(value);
    return removed;
  }

  clear(): void {
    for (const key of [...this.#entries.keys()]) this.delete(key);
  }
}

/**
 * Rebuilt catalogs, keyed by immutable release identity and any execution
 * context their owner couples to the rebuilt value.
 *
 * The release component is a content address, so there is no invalidation to
 * get wrong: a changed release selects a different key. Eviction is a memory
 * decision, not a correctness one.
 */
export function createCatalogCache<T>(maxEntries: number) {
  return new BoundedLru<string, T>(maxEntries);
}

/**
 * A rebuilt catalog is coupled to the ClickHouse client that will execute its
 * plans. Release identity keeps the semantic definition immutable; the
 * connection key prevents an otherwise identical release from carrying a
 * client across projects or credential generations.
 */
export function catalogKey(input: {
  readonly releaseIdentity: string;
  readonly connectionKey: string;
}): string {
  return `${input.releaseIdentity}\u0000${input.connectionKey}`;
}

/**
 * ClickHouse connections, keyed by project, *credential generation* and the
 * connection the pool was built for.
 *
 * The generation is part of the key on purpose. Keying on project alone
 * would leave a rotated credential serving from a pool built with the old
 * password until something thought to evict it; including the secret's id and
 * update time means a rotation simply misses the cache, and the stale pool is
 * closed when it falls out of the LRU rather than lingering open.
 *
 * So is the connection itself: the app can change a connection's default
 * database (or host or user) without re-sealing its secret, so the secret's
 * generation alone would keep serving from a pool bound to the old database.
 */
export interface ConnectionIdentity {
  readonly projectId: string;
  readonly secretId: string;
  readonly secretUpdatedAt: string;
  readonly host: string;
  readonly database: string;
  readonly username: string;
}

export function connectionKey(input: ConnectionIdentity): string {
  return [
    input.projectId,
    input.secretId,
    input.secretUpdatedAt,
    input.host,
    input.database,
    input.username,
  ].join("\u0000");
}

/**
 * Whether `candidate` is a stale pool of the project whose connection is now
 * `current`: an older credential generation, or the same generation of the
 * same secret built for a connection that has since changed (a project has
 * one connection, so only the current one can take new work).
 *
 * `toISOString` timestamps compare correctly as strings. A different secret
 * with the same timestamp is left alone: it cannot be ordered, and eviction
 * still bounds it.
 */
export function isSupersededConnectionKey(candidate: string, current: ConnectionIdentity): boolean {
  const [projectId, secretId, secretUpdatedAt] = candidate.split("\u0000");
  if (projectId !== current.projectId || secretUpdatedAt === undefined) return false;
  if (secretUpdatedAt < current.secretUpdatedAt) return true;
  return (
    secretId === current.secretId &&
    secretUpdatedAt === current.secretUpdatedAt &&
    candidate !== connectionKey(current)
  );
}

export interface PooledConnection {
  readonly close: () => Promise<void> | void;
}

export function createConnectionCache<T extends PooledConnection>(maxEntries: number) {
  type Entry = { connection: T; active: number; retired: boolean; closing?: Promise<void> };
  const pending = new Set<Promise<void>>();
  const entries = new Set<Entry>();

  function close(entry: Entry): void {
    if (entry.closing) return;
    const closing = Promise.resolve()
      .then(() => entry.connection.close())
      .then(() => undefined);
    entry.closing = closing;
    pending.add(closing);
    void closing
      .finally(() => {
        pending.delete(closing);
        entries.delete(entry);
      })
      .catch(() => undefined);
  }

  function retire(entry: Entry): void {
    entry.retired = true;
    if (entry.active === 0) close(entry);
  }

  const cache = new BoundedLru<string, Entry>(maxEntries, retire);

  function insert(key: string, connection: T, supersedes?: (other: string) => boolean) {
    // A concurrent miss may have filled this key while its credential was
    // being decrypted. Retire that pool, including any current users.
    cache.delete(key);
    if (supersedes) {
      for (const other of cache.keys()) if (supersedes(other)) cache.delete(other);
    }
    const entry: Entry = { connection, active: 0, retired: false };
    entries.add(entry);
    cache.set(key, entry);
    return entry;
  }

  function lease(entry: Entry) {
    entry.active += 1;
    let released = false;
    return {
      connection: entry.connection,
      release(): void {
        if (released) return;
        released = true;
        entry.active -= 1;
        if (entry.retired && entry.active === 0) close(entry);
      },
    };
  }

  return {
    acquire(key: string) {
      const entry = cache.get(key);
      return entry ? lease(entry) : undefined;
    },
    /**
     * `supersedes` names other keys this connection replaces. On credential
     * rotation they are retired at once rather than left open until LRU
     * eviction: no new invocation can reach them, and each closes as soon as
     * the invocations already using it release it.
     */
    insertAndAcquire(key: string, connection: T, supersedes?: (other: string) => boolean) {
      const entry = insert(key, connection, supersedes);
      return lease(entry);
    },
    async closeAll(): Promise<void> {
      cache.clear();
      // Shutdown runs after the service's bounded drain. Any invocation still
      // active at that point has been aborted and cannot hold a pool forever.
      for (const entry of entries) close(entry);
      await Promise.allSettled([...pending]);
    },
  };
}
