import { request as httpRequest, type Agent as HttpAgent } from "node:http";
import { request as httpsRequest, type Agent as HttpsAgent } from "node:https";
import {
  clickHouseSecretEncryptionContext,
  type CloudConnectionQueryRequest,
  type CloudConnectionQueryResponse,
  type CloudConnectionRefusalCode,
} from "@hypequery-app/execution-contract";
import type { ClickHouseNetworkPolicy } from "@hypequery-app/execution-contract/network";
import { BlockedAddressError, createGuardedAgent, type AddressResolver } from "./network-guard.js";
import {
  ReadonlyProbeError,
  probeReadonlyLevel,
  type ReadonlyLevel,
  type ReadonlyProbe,
} from "./readonly-probe.js";
import { startDeadline, TIMED_OUT, within, type Deadline } from "./deadline.js";
import { parseClickHousePassword, type SecretDecryptor } from "./secrets.js";
import { consoleSecretAudit, type SecretUseEvent } from "./secret-audit.js";
import { connectionKey } from "./caches.js";
import {
  ClickHouseNotConfiguredError,
  TargetNotFoundError,
  loadStoredConnectionContext,
  type SqlClient,
  type StoredConnectionContext,
} from "./state.js";

/**
 * The app's own read-only queries through a stored connection (decision 0021).
 *
 * The web tier names the target and sends the SQL; this resolves the
 * connection from the app's state, decrypts the password, and runs the query with
 * the same network guard and `readonly` enforcement as a semantic invocation.
 * It returns ClickHouse's raw answer so the web tier classifies it exactly as it
 * classifies a query it sent itself. The password is never returned.
 */
export interface ConnectionQueryDependencies {
  readonly sql: SqlClient;
  readonly decryptor: SecretDecryptor;
  readonly allowPrivateClickHouse?: boolean;
  /** A self-hosted operator's allowlists (decision 0034 §7); public addresses only when absent. */
  readonly networkPolicy?: ClickHouseNetworkPolicy;
  readonly resolveAddresses?: AddressResolver;
  readonly probeReadonlyLevel?: ReadonlyProbe;
  /** Decrypted connections kept warm, so a page of probes is not a page of KMS calls. */
  readonly maxCachedConnections?: number;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
  /** Every decrypt is recorded: whose secret, for what (never the secret). */
  readonly audit?: (event: SecretUseEvent) => void;
}

export class ConnectionQueryRefusal extends Error {
  constructor(readonly code: CloudConnectionRefusalCode) {
    super(code);
    this.name = "ConnectionQueryRefusal";
  }
}

/**
 * The readonly probe never reached ClickHouse (a timeout, a refused or reset
 * socket, DNS, TLS, a blocked address). The query would fail the same way
 * after the same wait, so it is not sent; the caller gets this outcome.
 */
class ConnectionUnreachable extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ConnectionUnreachable";
  }
}

interface CachedConnection {
  readonly key: string;
  readonly projectId: string;
  readonly host: string;
  readonly database: string;
  readonly username: string;
  readonly password: string;
  readonly readonlyLevel: ReadonlyLevel;
  readonly agent?: HttpAgent | HttpsAgent;
  readonly expiresAt: number;
  /** Queries using it now. Its agent is closed only when none is left. */
  leases: number;
  /** No longer in the cache (rotated, expired, evicted, or never cached). */
  retired: boolean;
}

const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const MAX_SOCKETS_PER_CONNECTION = 4;

/**
 * The settings sent with every query. The caller's are kept, except that a
 * user at `readonly = 0` or `2` is always held at `readonly = 2` whatever the
 * caller asked, and a `readonly = 1` user is sent no `readonly` at all (it
 * refuses any setting that differs from its profile).
 */
export function enforcedSettings(
  level: ReadonlyLevel,
  requested: Readonly<Record<string, string | number>>,
): Record<string, string | number> {
  const { readonly: _ignored, ...rest } = requested;
  void _ignored;
  return level === 1 ? rest : { ...rest, readonly: 2 };
}

