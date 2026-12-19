/**
 * Self-hosted remote MCP over Streamable HTTP, stateless.
 *
 * `createMCPHttpHandler` answers Fetch `Request`s, so it runs on Node (through
 * `listenMCPHttpServer`), Bun, Deno, Cloudflare Workers (with `nodejs_compat`:
 * the package imports Node built-ins) or inside an existing router.
 *
 * It serves MCP 2026-07-28, where every request is self-contained, and falls
 * back to stateless serving for 2025-era clients (`initialize` is answered
 * without an `Mcp-Session-Id`). Every request is authenticated on its own and
 * gets an executor created for its principal's tenant, so nothing is kept
 * between requests and any process can answer any request.
 */

import { createMcpHandler, Server, type McpHttpHandler as SdkMcpHttpHandler, type McpRequestContext } from '@modelcontextprotocol/server';
import type { MCPToolExecutor } from './executor.js';
import { assertPrincipal, MCPHttpAuthError, type MCPHttpAuthenticator, type MCPPrincipal } from './http-auth.js';
import { MCP_PACKAGE_VERSION } from './version.js';
import {
  ALLOWED_REQUEST_HEADERS,
  ALLOWED_REQUEST_METHODS,
  EXPOSED_RESPONSE_HEADERS,
  PREFLIGHT_MAX_AGE_SECONDS,
  hostAllowed,
  normalizeAllowedHosts,
  normalizeAllowedOrigins,
  originAllowed,
} from './utils/http-server/guards.js';
import {
  bearerChallenge,
  protectedResource,
  type MCPProtectedResourceOptions,
  type ProtectedResource,
} from './utils/http-server/oauth.js';
import {
  BodyTooLargeError,
  jsonResponse,
  jsonRpcErrorResponse,
  onBodyEnd,
  plainResponse,
  readBoundedBody,
} from './utils/http-server/responses.js';
import { needsExecutor } from './utils/http-server/methods.js';
import { registerExecutorHandlers } from './utils/http-server/executor-handlers.js';

export type { MCPProtectedResourceOptions } from './utils/http-server/oauth.js';

export interface MCPHttpHandlerOptions {
  /** Verifies each request's credential. Every request must authenticate. */
  authenticate: MCPHttpAuthenticator;
  /**
   * Creates the executor for one request's principal. It runs for every request that lists
   * or calls tools or prompts, so keep it cheap (cache inside it if building is expensive).
   * Use the principal's `tenantId` as the trusted tenant: it came from a verified credential.
   */
  createExecutor: (principal: MCPPrincipal, signal?: AbortSignal) => MCPToolExecutor | Promise<MCPToolExecutor>;
  /** Server name reported to clients. */
  name?: string;
  /** Server version reported to clients. */
  version?: string;
  /** The MCP endpoint path. @default '/mcp' */
  path?: string;
  /** `Host` names (ports ignored) this server answers. @default loopback names only */
  allowedHosts?: readonly string[];
  /**
   * Browser origins allowed to call. A page on one of them has its preflight answered
   * (before any credential) and may read replies; requests without `Origin`, as MCP
   * clients send, are always allowed. @default none
   */
  allowedOrigins?: readonly string[];
  /** Request headers a page may send besides the MCP ones, such as an API-key header. */
  allowedRequestHeaders?: readonly string[];
  /** OAuth resource-server settings: metadata, challenges and required scopes. */
  oauth?: MCPProtectedResourceOptions;
  /** MCP requests served at once; more are refused with 503. @default 100 */
  maxConcurrentRequests?: number;
  /**
   * How long, in milliseconds, a 2026-07-28 client may reuse a `tools/list` or
   * `prompts/list` result (`ttlMs`). Results are always `cacheScope: 'private'`: each
   * principal has its own catalog. @default 0
   */
  catalogTtlMs?: number;
  /**
   * @deprecated The handler keeps no sessions; this is validated and otherwise ignored.
   * Use `maxConcurrentRequests` to bound load.
   */
  maxSessions?: number;
  /** @deprecated The handler keeps no sessions; this is validated and otherwise ignored. */
  sessionIdleTimeoutMs?: number;
  /** Largest accepted request body. @default 1 MiB */
  maxRequestBodyBytes?: number;
}

export interface MCPHttpHandler {
  /** Answer one HTTP request. */
  handle(request: Request): Promise<Response>;
  /** @deprecated The handler keeps no sessions; this is always 0. */
  readonly sessionCount: number;
  /** Stop accepting requests and end the ones in flight. */
  close(): Promise<void>;
}

/** What the route hands the SDK's per-request server factory, through `authInfo.extra`. */
interface Resolved {
  readonly executor?: MCPToolExecutor;
}

const RESOLVED_KEY = 'io.hypequery/mcp-request';
const DEFAULT_MAX_CONCURRENT_REQUESTS = 100;
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

function positiveInteger(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`${label} must be a positive integer.`);
  return value;
}