export function createConnectionQueryHandler(dependencies: ConnectionQueryDependencies) {
  const now = dependencies.now ?? Date.now;
  const ttl = dependencies.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const maxCached = dependencies.maxCachedConnections ?? 32;
  const audit = dependencies.audit ?? consoleSecretAudit;
  const readonlyLevelOf = dependencies.probeReadonlyLevel ?? probeReadonlyLevel;
  const cache = new Map<string, CachedConnection>();

  function evict(key: string) {
    const entry = cache.get(key);
    if (!entry) return;
    cache.delete(key);
    retire(entry);
  }

  /**
   * Closes an entry's agent once nothing uses it. Destroying an agent resets
   * every socket it holds, so one that still carries a query is left to that
   * query's `release`.
   */
  function retire(entry: CachedConnection) {
    entry.retired = true;
    if (entry.leases === 0) entry.agent?.destroy();
  }

  /** One query's hold on an entry. Releasing it twice gives back one lease, once. */
  function lease(entry: CachedConnection) {
    entry.leases += 1;
    let released = false;
    return {
      connection: entry,
      release() {
        if (released) return;
        released = true;
        entry.leases -= 1;
        if (entry.retired && entry.leases === 0) entry.agent?.destroy();
      },
    };
  }

  /** One decrypt and probe per credential generation, however many queries wait on it. */
  const preparing = new Map<string, Promise<CachedConnection>>();

  async function resolve(target: CloudConnectionQueryRequest["target"]) {
    try {
      return await loadStoredConnectionContext(dependencies.sql, target);
    } catch (error) {
      if (error instanceof TargetNotFoundError) {
        throw new ConnectionQueryRefusal("HQ_EXEC_TARGET_NOT_FOUND");
      }
      if (error instanceof ClickHouseNotConfiguredError) {
        throw new ConnectionQueryRefusal("HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED");
      }
      throw new ConnectionQueryRefusal("HQ_EXEC_CONNECTION_UNAVAILABLE");
    }
  }

  /**
   * Bound to the owner, never the secret's own ID: the project's context, or
   * a migrated secret's legacy environment only when that environment became
   * this project. A secret re-pointed from another project fails here, before
   * a key is used.
   */
  function secretContext(stored: StoredConnectionContext) {
    try {
      return clickHouseSecretEncryptionContext(
        stored.organizationId,
        {
          projectId: stored.projectId,
          legacyBindingId: stored.connection.legacyEnvironmentId,
        },
        stored.connection.encryptionContext,
      );
    } catch {
      throw new ConnectionQueryRefusal("HQ_EXEC_CONNECTION_UNAVAILABLE");
    }
  }

  async function decrypt(stored: StoredConnectionContext, context: string, requestId: string) {
    audit({
      event: "executor_secret_decrypted",
      requestId,
      organizationId: stored.organizationId,
      projectId: stored.projectId,
      secretId: stored.connection.secretId,
      reason: "connection-query",
    });
    try {
      return parseClickHousePassword(
        await dependencies.decryptor.decrypt(stored.connection.secret, context),
      );
    } catch {
      throw new ConnectionQueryRefusal("HQ_EXEC_CONNECTION_UNAVAILABLE");
    }
  }

  /** Not yet leased: the caller leases what this resolves to, if it still wants it. */
  async function connectionFor(
    stored: StoredConnectionContext,
    request: Pick<CloudConnectionQueryRequest, "requestId">,
    deadline: Deadline,
  ): Promise<CachedConnection> {
    // Checked before reuse too: malformed owner metadata must not borrow an
    // already decrypted entry of the same secret generation.
    const context = secretContext(stored);
    // Keyed by secret generation and the connection itself (the same key as
    // the invocation pools): a rotated credential, or a changed default
    // database, is a new entry, and the superseded one is dropped below
    // rather than left to expire.
    const key = connectionKey({
      projectId: stored.projectId,
      secretId: stored.connection.secretId,
      secretUpdatedAt: stored.connection.secretUpdatedAt,
      host: stored.connection.host,
      database: stored.connection.database,
      username: stored.connection.username,
    });
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now()) {
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }
    if (cached) evict(key);

    let pending = preparing.get(key);
    if (!pending) {
      pending = prepare(stored, context, key, request, deadline).finally(() =>
        preparing.delete(key),
      );
      preparing.set(key, pending);
    }
    return pending;
  }

  async function prepare(
    stored: StoredConnectionContext,
    context: string,
    key: string,
    request: Pick<CloudConnectionQueryRequest, "requestId">,
    deadline: Deadline,
  ): Promise<CachedConnection> {
    // Before the KMS call: a host that may not be reached costs nothing.
    let agent: HttpAgent | HttpsAgent | undefined;
    try {
      agent = dependencies.allowPrivateClickHouse
        ? undefined
        : createGuardedAgent(
            stored.connection.host,
            MAX_SOCKETS_PER_CONNECTION,
            dependencies.resolveAddresses,
            dependencies.networkPolicy,
          );
    } catch (error) {
      if (error instanceof BlockedAddressError) throw error;
      throw new ConnectionQueryRefusal("HQ_EXEC_CONNECTION_UNAVAILABLE");
    }
    let password: string;
    try {
      password = await decrypt(stored, context, request.requestId);
    } catch (error) {
      agent?.destroy();
      throw error;
    }
    let readonlyLevel: ReadonlyLevel;
    let probed = true;
    try {
      readonlyLevel = await readonlyLevelOf({
        host: stored.connection.host,
        database: stored.connection.database,
        username: stored.connection.username,
        password,
        ...(agent ? { agent } : {}),
        // Within what's left of the caller's budget: an unreachable host is
        // reported before the web tier gives up on this hop.
        timeoutMs: Math.max(1, deadline.remainingMs()),
      });
    } catch (error) {
      const unreachable = probeTransportCode(error);
      if (unreachable) {
        agent?.destroy();
        throw new ConnectionUnreachable(unreachable);
      }
      // ClickHouse answered, but not with a level (the credential was refused,
      // say). Send the query anyway, held at `readonly = 2`, so the caller sees
      // ClickHouse's own answer exactly as before; and cache nothing.
      readonlyLevel = 2;
      probed = false;
    }
    const entry: CachedConnection = {
      key,
      projectId: stored.projectId,
      host: stored.connection.host,
      database: stored.connection.database,
      username: stored.connection.username,
      password,
      readonlyLevel,
      ...(agent ? { agent } : {}),
      expiresAt: now() + ttl,
      leases: 0,
      retired: !probed,
    };
    if (!probed) return entry;
    for (const [other, value] of cache) {
      if (value.projectId === stored.projectId) evict(other);
    }
    cache.set(key, entry);
    while (cache.size > maxCached) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      evict(oldest);
    }
    return entry;
  }

  async function query(
    request: CloudConnectionQueryRequest,
    signal: AbortSignal,
  ): Promise<CloudConnectionQueryResponse> {
    // One budget for the whole request: the Postgres lookup, the decrypt and
    // probe (or waiting on another request's), and the query itself.
    const deadline = startDeadline(request.timeoutMs);
    const timedOut: CloudConnectionQueryResponse = {
      ok: true,
      outcome: "unreachable",
      code: "TIMEOUT",
    };
    const stored = await within(resolve(request.target), deadline.remainingMs());
    if (stored === TIMED_OUT) return timedOut;
    let held: ReturnType<typeof lease>;
    try {
      // A connection prepared after this request gave up is leased and
      // released at once, so an uncached one still has its agent closed.
      const entry = await within(
        connectionFor(stored, request, deadline),
        deadline.remainingMs(),
        (late) => lease(late).release(),
      );
      if (entry === TIMED_OUT) return timedOut;
      held = lease(entry);
    } catch (error) {
      if (error instanceof BlockedAddressError) {
        return { ok: true, outcome: "unreachable", code: "BLOCKED" };
      }
      if (error instanceof ConnectionUnreachable) {
        return { ok: true, outcome: "unreachable", code: error.code };
      }
      throw error;
    }
    try {
      const left = deadline.remainingMs();
      if (left <= 0) return timedOut;
      return await send(held.connection, request, signal, left);
    } finally {
      // Closes the agent of an entry that was never cached (unprobed) or has
      // been superseded, once its last query has finished.
      held.release();
    }
  }

  return {
    query,
    async close() {
      for (const key of [...cache.keys()]) evict(key);
    },
  };
}

export type ConnectionQueryHandler = ReturnType<typeof createConnectionQueryHandler>;

function transportCode(error: unknown): string {
  if (error instanceof BlockedAddressError) return "BLOCKED";
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (current instanceof BlockedAddressError) return "BLOCKED";
    const code =
      typeof current === "object" && current && "code" in current ? String(current.code) : "";
    if (/^[A-Z0-9_]{1,64}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return "UNKNOWN";
}

/**
 * The transport failure a rejected readonly probe means, or null when
 * ClickHouse answered (or the failure is not recognisably the network's).
 */
function probeTransportCode(error: unknown): string | null {
  if (error instanceof ReadonlyProbeError) return error.transportCode ?? null;
  const code = transportCode(error);
  return code === "UNKNOWN" ? null : code;
}

/** One POST to ClickHouse, bounded in time and size. */
function send(
  connection: CachedConnection,
  request: CloudConnectionQueryRequest,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<CloudConnectionQueryResponse> {
  return new Promise((resolve) => {
    // The caller left while the connection was being prepared: an `abort`
    // listener added now would never fire, and the query would run unwatched.
    if (signal.aborted) {
      resolve({ ok: true, outcome: "unreachable", code: "CANCELLED" });
      return;
    }
    const url = new URL(connection.host);
    url.searchParams.set("database", connection.database);
    for (const [name, value] of Object.entries(
      enforcedSettings(connection.readonlyLevel, request.settings),
    )) {
      url.searchParams.set(name, String(value));
    }
    for (const [name, value] of Object.entries(request.params)) {
      url.searchParams.set(`param_${name}`, value);
    }
    const secure = url.protocol === "https:";
    let settled = false;
    const finish = (response: CloudConnectionQueryResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(response);
    };
    const outgoing = (secure ? httpsRequest : httpRequest)(
      url,
      {
        method: "POST",
        ...(connection.agent ? { agent: connection.agent } : {}),
        headers: {
          Accept: "text/tab-separated-values",
          Authorization: `Basic ${Buffer.from(`${connection.username}:${connection.password}`).toString("base64")}`,
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Length": Buffer.byteLength(request.sql),
        },
      },
      (response) => {
        let bytes = 0;
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.byteLength;
          if (bytes > request.maxBytes) {
            finish({ ok: true, outcome: "unreachable", code: "TOO_LARGE" });
            response.destroy();
            outgoing.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on("error", (error) =>
          finish({ ok: true, outcome: "unreachable", code: transportCode(error) }),
        );
        response.on("end", () => {
          const code = Number(response.headers["x-clickhouse-exception-code"]);
          finish({
            ok: true,
            outcome: "answered",
            status: response.statusCode ?? 500,
            exceptionCode: Number.isSafeInteger(code) && code > 0 ? code : null,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    const timer = setTimeout(() => {
      finish({ ok: true, outcome: "unreachable", code: "TIMEOUT" });
      outgoing.destroy();
    }, timeoutMs);
    const onAbort = () => {
      finish({ ok: true, outcome: "unreachable", code: "CANCELLED" });
      outgoing.destroy();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    outgoing.on("error", (error) =>
      finish({ ok: true, outcome: "unreachable", code: transportCode(error) }),
    );
    outgoing.end(request.sql);
  });
}