function nonNegativeInteger(value: number | undefined, label: string): number {
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${label} must be a non-negative integer.`);
  return value;
}

function missingScopes(principal: MCPPrincipal, required: readonly string[]): string[] {
  const granted = new Set(principal.scopes ?? []);
  return required.filter(scope => !granted.has(scope));
}

class HypequeryMCPHttpHandler implements MCPHttpHandler {
  private readonly allowedHosts: ReadonlySet<string>;
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly allowedRequestHeaders: string;
  private readonly resource?: ProtectedResource;
  private readonly path: string;
  private readonly maxConcurrent: number;
  private readonly maxBodyBytes: number;
  private readonly catalogTtlMs: number;
  private readonly sdk: SdkMcpHttpHandler;
  private inFlight = 0;
  private closed = false;

  constructor(private readonly options: MCPHttpHandlerOptions) {
    if (typeof options.authenticate !== 'function') {
      throw new TypeError('createMCPHttpHandler: authenticate is required; every request must carry a credential.');
    }
    if (typeof options.createExecutor !== 'function') {
      throw new TypeError('createMCPHttpHandler: createExecutor is required.');
    }
    this.path = options.path ?? '/mcp';
    if (!this.path.startsWith('/') || this.path.includes('?') || this.path.includes('#')) {
      throw new TypeError('createMCPHttpHandler: path must be an absolute path such as /mcp.');
    }
    this.allowedHosts = normalizeAllowedHosts(options.allowedHosts);
    this.allowedOrigins = normalizeAllowedOrigins(options.allowedOrigins);
    this.allowedRequestHeaders = [...new Set([
      ...ALLOWED_REQUEST_HEADERS,
      ...(options.allowedRequestHeaders ?? []).map(header => header.toLowerCase()),
    ])].join(', ');
    this.resource = options.oauth ? protectedResource(options.oauth) : undefined;
    // The deprecated session options are still checked, so a typo keeps failing loudly.
    positiveInteger(options.maxSessions, 1, 'maxSessions');
    positiveInteger(options.sessionIdleTimeoutMs, 1, 'sessionIdleTimeoutMs');
    this.maxConcurrent = positiveInteger(options.maxConcurrentRequests, DEFAULT_MAX_CONCURRENT_REQUESTS, 'maxConcurrentRequests');
    this.maxBodyBytes = positiveInteger(options.maxRequestBodyBytes, DEFAULT_MAX_BODY_BYTES, 'maxRequestBodyBytes');
    this.catalogTtlMs = nonNegativeInteger(options.catalogTtlMs, 'catalogTtlMs');
    this.sdk = createMcpHandler(context => this.instance(context), {
      legacy: 'stateless',
      maxRequestBodySize: this.maxBodyBytes,
      // Reporting only; the SDK has already answered the client.
      onerror: () => undefined,
      logger: { debug: () => undefined, warn: () => undefined },
    });
  }

  /** @deprecated Always 0: no sessions are kept. */
  get sessionCount(): number {
    return 0;
  }

  async handle(request: Request): Promise<Response> {
    // Every answer to an allowed page, refusals included, is readable by it.
    return this.withCors(request, await this.route(request));
  }

  private async route(request: Request): Promise<Response> {
    if (this.closed) return plainResponse(503, 'Service Unavailable');
    const url = new URL(request.url);

    // 1. DNS rebinding: an attacker's page reaching a private address still sends its own Host.
    if (!hostAllowed(request.headers.get('host') ?? url.host, this.allowedHosts)) {
      return plainResponse(421, 'Misdirected Request');
    }

    // 2. Routing. Metadata is public: clients read it to find the authorization server.
    if (this.resource && url.pathname === this.resource.metadataPath) {
      if (request.method !== 'GET') return plainResponse(405, 'Method Not Allowed', { allow: 'GET' });
      return jsonResponse(200, this.resource.document);
    }
    if (url.pathname !== this.path) return plainResponse(404, 'Not Found');

    // 3. Browser pages may call only from listed origins. A preflight carries no
    // credential, so it is answered here or it could never succeed.
    const origin = request.headers.get('origin');
    if (!originAllowed(origin, this.allowedOrigins)) return plainResponse(403, 'Forbidden');
    if (request.method === 'OPTIONS') return this.preflight(origin);

    // 4. Credentials, on every request: there is no session to remember them.
    let principal: MCPPrincipal | null;
    try {
      principal = await this.options.authenticate(request);
    } catch (error) {
      if (error instanceof MCPHttpAuthError) return this.challenge(error.code, error.scopes);
      return plainResponse(500, 'Internal Server Error');
    }
    if (principal === null || principal === undefined) return this.challenge(undefined);
    try {
      assertPrincipal(principal);
    } catch {
      return plainResponse(500, 'Internal Server Error');
    }
    const missing = missingScopes(principal, this.resource?.requiredScopes ?? []);
    if (missing.length > 0) return this.challenge('insufficient_scope', this.resource?.requiredScopes);

    // 5. Serve, within the concurrency bound.
    if (this.inFlight >= this.maxConcurrent) {
      return jsonRpcErrorResponse(503, -32603, 'Too many concurrent requests', { 'retry-after': '1' });
    }
    this.inFlight += 1;
    let response: Response;
    try {
      response = await this.serve(principal, request);
    } catch (error) {
      this.inFlight -= 1;
      throw error;
    }
    return onBodyEnd(response, () => {
      this.inFlight -= 1;
    });
  }

  private async serve(principal: MCPPrincipal, request: Request): Promise<Response> {
    // No standing GET stream and no session to DELETE: every exchange is one POST.
    if (request.method !== 'POST') return plainResponse(405, 'Method Not Allowed', { allow: ALLOWED_REQUEST_METHODS.join(', ') });
    const { body, refusal } = await this.parsedBody(request);
    if (refusal) return refusal;

    // Only requests that list or call tools and prompts get an executor; initialize,
    // server/discover and notifications never reach the backend.
    let executor: MCPToolExecutor | undefined;
    if (needsExecutor(body)) {
      try {
        executor = await this.options.createExecutor(principal, request.signal);
      } catch {
        // Executor errors may name backends or credentials; none reach the client.
        return jsonRpcErrorResponse(503, -32603, 'MCP server unavailable');
      }
      // close() may have run while the backend was answering.
      if (this.closed) return jsonRpcErrorResponse(503, -32603, 'MCP server unavailable');
    }
    const resolved: Resolved = { executor };

    return this.sdk.fetch(request, {
      ...(body === undefined ? {} : { parsedBody: body }),
      authInfo: {
        token: '',
        clientId: principal.subject,
        scopes: [...(principal.scopes ?? [])],
        extra: { [RESOLVED_KEY]: resolved },
      },
    });
  }

  /** One SDK server per request, around the executor this request resolved. */
  private instance(context: McpRequestContext): Server {
    const resolved = context.authInfo?.extra?.[RESOLVED_KEY] as Resolved | undefined;
    const hint = { ttlMs: this.catalogTtlMs, cacheScope: 'private' as const };
    const server = new Server(
      { name: this.options.name ?? 'hypequery-mcp-server', version: this.options.version ?? MCP_PACKAGE_VERSION },
      {
        capabilities: { tools: {}, prompts: {} },
        cacheHints: { 'tools/list': hint, 'prompts/list': hint },
      },
    );
    registerExecutorHandlers(server, () => resolved?.executor);
    return server;
  }

  private preflight(origin: string | null): Response {
    if (origin === null) return plainResponse(405, 'Method Not Allowed', { allow: ALLOWED_REQUEST_METHODS.join(', ') });
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-methods': ALLOWED_REQUEST_METHODS.join(', '),
        'access-control-allow-headers': this.allowedRequestHeaders,
        'access-control-max-age': String(PREFLIGHT_MAX_AGE_SECONDS),
        'cache-control': 'no-store',
      },
    });
  }

  /** What a browser needs on any response to an allowed origin; the stream is passed through. */
  private withCors(request: Request, response: Response): Response {
    const origin = request.headers.get('origin');
    if (origin === null || !this.allowedOrigins.has(origin)) return response;
    const headers = new Headers(response.headers);
    headers.set('access-control-allow-origin', origin);
    headers.set('access-control-expose-headers', EXPOSED_RESPONSE_HEADERS.join(', '));
    headers.append('vary', 'Origin');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }

  private challenge(error: 'invalid_token' | 'insufficient_scope' | undefined, scopes?: readonly string[]): Response {
    const status = error === 'insufficient_scope' ? 403 : 401;
    return plainResponse(status, status === 401 ? 'Unauthorized' : 'Forbidden', {
      'www-authenticate': bearerChallenge(error, this.resource, scopes),
    });
  }

  private async parsedBody(request: Request): Promise<{ body?: unknown; refusal?: Response }> {
    if (request.method !== 'POST') return {};
    let text: string;
    try {
      text = await readBoundedBody(request, this.maxBodyBytes);
    } catch (error) {
      if (error instanceof BodyTooLargeError) return { refusal: jsonRpcErrorResponse(413, -32000, 'Request body too large') };
      return { refusal: jsonRpcErrorResponse(400, -32700, 'Parse error') };
    }
    try {
      return { body: JSON.parse(text) };
    } catch {
      return { refusal: jsonRpcErrorResponse(400, -32700, 'Parse error') };
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.sdk.close();
  }
}

/**
 * A Fetch handler serving MCP over Streamable HTTP, without sessions.
 *
 * Every request is checked in order: `Host` (DNS rebinding), route, `Origin`,
 * then the credential. Nothing is held between requests, so the handler can run
 * in any number of processes behind any load balancer.
 */
export function createMCPHttpHandler(options: MCPHttpHandlerOptions): MCPHttpHandler {
  return new HypequeryMCPHttpHandler(options);
}
